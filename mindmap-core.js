/* ============================================================
   MINDMAP CORE  (كل المنطق الذي لا يلمس الصفحة — قابل للاختبار في Node)
   ------------------------------------------------------------
   Sections, in order:
     1. Logger           — tiny levelled logger
     2. Map model        — nodes, edit operations, layout, pan / zoom maths, validation
     3. PDF helpers      — writes a one-page PDF around a JPEG, page fitting, text wrapping
     4. Storage          — per-user localStorage save / load
   No DOM, no network: the page code lives in mindmap.js.
   ============================================================ */


/* ################################################################
   1. LOGGER
   ################################################################ */

/* ============================================================
   MINDMAP LOGGER
   ------------------------------------------------------------
   Tiny levelled logger (DEBUG < INFO < ERROR) so the mind-map
   modules never call console.* directly and noisy output can be
   switched off in one place.
   ============================================================ */

/** @typedef {'DEBUG' | 'INFO' | 'ERROR'} LogLevel */

const LOG_LEVEL_WEIGHT = Object.freeze({ DEBUG: 10, INFO: 20, ERROR: 40 });
const DEFAULT_MIN_LEVEL = 'INFO';

/**
 * Creates a logger that prefixes every line with its scope.
 * @param {string} scope Short module name shown in each log line.
 * @param {LogLevel} [minLevel] Lowest level that is printed.
 * @returns {{debug: Function, info: Function, error: Function}}
 */
export function createLogger(scope, minLevel = DEFAULT_MIN_LEVEL) {
  /**
   * @param {LogLevel} level
   * @param {'debug' | 'info' | 'error'} method
   * @param {string} message
   * @param {unknown} [context]
   */
  const emit = (level, method, message, context) => {
    if (LOG_LEVEL_WEIGHT[level] < LOG_LEVEL_WEIGHT[minLevel]) return;
    const line = `[${scope}] ${level}: ${message}`;
    if (context === undefined) console[method](line);
    else console[method](line, context);
  };

  return {
    debug: (message, context) => emit('DEBUG', 'debug', message, context),
    info: (message, context) => emit('INFO', 'info', message, context),
    error: (message, context) => emit('ERROR', 'error', message, context),
  };
}

/* ################################################################
   2. MAP MODEL, LAYOUT AND VIEW MATHS
   ################################################################ */

/* ============================================================
   MINDMAP CORE
   ------------------------------------------------------------
   Pure logic for the mind-map page — no DOM, no storage, no
   network — so every rule here can be unit-tested in Node:
     - the map / node data model and its edit operations
     - the tree layout (root in the middle, branches left/right)
     - the infinite-canvas view maths (pan / zoom / fit / reveal)
     - validation of data loaded from storage
   ============================================================ */

/**
 * @typedef {'left' | 'right' | 'down' | 'center'} NodeSide
 * @typedef {'both' | 'right' | 'left' | 'down'} MapDirection
 * @typedef {'rounded' | 'sharp' | 'parallelogram'} NodeShape
 * @typedef {'curved' | 'angled'} LineStyle
 *
 * @typedef {Object} MindNode
 * @property {string} id
 * @property {string | null} parentId  null only for the root node.
 * @property {string} text
 * @property {NodeSide} side           Which side of the root the branch grows on.
 * @property {number} colorIndex       Index into BRANCH_PALETTE (inherited from the main branch).
 * @property {boolean} transparent     True when the box has no background fill.
 * @property {boolean} filled          True when the box background is painted with its branch colour.
 * @property {string[]} childIds       Ordered children.
 * @property {number} x                Roots only: world x of the box centre (0 for the first root and for non-roots).
 * @property {number} y                Roots only: world y of the box centre.
 * @property {NodeImage | null} image  Picture shown inside the box.
 *
 * @typedef {Object} NodeImage
 * @property {string} id      Key into MindMap.images.
 * @property {number} width   Displayed width in px.
 * @property {number} ratio   height / width of the picture.
 *
 * @typedef {Object} ViewState
 * @property {number} cx     World x shown at the centre of the screen.
 * @property {number} cy     World y shown at the centre of the screen.
 * @property {number} scale  Zoom factor.
 *
 * @typedef {Object} MindMap
 * @property {string} id
 * @property {string} rootId           The first (main) root.
 * @property {string[]} extraRootIds   Further independent maps started on the same canvas.
 * @property {Record<string, string>} images  JPEG data URLs by image id.
 * @property {number} createdAt
 * @property {MapDirection} direction  Which way the branches grow.
 * @property {NodeShape} shape         Box shape used by every node of the map.
 * @property {string} background        Key of BACKGROUND_OPTIONS (canvas background colour).
 * @property {LineStyle} lineStyle     How connector lines are drawn.
 * @property {Record<string, MindNode>} nodes
 * @property {ViewState} view
 *
 * @typedef {Object} NodeBox  Centre-based rectangle in world coordinates.
 * @property {number} x
 * @property {number} y
 * @property {number} width
 * @property {number} height
 *
 * @typedef {Object} Bounds
 * @property {number} minX
 * @property {number} minY
 * @property {number} maxX
 * @property {number} maxY
 * @property {number} width
 * @property {number} height
 */

/* ---------------- Constants ---------------- */

export const LIMITS = Object.freeze({
  MAX_MAPS: 30,
  MAX_NODES_PER_MAP: 300,
  MAX_TEXT_LENGTH: 200,
  /** Extra maps that can be started on the same canvas besides the first one. */
  MAX_EXTRA_ROOTS: 10,
});

/** Pictures inside boxes are stored as small JPEG data URLs in localStorage, so they are capped. */
export const IMAGE_LIMITS = Object.freeze({
  MIN_WIDTH: 40,
  MAX_WIDTH: 400,
  MAX_PER_MAP: 12,
  MAX_DATA_LENGTH: 250_000,
  MIN_RATIO: 0.1,
  MAX_RATIO: 10,
});
const IMAGE_DATA_URL_PATTERN = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_ROOT_OFFSET = 1_000_000;

export const VIEW_LIMITS = Object.freeze({
  MIN_SCALE: 0.15,
  MAX_SCALE: 3,
  DEFAULT_SCALE: 1,
});

export const LAYOUT = Object.freeze({
  MIN_NODE_HEIGHT: 44,
  HORIZONTAL_GAP: 64,
  VERTICAL_GAP: 16,
  /** Downward maps: space between a box and its children below it. */
  LEVEL_GAP: 56,
  /** Downward maps: space between neighbouring subtrees. */
  SIBLING_GAP: 20,
});

/** Box-model values shared by the CSS (as custom properties) and the PDF export. */
export const NODE_BOX = Object.freeze({
  PADDING_X: 14,
  PADDING_Y: 10,
  BORDER: 2,
  LINE_HEIGHT: 1.45,
  CORNER_RADIUS: 16,
  PARALLELOGRAM_SKEW_DEGREES: 14,
  IMAGE_GAP: 6,
  IMAGE_RADIUS: 8,
});

/** Index 0 = root (largest title), 1 = main branches, 2 = everything deeper. */
const NODE_STYLES = Object.freeze([
  Object.freeze({ width: 240, fontSize: 24, fontWeight: 800 }),
  Object.freeze({ width: 180, fontSize: 16, fontWeight: 700 }),
  Object.freeze({ width: 160, fontSize: 14, fontWeight: 600 }),
]);

/** Branch colours taken from the site's folder palette (see DESIGN.md). */
export const BRANCH_PALETTE = Object.freeze({
  light: Object.freeze(['#226864', '#e07a5f', '#9c6644', '#3e6f8f', '#6c5b9e', '#2f8a6a', '#c65d7b', '#b9860a']),
  dark: Object.freeze(['#71d7cd', '#f0a08a', '#d4a07a', '#7fb2d6', '#a996d9', '#6bd1a8', '#e88aa4', '#e6bd4d']),
});
export const BRANCH_COLOR_COUNT = BRANCH_PALETTE.light.length;

/** "both" = balanced on the two sides of the root (how maps worked before this option existed). */
export const MAP_DIRECTIONS = Object.freeze(['both', 'right', 'left', 'down']);
export const DEFAULT_DIRECTION = 'both';
export const NODE_SHAPES = Object.freeze(['rounded', 'sharp', 'parallelogram']);
export const DEFAULT_SHAPE = 'rounded';
/** "curved" = smooth lines (default); "angled" = straight lines with sharp right-angle corners. */
export const LINE_STYLES = Object.freeze(['curved', 'angled']);
export const DEFAULT_LINE_STYLE = 'curved';
/**
 * Canvas background colours. "default" keeps the site's own page background on screen
 * (and white in the PDF); the others are soft tints with a matching dark-theme variant.
 */
export const BACKGROUND_OPTIONS = Object.freeze([
  Object.freeze({ key: 'default', light: '#ffffff', dark: null }),
  Object.freeze({ key: 'cream', light: '#fbf6e9', dark: '#2d2a20' }),
  Object.freeze({ key: 'mint', light: '#e8f4ef', dark: '#1d2c28' }),
  Object.freeze({ key: 'sky', light: '#e6f0fa', dark: '#1c2733' }),
  Object.freeze({ key: 'lavender', light: '#eeeaf7', dark: '#26223a' }),
  Object.freeze({ key: 'rose', light: '#fbeaee', dark: '#33212a' }),
  Object.freeze({ key: 'sand', light: '#f1e8dc', dark: '#2e2820' }),
]);
export const DEFAULT_BACKGROUND = BACKGROUND_OPTIONS[0].key;
const BALANCED_SIDES = Object.freeze(['right', 'left']);
/** How one map is presented: the classic tree, or the same data as a table. */
export const VIEW_TYPES = Object.freeze(['mindmap', 'table']);
export const DEFAULT_VIEW_TYPE = VIEW_TYPES[0];
/** A shared box belongs to at least this many branches. */
export const MIN_SHARED_SOURCES = 2;
const SHARED_NODE_LEVEL = 1;

const ROOT_LEVEL = 0;
const DEFAULT_ZERO_VIEW = Object.freeze({ cx: 0, cy: 0, scale: VIEW_LIMITS.DEFAULT_SCALE });
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const COORDINATE_DECIMALS = 2;

/* ---------------- Small helpers ---------------- */

/**
 * Generates a unique id (UUID when available, random fallback otherwise).
 * @returns {string}
 */
export function generateId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Trims and caps user text so a node can never hold unbounded input.
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeNodeText(text) {
  if (typeof text !== 'string') return '';
  const cleaned = text.replace(/\r/g, '');
  if (cleaned.length <= LIMITS.MAX_TEXT_LENGTH) return cleaned;
  return dropBrokenTrailingFraction(cleaned.slice(0, LIMITS.MAX_TEXT_LENGTH));
}

/**
 * @param {number} value
 * @returns {number}
 */
function roundCoordinate(value) {
  const factor = 10 ** COORDINATE_DECIMALS;
  return Math.round(value * factor) / factor;
}

/**
 * Style (width / font) for a node level; every level >= 2 shares the last style.
 * @param {number} level
 * @returns {{width: number, fontSize: number, fontWeight: number}}
 */
export function getNodeStyle(level) {
  return NODE_STYLES[Math.min(Math.max(level, 0), NODE_STYLES.length - 1)];
}

/* ---------------- Map model ---------------- */

/**
 * @param {string} id
 * @param {string | null} parentId
 * @param {{side: NodeSide, colorIndex: number, transparent?: boolean, filled?: boolean}} options
 * @returns {MindNode}
 */
function createNode(id, parentId, { side, colorIndex, transparent = false, filled = false, x = 0, y = 0 }) {
  return { id, parentId, text: '', side, colorIndex, transparent, filled, x, y, image: null, childIds: [] };
}

/**
 * Creates a new map holding only an empty root node in the middle.
 * @param {() => string} [makeId]
 * @param {number} [now]
 * @returns {MindMap}
 */
export function createMap(makeId = generateId, now = Date.now()) {
  const rootId = makeId();
  const mapId = makeId();
  return {
    id: mapId,
    rootId,
    extraRootIds: [],
    images: {},
    createdAt: now,
    direction: DEFAULT_DIRECTION,
    shape: DEFAULT_SHAPE,
    background: DEFAULT_BACKGROUND,
    lineStyle: DEFAULT_LINE_STYLE,
    viewType: DEFAULT_VIEW_TYPE,
    view: { ...DEFAULT_ZERO_VIEW },
    nodes: { [rootId]: createNode(rootId, null, { side: 'center', colorIndex: 0, filled: true }) },
  };
}

/**
 * @param {MindMap} map
 * @returns {number}
 */
export function countNodes(map) {
  return Object.keys(map.nodes).length;
}

/**
 * @param {MindMap} map
 * @returns {boolean}
 */
export function canAddNode(map) {
  return countNodes(map) < LIMITS.MAX_NODES_PER_MAP;
}

/**
 * Depth of a node: root = 0, main branches = 1, and so on.
 * @param {MindMap} map
 * @param {string} nodeId
 * @returns {number}
 */
export function getNodeLevel(map, nodeId) {
  let level = ROOT_LEVEL;
  let current = map.nodes[nodeId];
  if (isSharedNode(current)) return SHARED_NODE_LEVEL;
  while (current && current.parentId !== null) {
    level += 1;
    current = map.nodes[current.parentId];
  }
  return level;
}

/**
 * @param {MindMap} map
 * @returns {string[]} Ids of every root (the first map plus the ones started with a long press).
 */
export function getRootIds(map) {
  return [map.rootId, ...(Array.isArray(map.extraRootIds) ? map.extraRootIds : [])];
}

/**
 * Starts another, independent map on the same canvas, centred on a world point.
 * @param {MindMap} map
 * @param {number} x
 * @param {number} y
 * @param {() => string} [makeId]
 * @returns {string | null} New root id, or null at the node / map limit or for bad coordinates.
 */
export function addRoot(map, x, y, makeId = generateId) {
  const isValidPoint = Number.isFinite(x) && Number.isFinite(y);
  if (!isValidPoint || !canAddNode(map) || getRootIds(map).length > LIMITS.MAX_EXTRA_ROOTS) return null;
  const root = createNode(makeId(), null, {
    side: 'center',
    colorIndex: getRootIds(map).length % BRANCH_COLOR_COUNT,
    filled: true,
    x: roundCoordinate(Math.max(-MAX_ROOT_OFFSET, Math.min(MAX_ROOT_OFFSET, x))),
    y: roundCoordinate(Math.max(-MAX_ROOT_OFFSET, Math.min(MAX_ROOT_OFFSET, y))),
  });
  map.nodes[root.id] = root;
  map.extraRootIds = [...getRootIds(map).slice(1), root.id];
  return root.id;
}

/**
 * Moves a secondary map (an extra root with everything below it) on the canvas.
 * The first map always stays at the centre, so it cannot be moved.
 * @param {MindMap} map
 * @param {string} rootId
 * @param {number} deltaX World units to move horizontally.
 * @param {number} deltaY World units to move vertically.
 * @returns {boolean} false for the first root, a non-root, an unknown id or invalid deltas.
 */
export function moveRoot(map, rootId, deltaX, deltaY) {
  const root = map.nodes[rootId];
  const isExtraRoot = getRootIds(map).slice(1).includes(rootId);
  if (!root || !isExtraRoot || !Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return false;
  root.x = roundCoordinate(sanitizeOffset(root.x + deltaX));
  root.y = roundCoordinate(sanitizeOffset(root.y + deltaY));
  return true;
}

/**
 * Width of a box: the level's width, widened when its picture is wider than the text area.
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {number} level
 * @returns {number}
 */
export function getNodeWidth(map, nodeId, level) {
  const baseWidth = getNodeStyle(level).width;
  const image = map.nodes[nodeId]?.image;
  if (!image) return baseWidth;
  return Math.max(baseWidth, image.width + 2 * (NODE_BOX.PADDING_X + NODE_BOX.BORDER));
}

/**
 * Side for a new main branch: fixed by the map direction, or — for balanced maps —
 * whichever side currently has fewer branches (right on a tie).
 * @param {MindMap} map
 * @param {string} rootId Root the new branch hangs from.
 * @returns {'left' | 'right' | 'down'}
 */
function pickSideForNewMainBranch(map, rootId) {
  const direction = getDirection(map);
  if (direction !== 'both') return direction;
  const rootChildren = map.nodes[rootId].childIds.map((id) => map.nodes[id]);
  const rightCount = rootChildren.filter((node) => node.side === 'right').length;
  return rightCount <= rootChildren.length - rightCount ? 'right' : 'left';
}

/**
 * Picks the first palette colour not yet used by a main branch of this root.
 * @param {MindMap} map
 * @param {string} rootId
 * @returns {number}
 */
function pickColorIndexForNewMainBranch(map, rootId) {
  const rootChildIds = map.nodes[rootId].childIds;
  const used = new Set(rootChildIds.map((id) => map.nodes[id].colorIndex));
  for (let index = 0; index < BRANCH_COLOR_COUNT; index += 1) {
    if (!used.has(index)) return index;
  }
  return rootChildIds.length % BRANCH_COLOR_COUNT;
}

/**
 * Adds a child branch under `parentId` ("إنشاء فرع").
 * @param {MindMap} map
 * @param {string} parentId
 * @param {() => string} [makeId]
 * @returns {string | null} New node id, or null when impossible (unknown parent / node limit).
 */
export function addChild(map, parentId, makeId = generateId) {
  const parent = map.nodes[parentId];
  if (!parent || isSharedNode(parent) || !canAddNode(map)) return null;

  const isMainBranch = parent.parentId === null;
  const child = createNode(makeId(), parentId, {
    side: isMainBranch ? pickSideForNewMainBranch(map, parent.id) : parent.side,
    colorIndex: isMainBranch ? pickColorIndexForNewMainBranch(map, parent.id) : parent.colorIndex,
    transparent: !isMainBranch && parent.transparent === true,
    filled: !isMainBranch && parent.filled === true,
  });
  map.nodes[child.id] = child;
  parent.childIds.push(child.id);
  return child.id;
}

/**
 * Adds a side branch next to `nodeId` — same parent, right after it ("إنشاء فرع جانبي").
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {() => string} [makeId]
 * @returns {string | null} New node id, or null for the root / unknown node / node limit.
 */
export function addSibling(map, nodeId, makeId = generateId) {
  const node = map.nodes[nodeId];
  if (!node || node.parentId === null || !canAddNode(map)) return null;

  const parent = map.nodes[node.parentId];
  const isMainBranch = parent.parentId === null;
  const sibling = createNode(makeId(), parent.id, {
    side: node.side,
    colorIndex: isMainBranch ? pickColorIndexForNewMainBranch(map, parent.id) : node.colorIndex,
    transparent: !isMainBranch && node.transparent === true,
    filled: !isMainBranch && node.filled === true,
  });
  map.nodes[sibling.id] = sibling;
  parent.childIds.splice(parent.childIds.indexOf(nodeId) + 1, 0, sibling.id);
  return sibling.id;
}

/**
 * Moves a branch next to one of its siblings (same parent and same side of the root).
 * @param {MindMap} map
 * @param {string} nodeId     Branch being moved.
 * @param {string} targetId   Sibling it lands next to.
 * @param {boolean} placeAfter true = right after the target, false = right before it.
 * @returns {boolean} false when nothing changed (not siblings, root, or already in that place).
 */
export function reorderSibling(map, nodeId, targetId, placeAfter) {
  const node = map.nodes[nodeId];
  const target = map.nodes[targetId];
  const areSiblings = node && target && nodeId !== targetId && node.parentId !== null
    && node.parentId === target.parentId && node.side === target.side;
  if (!areSiblings) return false;

  const parent = map.nodes[node.parentId];
  const remainingIds = parent.childIds.filter((id) => id !== nodeId);
  const targetIndex = remainingIds.indexOf(targetId);
  if (targetIndex === -1) return false;

  const reorderedIds = [...remainingIds];
  reorderedIds.splice(targetIndex + (placeAfter ? 1 : 0), 0, nodeId);
  const isUnchanged = reorderedIds.every((id, index) => id === parent.childIds[index]);
  if (isUnchanged) return false;
  parent.childIds = reorderedIds;
  return true;
}

/**
 * Number of nodes below `nodeId` (not counting the node itself).
 * @param {MindMap} map
 * @param {string} nodeId
 * @returns {number}
 */
export function getDescendantCount(map, nodeId) {
  const node = map.nodes[nodeId];
  if (!node) return 0;
  return node.childIds.reduce((total, childId) => total + 1 + getDescendantCount(map, childId), 0);
}

/**
 * Deletes a branch with everything below it ("مسح الفرع"). Extra maps can be removed as a whole;
 * the first root cannot.
 * @param {MindMap} map
 * @param {string} nodeId
 * @returns {{removedIds: string[], selectNextId: string} | null}
 */
export function removeBranch(map, nodeId) {
  const node = map.nodes[nodeId];
  const isExtraRoot = getRootIds(map).slice(1).includes(nodeId);
  if (isSharedNode(node)) {
    delete map.nodes[nodeId];
    return { removedIds: [nodeId], selectNextId: map.rootId };
  }
  if (!node || (node.parentId === null && !isExtraRoot)) return null;

  const removedIds = [];
  const pending = [nodeId];
  while (pending.length > 0) {
    const currentId = pending.pop();
    removedIds.push(currentId);
    pending.push(...map.nodes[currentId].childIds);
  }

  let selectNextId = map.rootId;
  if (isExtraRoot) {
    map.extraRootIds = map.extraRootIds.filter((id) => id !== nodeId);
  } else {
    const parent = map.nodes[node.parentId];
    parent.childIds = parent.childIds.filter((id) => id !== nodeId);
    selectNextId = parent.id;
  }
  removedIds.forEach((id) => delete map.nodes[id]);
  removedIds.push(...pruneSharedNodes(map));
  return { removedIds, selectNextId };
}

/* ---------------- Shared boxes (one box that belongs to several branches) ---------------- */

/**
 * A shared box has no single parent; it lists the branches it belongs to in `sourceIds`.
 * @param {MindNode | undefined} node
 * @returns {boolean}
 */
export function isSharedNode(node) {
  return Array.isArray(node?.sourceIds);
}

/**
 * @param {MindMap} map
 * @param {unknown} sourceIds
 * @returns {string[]} Unique ids of existing branches (roots and shared boxes cannot be sources).
 */
function filterSharedSources(map, sourceIds) {
  if (!Array.isArray(sourceIds)) return [];
  return [...new Set(sourceIds)].filter((id) => typeof id === 'string' && Object.hasOwn(map.nodes, id)
    && map.nodes[id].parentId !== null);
}

/**
 * Creates a box shared by several branches.
 * @param {MindMap} map
 * @param {string[]} sourceIds At least two branch ids.
 * @param {() => string} [makeId]
 * @returns {string | null} New id, or null for too few sources or the node limit.
 * @example addSharedNode(map, [firstBranchId, secondBranchId])
 */
export function addSharedNode(map, sourceIds, makeId = generateId) {
  const sources = filterSharedSources(map, sourceIds);
  if (sources.length < MIN_SHARED_SOURCES || !canAddNode(map)) return null;
  const colorIndex = map.nodes[sources[0]].colorIndex;
  const node = createNode(makeId(), null, { side: 'center', colorIndex, filled: true });
  map.nodes[node.id] = { ...node, sourceIds: sources };
  return node.id;
}

/**
 * Changes which branches share an existing shared box.
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {string[]} sourceIds
 * @returns {boolean} false for a non-shared box or too few sources.
 */
export function setSharedSources(map, nodeId, sourceIds) {
  const sources = filterSharedSources(map, sourceIds);
  if (!isSharedNode(map.nodes[nodeId]) || sources.length < MIN_SHARED_SOURCES) return false;
  map.nodes[nodeId].sourceIds = sources;
  return true;
}

/**
 * Forgets deleted sources and removes shared boxes that are no longer shared.
 * @param {MindMap} map
 * @returns {string[]} Ids of the removed shared boxes.
 */
function pruneSharedNodes(map) {
  const removedIds = [];
  for (const node of Object.values(map.nodes).filter(isSharedNode)) {
    node.sourceIds = filterSharedSources(map, node.sourceIds);
    if (node.sourceIds.length >= MIN_SHARED_SOURCES) continue;
    removedIds.push(node.id);
    delete map.nodes[node.id];
  }
  return removedIds;
}

/* ---------------- View type (mind map / table) ---------------- */

/**
 * Root of the tree a box belongs to. A shared box belongs to the tree of its first branch.
 * @param {MindMap} map
 * @param {string} nodeId
 * @returns {string | null} null for an unknown box.
 */
export function getTreeRootId(map, nodeId) {
  let current = map.nodes[nodeId];
  if (isSharedNode(current)) current = map.nodes[current.sourceIds[0]];
  while (current && current.parentId !== null) current = map.nodes[current.parentId];
  return current ? current.id : null;
}

/** @param {MindMap} map @returns {string} View type that trees without their own setting use. */
function getDefaultViewType(map) {
  return VIEW_TYPES.includes(map.viewType) ? map.viewType : DEFAULT_VIEW_TYPE;
}

/**
 * View type of one map on the canvas (each root with everything below it is one map).
 * @param {MindMap} map
 * @param {string} [rootId] Defaults to the first map.
 * @returns {string} One of VIEW_TYPES.
 */
export function getViewType(map, rootId = map.rootId) {
  const own = map.nodes?.[rootId]?.viewType;
  return VIEW_TYPES.includes(own) ? own : getDefaultViewType(map);
}

/**
 * Changes the view type of ONE map on the canvas.
 * @param {MindMap} map
 * @param {string} rootId Root of the map to change.
 * @param {string} viewType One of VIEW_TYPES.
 * @returns {boolean} false for an unknown view type or a box that is not a root.
 */
export function setTreeViewType(map, rootId, viewType) {
  if (!getRootIds(map).includes(rootId) || !VIEW_TYPES.includes(viewType)) return false;
  map.nodes[rootId].viewType = viewType;
  return true;
}

/**
 * Gives EVERY map on the canvas the same view type (and makes it the default for maps started later).
 * @param {MindMap} map
 * @param {string} viewType One of VIEW_TYPES.
 * @returns {boolean} false for an unknown view type.
 */
export function setMapViewType(map, viewType) {
  if (!VIEW_TYPES.includes(viewType)) return false;
  map.viewType = viewType;
  getRootIds(map).forEach((rootId) => { map.nodes[rootId].viewType = viewType; });
  return true;
}

/**
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {string} text
 * @returns {boolean} false when the node does not exist.
 */
export function setNodeText(map, nodeId, text) {
  const node = map.nodes[nodeId];
  if (!node) return false;
  node.text = normalizeNodeText(text);
  return true;
}

/**
 * Map title = first line of the root text (or the fallback while it is empty).
 * @param {MindMap} map
 * @param {string} fallbackTitle
 * @returns {string}
 */
export function getMapTitle(map, fallbackTitle) {
  const firstLine = getPlainText(map.nodes[map.rootId].text).split('\n').find((line) => line.trim() !== '');
  return firstLine ? firstLine.trim() : fallbackTitle;
}

/* ---------------- Style: colour, direction, shape ---------------- */

/**
 * @param {MindMap} map
 * @returns {MapDirection} The map direction (older saved maps grow on both sides).
 */
export function getDirection(map) {
  return MAP_DIRECTIONS.includes(map.direction) ? map.direction : DEFAULT_DIRECTION;
}

/**
 * @param {MindMap} map
 * @returns {NodeShape}
 */
export function getShape(map) {
  return NODE_SHAPES.includes(map.shape) ? map.shape : DEFAULT_SHAPE;
}

/**
 * Side a main branch gets for a direction ("both" keeps the stored left / right side).
 * @param {MapDirection} direction
 * @param {unknown} storedSide
 * @returns {'left' | 'right' | 'down'}
 */
function resolveMainBranchSide(direction, storedSide) {
  if (direction === 'both') return storedSide === 'left' ? 'left' : 'right';
  return direction;
}

/**
 * Wraps any integer into the palette range; null when the value is not an integer.
 * @param {unknown} value
 * @returns {number | null}
 */
function normalizeColorIndex(value) {
  if (!Number.isInteger(value)) return null;
  return ((value % BRANCH_COLOR_COUNT) + BRANCH_COLOR_COUNT) % BRANCH_COLOR_COUNT;
}

/**
 * Ids a style change applies to: the node and everything below it. The root only affects
 * itself, because its "branch" would otherwise be the whole map.
 * @param {MindMap} map
 * @param {string} nodeId
 * @returns {string[]}
 */
export function getBranchNodeIds(map, nodeId) {
  const node = map.nodes[nodeId];
  if (!node) return [];
  if (node.parentId === null) return [nodeId];

  const ids = [];
  const pending = [nodeId];
  while (pending.length > 0) {
    const currentId = pending.pop();
    ids.push(currentId);
    pending.push(...map.nodes[currentId].childIds);
  }
  return ids;
}

/**
 * Gives a branch (the node and its sub-branches) a palette colour.
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {number} colorIndex
 * @returns {boolean} false when the node or colour is invalid.
 */
export function setBranchColor(map, nodeId, colorIndex) {
  const isValidColor = Number.isInteger(colorIndex) && colorIndex >= 0 && colorIndex < BRANCH_COLOR_COUNT;
  const ids = getBranchNodeIds(map, nodeId);
  if (!isValidColor || ids.length === 0) return false;
  ids.forEach((id) => { map.nodes[id].colorIndex = colorIndex; });
  return true;
}

/**
 * Turns the background fill of a branch (the node and its sub-branches) on or off.
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {boolean} isTransparent
 * @returns {boolean} false when the node does not exist.
 */
export function setBranchTransparent(map, nodeId, isTransparent) {
  const ids = getBranchNodeIds(map, nodeId);
  if (ids.length === 0) return false;
  ids.forEach((id) => {
    map.nodes[id].transparent = isTransparent === true;
    if (isTransparent === true) map.nodes[id].filled = false;
  });
  return true;
}

/**
 * Paints (or clears) the background of a branch with its own colour. Filling turns
 * transparency off, because a box cannot be both.
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {boolean} isFilled
 * @returns {boolean} false when the node does not exist.
 */
export function setBranchFilled(map, nodeId, isFilled) {
  const ids = getBranchNodeIds(map, nodeId);
  if (ids.length === 0) return false;
  ids.forEach((id) => {
    map.nodes[id].filled = isFilled === true;
    if (isFilled === true) map.nodes[id].transparent = false;
  });
  return true;
}

/**
 * @param {MindNode} node
 * @returns {boolean} true when the box background is drawn in the branch colour.
 */
export function isNodeFilled(node) {
  return node.transparent !== true && node.filled === true;
}

const DARK_TEXT_COLOR = '#182220';
const LIGHT_TEXT_COLOR = '#ffffff';
const HEX_COLOR_PATTERN = /^#([0-9a-f]{6})$/i;
const LINEAR_RGB_THRESHOLD = 0.03928;
const LINEAR_RGB_DIVISOR = 12.92;
const LINEAR_RGB_OFFSET = 0.055;
const LINEAR_RGB_SCALE = 1.055;
const LINEAR_RGB_GAMMA = 2.4;
const LUMINANCE_WEIGHTS = Object.freeze({ red: 0.2126, green: 0.7152, blue: 0.0722 });
const MAX_CHANNEL_VALUE = 255;
const CONTRAST_FLARE = 0.05;

/**
 * @param {number} channel 0-255 colour channel.
 * @returns {number} Linearised channel used by the WCAG luminance formula.
 */
function toLinearChannel(channel) {
  const ratio = channel / MAX_CHANNEL_VALUE;
  return ratio <= LINEAR_RGB_THRESHOLD
    ? ratio / LINEAR_RGB_DIVISOR
    : ((ratio + LINEAR_RGB_OFFSET) / LINEAR_RGB_SCALE) ** LINEAR_RGB_GAMMA;
}

/**
 * @param {string} hex Colour such as "#226864".
 * @returns {number} WCAG relative luminance (0 = black, 1 = white); 0 for invalid input.
 */
function getRelativeLuminance(hex) {
  const match = HEX_COLOR_PATTERN.exec(hex);
  if (!match) return 0;
  const [red, green, blue] = [0, 2, 4].map((start) => toLinearChannel(parseInt(match[1].slice(start, start + 2), 16)));
  return LUMINANCE_WEIGHTS.red * red + LUMINANCE_WEIGHTS.green * green + LUMINANCE_WEIGHTS.blue * blue;
}

/**
 * Text colour (dark or white) that has the better contrast on a filled background.
 * @param {string} backgroundHex
 * @returns {string}
 */
export function getReadableTextColor(backgroundHex) {
  const backgroundLuminance = getRelativeLuminance(backgroundHex);
  const contrastWithLight = (1 + CONTRAST_FLARE) / (backgroundLuminance + CONTRAST_FLARE);
  const contrastWithDark = (backgroundLuminance + CONTRAST_FLARE) / (getRelativeLuminance(DARK_TEXT_COLOR) + CONTRAST_FLARE);
  return contrastWithLight >= contrastWithDark ? LIGHT_TEXT_COLOR : DARK_TEXT_COLOR;
}

/* ---------------- Fractions for equations ---------------- */

export const MAX_FRACTION_PART_LENGTH = 40;
const FRACTION_SLASH = '⁄';
const SUPERSCRIPT_CHARS = Object.freeze({
  0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹',
  '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', f: 'ᶠ', g: 'ᵍ', h: 'ʰ', i: 'ⁱ', j: 'ʲ', k: 'ᵏ', l: 'ˡ', m: 'ᵐ',
  n: 'ⁿ', o: 'ᵒ', p: 'ᵖ', r: 'ʳ', s: 'ˢ', t: 'ᵗ', u: 'ᵘ', v: 'ᵛ', w: 'ʷ', x: 'ˣ', y: 'ʸ', z: 'ᶻ',
});
const SUBSCRIPT_CHARS = Object.freeze({
  0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉',
  '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
  a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ',
  s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ',
});
const ARABIC_INDIC_DIGIT_PATTERN = /[٠-٩]/g;
const ARABIC_INDIC_ZERO_CODE_POINT = 0x0660;
const SIMPLE_PART_PATTERN = /^[\p{L}\p{N}.]+$/u;

/* Stacked-fraction token: "⟦numerator|denominator⟧" lives inside the plain node text. */
export const FRACTION_TOKEN_OPEN = '⟦';
export const FRACTION_TOKEN_CLOSE = '⟧';
export const FRACTION_TOKEN_SEPARATOR = '|';
const FRACTION_DELIMITER_PATTERN = /[⟦⟧|]/g;
const FRACTION_TOKEN_PATTERN = new RegExp(
  `${FRACTION_TOKEN_OPEN}([^⟦⟧|\\n]{1,${MAX_FRACTION_PART_LENGTH}})\\${FRACTION_TOKEN_SEPARATOR}([^⟦⟧|\\n]{1,${MAX_FRACTION_PART_LENGTH}})${FRACTION_TOKEN_CLOSE}`,
  'gu',
);

/**
 * @param {unknown} text
 * @returns {string} Trimmed, single-spaced and length-capped fraction part ("" when invalid).
 */
function normalizeFractionPart(text) {
  if (typeof text !== 'string') return '';
  return text.replace(FRACTION_DELIMITER_PATTERN, '').replace(/\s+/g, ' ').trim().slice(0, MAX_FRACTION_PART_LENGTH);
}

/**
 * Converts every character with a lookup table; null when one has no equivalent.
 * @param {string} text
 * @param {Readonly<Record<string, string>>} table
 * @returns {string | null}
 */
function convertWithTable(text, table) {
  const asciiText = text.replace(ARABIC_INDIC_DIGIT_PATTERN, (digit) => String(digit.codePointAt(0) - ARABIC_INDIC_ZERO_CODE_POINT));
  let converted = '';
  for (const character of asciiText) {
    const replacement = table[character];
    if (replacement === undefined) return null;
    converted += replacement;
  }
  return converted;
}

/**
 * Builds a one-line fraction for plain text boxes. When both parts can be written with
 * Unicode super / subscripts it gives the compact form "²⁄₃"; otherwise the safe linear
 * form "(a+b)/(c)". Returns null when either part is empty.
 * @param {unknown} numerator
 * @param {unknown} denominator
 * @returns {string | null}
 * @example buildFractionText('2', '3') // "²⁄₃"
 */
export function buildFractionText(numerator, denominator) {
  const top = normalizeFractionPart(numerator);
  const bottom = normalizeFractionPart(denominator);
  if (top === '' || bottom === '') return null;

  const superscript = convertWithTable(top, SUPERSCRIPT_CHARS);
  const subscript = convertWithTable(bottom, SUBSCRIPT_CHARS);
  if (superscript !== null && subscript !== null) return `${superscript}${FRACTION_SLASH}${subscript}`;

  const wrap = (part) => (SIMPLE_PART_PATTERN.test(part) ? part : `(${part})`);
  return `${wrap(top)}/${wrap(bottom)}`;
}

/**
 * Builds the token that renders as a stacked fraction (numerator over a bar over denominator).
 * Delimiter characters inside the parts are removed so a token can never be forged or broken.
 * @param {unknown} numerator
 * @param {unknown} denominator
 * @returns {string | null} null when either part is empty.
 * @example buildFractionToken('a+b', 'c') // "⟦a+b|c⟧"
 */
export function buildFractionToken(numerator, denominator) {
  const top = normalizeFractionPart(numerator);
  const bottom = normalizeFractionPart(denominator);
  if (top === '' || bottom === '') return null;
  return `${FRACTION_TOKEN_OPEN}${top}${FRACTION_TOKEN_SEPARATOR}${bottom}${FRACTION_TOKEN_CLOSE}`;
}

/**
 * @typedef {{ type: 'text', value: string } | { type: 'fraction', numerator: string, denominator: string }} TextSegment
 */

/**
 * Splits node text into plain-text runs and fractions, in reading order.
 * Anything that is not a complete, valid token stays ordinary text (so bad data never throws).
 * @param {unknown} text
 * @returns {TextSegment[]}
 * @example parseTextSegments('x ⟦1|2⟧') // [{type:'text',value:'x '},{type:'fraction',numerator:'1',denominator:'2'}]
 */
export function parseTextSegments(text) {
  const source = typeof text === 'string' ? text : '';
  const segments = [];
  let cursor = 0;
  for (const match of source.matchAll(FRACTION_TOKEN_PATTERN)) {
    const numerator = match[1].trim();
    const denominator = match[2].trim();
    if (numerator === '' || denominator === '') continue;
    if (match.index > cursor) segments.push({ type: 'text', value: source.slice(cursor, match.index) });
    segments.push({ type: 'fraction', numerator, denominator });
    cursor = match.index + match[0].length;
  }
  if (cursor < source.length) segments.push({ type: 'text', value: source.slice(cursor) });
  return segments;
}

/**
 * @param {unknown} text
 * @returns {boolean} True when the text holds at least one stacked fraction.
 */
export function hasFraction(text) {
  return parseTextSegments(text).some((segment) => segment.type === 'fraction');
}

/**
 * Plain one-line version of the text (fractions become "2/3" or "(a+b)/(c)"),
 * for titles, lists and screen readers.
 * @param {unknown} text
 * @returns {string}
 */
export function getPlainText(text) {
  return parseTextSegments(text)
    .map((segment) => (segment.type === 'text' ? segment.value : buildFractionText(segment.numerator, segment.denominator) ?? ''))
    .join('');
}

/**
 * Removes a token that was cut in half by the length limit (e.g. "abc ⟦12|3").
 * @param {string} clippedText
 * @returns {string}
 */
function dropBrokenTrailingFraction(clippedText) {
  const lastOpen = clippedText.lastIndexOf(FRACTION_TOKEN_OPEN);
  if (lastOpen === -1 || clippedText.indexOf(FRACTION_TOKEN_CLOSE, lastOpen) !== -1) return clippedText;
  return clippedText.slice(0, lastOpen);
}

/**
 * @typedef {{ type: 'word', value: string } | { type: 'fraction', numerator: string, denominator: string }} LineItem
 */

/**
 * Word-wraps text that may contain fractions. A fraction is never split; it is placed like a word.
 * Used by the PDF export so the canvas lines match what the box shows on screen.
 * @param {string} text
 * @param {number} maxWidth
 * @param {(item: LineItem) => number} measureItem Width of a word or a stacked fraction.
 * @param {number} spaceWidth Width of the gap between two items.
 * @returns {LineItem[][]} Lines of items (an empty line is an empty array).
 */
export function wrapRichTextLines(text, maxWidth, measureItem, spaceWidth) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    let currentLine = [];
    let currentWidth = 0;
    const items = splitParagraphIntoItems(paragraph)
      .flatMap((item) => splitOversizedWord(item, maxWidth, measureItem));
    for (const item of items) {
      const itemWidth = measureItem(item);
      const gap = currentLine.length > 0 ? spaceWidth : 0;
      if (currentLine.length > 0 && currentWidth + gap + itemWidth > maxWidth) {
        lines.push(currentLine);
        currentLine = [];
        currentWidth = 0;
      }
      currentWidth += (currentLine.length > 0 ? spaceWidth : 0) + itemWidth;
      currentLine.push(item);
    }
    lines.push(currentLine);
  }
  return lines;
}

/**
 * A single word wider than the box (a long link, say) is cut into pieces that each fit,
 * so it wraps inside the box instead of running outside it. Fractions and short words stay whole.
 * @param {LineItem} item
 * @param {number} maxWidth
 * @param {(item: LineItem) => number} measureItem
 * @returns {LineItem[]}
 */
function splitOversizedWord(item, maxWidth, measureItem) {
  if (item.type !== 'word' || measureItem(item) <= maxWidth) return [item];
  const pieces = [];
  let currentPiece = '';
  for (const character of item.value) {
    const candidate = currentPiece + character;
    if (currentPiece && measureItem({ type: 'word', value: candidate }) > maxWidth) {
      pieces.push(currentPiece);
      currentPiece = '';
    }
    currentPiece += character;
  }
  if (currentPiece) pieces.push(currentPiece);
  return pieces.map((value) => ({ type: 'word', value }));
}

/**
 * @param {string} paragraph One line of node text (no "\n").
 * @returns {LineItem[]} Words and fractions; whitespace separates words only outside fractions.
 */
function splitParagraphIntoItems(paragraph) {
  const items = [];
  for (const segment of parseTextSegments(paragraph)) {
    if (segment.type === 'fraction') {
      items.push(segment);
      continue;
    }
    for (const word of segment.value.split(/\s+/).filter(Boolean)) items.push({ type: 'word', value: word });
  }
  return items;
}

/* ---------------- Pictures inside boxes ---------------- */

/**
 * @param {MindMap} map
 * @returns {boolean} false once the map holds as many pictures as allowed.
 */
export function canAddImage(map) {
  return Object.values(map.nodes).filter((node) => node.image).length < IMAGE_LIMITS.MAX_PER_MAP;
}

/**
 * @param {number} width
 * @returns {number} Width clamped to the allowed range (whole pixels).
 */
export function clampImageWidth(width) {
  return Math.round(Math.min(IMAGE_LIMITS.MAX_WIDTH, Math.max(IMAGE_LIMITS.MIN_WIDTH, width)));
}

/**
 * Puts a picture in a box (replacing the old one). The picture starts as wide as the box's text area.
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {{dataUrl: string, ratio: number}} picture JPEG data URL and height / width.
 * @param {() => string} [makeId]
 * @returns {boolean} false for an unknown box, an invalid picture or the picture limit.
 */
export function setNodeImage(map, nodeId, { dataUrl, ratio }, makeId = generateId) {
  const node = map.nodes[nodeId];
  const isValidPicture = typeof dataUrl === 'string' && dataUrl.length <= IMAGE_LIMITS.MAX_DATA_LENGTH
    && IMAGE_DATA_URL_PATTERN.test(dataUrl) && Number.isFinite(ratio);
  if (!node || !isValidPicture || (!node.image && !canAddImage(map))) return false;

  const textAreaWidth = getNodeStyle(getNodeLevel(map, nodeId)).width - 2 * (NODE_BOX.PADDING_X + NODE_BOX.BORDER);
  const id = makeId();
  map.images = { ...map.images, [id]: dataUrl };
  node.image = {
    id,
    width: clampImageWidth(textAreaWidth),
    ratio: Math.min(IMAGE_LIMITS.MAX_RATIO, Math.max(IMAGE_LIMITS.MIN_RATIO, ratio)),
  };
  return true;
}

/**
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {number} width
 * @returns {boolean} false when the box has no picture.
 */
export function setNodeImageWidth(map, nodeId, width) {
  const image = map.nodes[nodeId]?.image;
  if (!image || !Number.isFinite(width)) return false;
  image.width = clampImageWidth(width);
  return true;
}

/**
 * Removes the picture of a box (the data stays until the map is saved so "undo" can bring it back).
 * @param {MindMap} map
 * @param {string} nodeId
 * @returns {boolean} false when there was no picture.
 */
export function removeNodeImage(map, nodeId) {
  const node = map.nodes[nodeId];
  if (!node || !node.image) return false;
  node.image = null;
  return true;
}

/**
 * @param {MindMap} map
 * @returns {Record<string, string>} Only the pictures some box still uses.
 */
export function pickReferencedImages(map) {
  const used = {};
  for (const node of Object.values(map.nodes)) {
    if (node.image && map.images?.[node.image.id]) used[node.image.id] = map.images[node.image.id];
  }
  return used;
}

/* ---------------- Undo / redo states ---------------- */

/**
 * Text form of everything an undo should bring back (not the view, and not picture data,
 * which is only ever added to the map's picture list).
 * @param {MindMap} map
 * @returns {string}
 */
export function serializeMapState(map) {
  const { rootId, extraRootIds, direction, shape, background, lineStyle, nodes } = map;
  return JSON.stringify({
    rootId, extraRootIds: extraRootIds ?? [], direction, shape, background, lineStyle, viewType: getDefaultViewType(map), nodes,
  });
}

/**
 * @param {MindMap} map
 * @param {string} state A value produced by serializeMapState.
 */
export function restoreMapState(map, state) {
  Object.assign(map, JSON.parse(state));
}

/**
 * Changes the direction the map grows in and moves every branch to its new side.
 * @param {MindMap} map
 * @param {string} direction One of MAP_DIRECTIONS.
 * @returns {boolean} false for an unknown direction.
 */
export function setMapDirection(map, direction) {
  if (!MAP_DIRECTIONS.includes(direction)) return false;
  if (getDirection(map) === direction) return true;

  map.direction = direction;
  for (const rootId of getRootIds(map)) {
    map.nodes[rootId].childIds.forEach((childId, index) => {
      const side = direction === 'both' ? BALANCED_SIDES[index % BALANCED_SIDES.length] : direction;
      getBranchNodeIds(map, childId).forEach((id) => { map.nodes[id].side = side; });
    });
  }
  return true;
}

/**
 * @param {MindMap} map
 * @param {string} shape One of NODE_SHAPES.
 * @returns {boolean} false for an unknown shape.
 */
export function setMapShape(map, shape) {
  if (!NODE_SHAPES.includes(shape)) return false;
  map.shape = shape;
  return true;
}

/**
 * @param {MindMap} map
 * @returns {LineStyle}
 */
export function getLineStyle(map) {
  return LINE_STYLES.includes(map.lineStyle) ? map.lineStyle : DEFAULT_LINE_STYLE;
}

/**
 * @param {MindMap} map
 * @param {string} lineStyle One of LINE_STYLES.
 * @returns {boolean} false for an unknown style.
 */
export function setMapLineStyle(map, lineStyle) {
  if (!LINE_STYLES.includes(lineStyle)) return false;
  map.lineStyle = lineStyle;
  return true;
}

/**
 * @param {MindMap} map
 * @returns {{key: string, light: string, dark: string | null}} The map's background option (falls back to the default).
 */
export function getBackgroundOption(map) {
  return BACKGROUND_OPTIONS.find((option) => option.key === map.background) ?? BACKGROUND_OPTIONS[0];
}

/**
 * @param {MindMap} map
 * @param {string} key One of the BACKGROUND_OPTIONS keys.
 * @returns {boolean} false for an unknown key.
 */
export function setMapBackground(map, key) {
  if (!BACKGROUND_OPTIONS.some((option) => option.key === key)) return false;
  map.background = key;
  return true;
}

/* ---------------- Layout ---------------- */

/**
 * Layout for maps that grow downward: the root is at the top, every box has its children
 * in a row below it, and each subtree gets its own horizontal slot. The root sits at (0, 0).
 * @param {MindMap} map
 * @param {string} treeRootId
 * @param {Record<string, number>} measuredHeights
 * @returns {Record<string, NodeBox>}
 */
function computeDownwardLayout(map, treeRootId, measuredHeights) {
  /** @type {Record<string, NodeBox>} */
  const boxes = {};
  const heightOf = (id) => Math.max(LAYOUT.MIN_NODE_HEIGHT, measuredHeights[id] ?? LAYOUT.MIN_NODE_HEIGHT);
  const childrenOf = (id) => map.nodes[id].childIds;
  const subtreeWidths = new Map();

  /** @param {string[]} ids @param {number} level */
  function blockWidth(ids, level) {
    return ids.reduce((sum, id) => sum + subtreeWidth(id, level), 0) + LAYOUT.SIBLING_GAP * Math.max(0, ids.length - 1);
  }

  /** @param {string} id @param {number} level */
  function subtreeWidth(id, level) {
    if (!subtreeWidths.has(id)) {
      const ownWidth = getNodeWidth(map, id, level);
      subtreeWidths.set(id, Math.max(ownWidth, blockWidth(childrenOf(id), level + 1)));
    }
    return subtreeWidths.get(id);
  }

  /**
   * @param {string} id
   * @param {number} level
   * @param {number} left Left edge of the horizontal slot reserved for this subtree.
   * @param {number} top  Top edge of this box.
   */
  function place(id, level, left, top) {
    const slotWidth = subtreeWidth(id, level);
    const height = heightOf(id);
    boxes[id] = { x: left + slotWidth / 2, y: top + height / 2, width: getNodeWidth(map, id, level), height };

    const children = childrenOf(id);
    let childLeft = left + (slotWidth - blockWidth(children, level + 1)) / 2;
    const childTop = top + height + LAYOUT.LEVEL_GAP;
    for (const childId of children) {
      place(childId, level + 1, childLeft, childTop);
      childLeft += subtreeWidth(childId, level + 1) + LAYOUT.SIBLING_GAP;
    }
  }

  const rootSlotWidth = subtreeWidth(treeRootId, ROOT_LEVEL);
  place(treeRootId, ROOT_LEVEL, -rootSlotWidth / 2, -heightOf(treeRootId) / 2);
  return boxes;
}

/**
 * Computes a box for every node of every map on the canvas. The first root sits at (0, 0)
 * and every extra root at its own stored position.
 * @param {MindMap} map
 * @param {Record<string, number>} measuredHeights Rendered height per node id (px).
 * @returns {Record<string, NodeBox>}
 */
export function computeLayout(map, measuredHeights) {
  /** @type {Record<string, NodeBox>} */
  const boxes = {};
  for (const treeRootId of getRootIds(map)) {
    const { x: offsetX = 0, y: offsetY = 0 } = treeRootId === map.rootId ? {} : map.nodes[treeRootId];
    const treeBoxes = computeTreeLayout(map, treeRootId, measuredHeights);
    for (const [id, box] of Object.entries(treeBoxes)) boxes[id] = { ...box, x: box.x + offsetX, y: box.y + offsetY };
  }
  return boxes;
}

/**
 * Layout of one tree around its root at (0, 0): main branches grow to the right and left
 * (or downward), each subtree gets its own slot and parents are centred against their children.
 * @param {MindMap} map
 * @param {string} treeRootId
 * @param {Record<string, number>} measuredHeights
 * @returns {Record<string, NodeBox>}
 */
function computeTreeLayout(map, treeRootId, measuredHeights) {
  if (getDirection(map) === 'down') return computeDownwardLayout(map, treeRootId, measuredHeights);

  /** @type {Record<string, NodeBox>} */
  const boxes = {};
  const heightOf = (id) => Math.max(LAYOUT.MIN_NODE_HEIGHT, measuredHeights[id] ?? LAYOUT.MIN_NODE_HEIGHT);
  const childrenOf = (id) => map.nodes[id].childIds;
  const blockHeight = (ids) => ids.reduce((sum, id) => sum + subtreeHeight(id), 0)
    + LAYOUT.VERTICAL_GAP * Math.max(0, ids.length - 1);

  const subtreeHeights = new Map();
  /** @param {string} id */
  function subtreeHeight(id) {
    if (!subtreeHeights.has(id)) {
      subtreeHeights.set(id, Math.max(heightOf(id), blockHeight(childrenOf(id))));
    }
    return subtreeHeights.get(id);
  }

  /**
   * @param {string} id
   * @param {number} level
   * @param {'left' | 'right'} side
   * @param {number} top        Top of the vertical slot reserved for this subtree.
   * @param {number} parentEdgeX Edge of the parent box this node hangs from.
   */
  function place(id, level, side, top, parentEdgeX) {
    const width = getNodeWidth(map, id, level);
    const slotHeight = subtreeHeight(id);
    const direction = side === 'right' ? 1 : -1;
    const centerX = parentEdgeX + direction * (LAYOUT.HORIZONTAL_GAP + width / 2);
    boxes[id] = { x: centerX, y: top + slotHeight / 2, width, height: heightOf(id) };

    const children = childrenOf(id);
    let childTop = top + (slotHeight - blockHeight(children)) / 2;
    for (const childId of children) {
      place(childId, level + 1, side, childTop, centerX + (direction * width) / 2);
      childTop += subtreeHeight(childId) + LAYOUT.VERTICAL_GAP;
    }
  }

  const rootWidth = getNodeWidth(map, treeRootId, ROOT_LEVEL);
  boxes[treeRootId] = { x: 0, y: 0, width: rootWidth, height: heightOf(treeRootId) };

  for (const side of /** @type {const} */ (['right', 'left'])) {
    const sideIds = childrenOf(treeRootId).filter((id) => map.nodes[id].side === side);
    let top = -blockHeight(sideIds) / 2;
    const direction = side === 'right' ? 1 : -1;
    for (const id of sideIds) {
      place(id, 1, side, top, (direction * rootWidth) / 2);
      top += subtreeHeight(id) + LAYOUT.VERTICAL_GAP;
    }
  }
  return boxes;
}

/**
 * @param {Record<string, NodeBox>} boxes
 * @returns {Bounds}
 */
export function getContentBounds(boxes) {
  const all = Object.values(boxes);
  if (all.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  const minX = Math.min(...all.map((box) => box.x - box.width / 2));
  const maxX = Math.max(...all.map((box) => box.x + box.width / 2));
  const minY = Math.min(...all.map((box) => box.y - box.height / 2));
  const maxY = Math.max(...all.map((box) => box.y + box.height / 2));
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/**
 * Line joining the facing edges of a parent and a child box: a smooth curve,
 * or (angled) straight segments with right-angle corners.
 * @param {NodeBox} parentBox
 * @param {NodeBox} childBox
 * @param {NodeSide} side
 * @param {LineStyle} [lineStyle]
 * @returns {string} SVG path data (also usable with Path2D).
 */
export function getConnectorPathData(parentBox, childBox, side, lineStyle = DEFAULT_LINE_STYLE) {
  const isAngled = lineStyle === 'angled';
  if (side === 'down') {
    const startY = parentBox.y + parentBox.height / 2;
    const endY = childBox.y - childBox.height / 2;
    const middleY = (startY + endY) / 2;
    const [px, sy, cx, my, ey] = [parentBox.x, startY, childBox.x, middleY, endY].map(roundCoordinate);
    if (isAngled) return `M ${px} ${sy} L ${px} ${my} L ${cx} ${my} L ${cx} ${ey}`;
    return `M ${px} ${sy} C ${px} ${my}, ${cx} ${my}, ${cx} ${ey}`;
  }
  const direction = side === 'left' ? -1 : 1;
  const startX = parentBox.x + (direction * parentBox.width) / 2;
  const endX = childBox.x - (direction * childBox.width) / 2;
  const middleX = (startX + endX) / 2;
  const [sx, sy, mx, ex, ey] = [startX, parentBox.y, middleX, endX, childBox.y].map(roundCoordinate);
  if (isAngled) return `M ${sx} ${sy} L ${mx} ${sy} L ${mx} ${ey} L ${ex} ${ey}`;
  return `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ey}, ${ex} ${ey}`;
}

/* ---------------- Infinite canvas view maths ---------------- */

/**
 * @param {number} scale
 * @returns {number}
 */
export function clampScale(scale) {
  return Math.min(VIEW_LIMITS.MAX_SCALE, Math.max(VIEW_LIMITS.MIN_SCALE, scale));
}

/**
 * CSS transform values that place the view centre in the middle of the screen.
 * @param {ViewState} view
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @returns {{x: number, y: number, scale: number}}
 */
export function viewToTransform(view, viewportWidth, viewportHeight) {
  return {
    x: viewportWidth / 2 - view.cx * view.scale,
    y: viewportHeight / 2 - view.cy * view.scale,
    scale: view.scale,
  };
}

/**
 * @param {ViewState} view
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @param {number} screenX
 * @param {number} screenY
 * @returns {{x: number, y: number}}
 */
export function screenToWorld(view, viewportWidth, viewportHeight, screenX, screenY) {
  return {
    x: view.cx + (screenX - viewportWidth / 2) / view.scale,
    y: view.cy + (screenY - viewportHeight / 2) / view.scale,
  };
}

/**
 * Zooms by `factor` while keeping the world point under (anchorX, anchorY) fixed.
 * @param {ViewState} view
 * @param {number} factor
 * @param {number} anchorX Screen x of the pinch / cursor centre.
 * @param {number} anchorY Screen y of the pinch / cursor centre.
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @returns {ViewState}
 */
export function zoomAt(view, factor, anchorX, anchorY, viewportWidth, viewportHeight) {
  const anchorWorld = screenToWorld(view, viewportWidth, viewportHeight, anchorX, anchorY);
  const scale = clampScale(view.scale * factor);
  return {
    cx: anchorWorld.x - (anchorX - viewportWidth / 2) / scale,
    cy: anchorWorld.y - (anchorY - viewportHeight / 2) / scale,
    scale,
  };
}

/**
 * Moves the content by (deltaX, deltaY) screen pixels.
 * @param {ViewState} view
 * @param {number} deltaX
 * @param {number} deltaY
 * @returns {ViewState}
 */
export function panBy(view, deltaX, deltaY) {
  return { cx: view.cx - deltaX / view.scale, cy: view.cy - deltaY / view.scale, scale: view.scale };
}

/**
 * View that shows `bounds` completely (never zoomed in beyond 100%).
 * @param {Bounds} bounds
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @param {number} [padding]
 * @returns {ViewState}
 */
export function fitView(bounds, viewportWidth, viewportHeight, padding = 48) {
  const availableWidth = Math.max(1, viewportWidth - padding * 2);
  const availableHeight = Math.max(1, viewportHeight - padding * 2);
  const wanted = Math.min(
    availableWidth / Math.max(1, bounds.width),
    availableHeight / Math.max(1, bounds.height),
    VIEW_LIMITS.DEFAULT_SCALE,
  );
  return {
    cx: (bounds.minX + bounds.maxX) / 2,
    cy: (bounds.minY + bounds.maxY) / 2,
    scale: clampScale(wanted),
  };
}

/**
 * Pans the view by the minimum amount needed for `box` to be inside the screen margins.
 * @param {ViewState} view
 * @param {NodeBox} box
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @param {{top: number, right: number, bottom: number, left: number}} margins
 * @returns {ViewState}
 */
export function revealBox(view, box, viewportWidth, viewportHeight, margins) {
  const { x, y, scale } = viewToTransform(view, viewportWidth, viewportHeight);
  const left = (box.x - box.width / 2) * scale + x;
  const right = (box.x + box.width / 2) * scale + x;
  const top = (box.y - box.height / 2) * scale + y;
  const bottom = (box.y + box.height / 2) * scale + y;

  let deltaX = 0;
  let deltaY = 0;
  if (right > viewportWidth - margins.right) deltaX = viewportWidth - margins.right - right;
  if (left + deltaX < margins.left) deltaX = margins.left - left;
  if (bottom > viewportHeight - margins.bottom) deltaY = viewportHeight - margins.bottom - bottom;
  if (top + deltaY < margins.top) deltaY = margins.top - top;
  return panBy(view, deltaX, deltaY);
}

/* ---------------- Validation of stored data ---------------- */

/**
 * @param {unknown} rawView
 * @returns {ViewState}
 */
function sanitizeView(rawView) {
  if (!isPlainObject(rawView)) return { ...DEFAULT_ZERO_VIEW };
  const { cx, cy, scale } = rawView;
  if (![cx, cy, scale].every((value) => typeof value === 'number' && Number.isFinite(value))) {
    return { ...DEFAULT_ZERO_VIEW };
  }
  return { cx: /** @type {number} */ (cx), cy: /** @type {number} */ (cy), scale: clampScale(/** @type {number} */ (scale)) };
}

/**
 * @param {unknown} rawImages
 * @returns {Record<string, string>} Only well-formed JPEG data URLs under safe ids.
 */
function sanitizeImages(rawImages) {
  /** @type {Record<string, string>} */
  const images = {};
  if (!isPlainObject(rawImages)) return images;
  for (const [key, value] of Object.entries(rawImages)) {
    const isValid = SAFE_ID_PATTERN.test(key) && !UNSAFE_KEYS.has(key) && typeof value === 'string'
      && value.length <= IMAGE_LIMITS.MAX_DATA_LENGTH && IMAGE_DATA_URL_PATTERN.test(value);
    if (isValid) images[key] = value;
  }
  return images;
}

/**
 * @param {unknown} rawImage
 * @param {Record<string, string>} images Already sanitized picture list.
 * @returns {NodeImage | null}
 */
function sanitizeNodeImage(rawImage, images) {
  if (!isPlainObject(rawImage) || typeof rawImage.id !== 'string' || !Object.hasOwn(images, rawImage.id)) return null;
  if (!Number.isFinite(rawImage.width) || !Number.isFinite(rawImage.ratio)) return null;
  return {
    id: rawImage.id,
    width: clampImageWidth(/** @type {number} */ (rawImage.width)),
    ratio: Math.min(IMAGE_LIMITS.MAX_RATIO, Math.max(IMAGE_LIMITS.MIN_RATIO, /** @type {number} */ (rawImage.ratio))),
  };
}

/**
 * @param {unknown} value
 * @returns {number} A finite, bounded coordinate (0 otherwise).
 */
function sanitizeOffset(value) {
  return Number.isFinite(value) ? Math.max(-MAX_ROOT_OFFSET, Math.min(MAX_ROOT_OFFSET, /** @type {number} */ (value))) : 0;
}

/**
 * Re-adds the valid shared boxes of stored data (they are not reachable from any root).
 * @param {Record<string, unknown>} sourceNodes Untrusted stored nodes.
 * @param {{nodes: Record<string, MindNode>, images: Record<string, string>}} map Already sanitized tree.
 * @param {(value: unknown) => boolean} isValidId
 */
function restoreSharedNodes(sourceNodes, map, isValidId) {
  for (const [id, source] of Object.entries(sourceNodes)) {
    if (Object.keys(map.nodes).length >= LIMITS.MAX_NODES_PER_MAP) return;
    if (!isValidId(id) || Object.hasOwn(map.nodes, id) || !isPlainObject(source)) continue;
    const sources = filterSharedSources(map, source.sourceIds).filter((sourceId) => !isSharedNode(map.nodes[sourceId]));
    if (sources.length < MIN_SHARED_SOURCES) continue;
    const colorIndex = normalizeColorIndex(source.colorIndex) ?? 0;
    const transparent = source.transparent === true;
    const node = createNode(id, null, { side: 'center', colorIndex, transparent, filled: !transparent && source.filled === true });
    map.nodes[id] = {
      ...node, text: normalizeNodeText(source.text), image: sanitizeNodeImage(source.image, map.images), sourceIds: sources,
    };
  }
}

/**
 * Rebuilds a map from untrusted data (e.g. localStorage). Only nodes reachable from
 * the root are kept, so cycles, orphans, oversized text and bogus ids cannot survive.
 * @param {unknown} raw
 * @returns {MindMap | null} null when the data is not a usable map.
 */
export function sanitizeMap(raw) {
  if (!isPlainObject(raw) || !isPlainObject(raw.nodes)) return null;
  const { id, rootId } = raw;
  const sourceNodes = raw.nodes;
  const direction = MAP_DIRECTIONS.includes(raw.direction) ? raw.direction : DEFAULT_DIRECTION;
  const shape = NODE_SHAPES.includes(raw.shape) ? raw.shape : DEFAULT_SHAPE;
  const lineStyle = LINE_STYLES.includes(raw.lineStyle) ? raw.lineStyle : DEFAULT_LINE_STYLE;
  const background = BACKGROUND_OPTIONS.some((option) => option.key === raw.background) ? raw.background : DEFAULT_BACKGROUND;
  const isValidId = (value) => typeof value === 'string' && SAFE_ID_PATTERN.test(value) && !UNSAFE_KEYS.has(value);
  if (!isValidId(id) || !isValidId(rootId) || !Object.hasOwn(sourceNodes, rootId)) return null;

  /** @type {Record<string, MindNode>} */
  const nodes = {};
  const images = sanitizeImages(raw.images);
  const sourceExtraRootIds = Array.isArray(raw.extraRootIds) ? [...new Set(raw.extraRootIds)] : [];
  const extraCandidates = sourceExtraRootIds
    .filter((value) => isValidId(value) && value !== rootId && Object.hasOwn(sourceNodes, value))
    .slice(0, LIMITS.MAX_EXTRA_ROOTS);
  // Every root is queued first so none of them is lost when the node limit is reached.
  const queue = [rootId, ...extraCandidates].map((sourceId) => (
    { sourceId, parentId: null, inheritedSide: 'center', inheritedColor: 0 }
  ));

  while (queue.length > 0 && Object.keys(nodes).length < LIMITS.MAX_NODES_PER_MAP) {
    const { sourceId, parentId, inheritedSide, inheritedColor } = queue.shift();
    const source = sourceNodes[sourceId];
    if (!isPlainObject(source) || Object.hasOwn(nodes, sourceId)) continue;

    const isRoot = parentId === null;
    const isMainBranch = !isRoot && nodes[parentId].parentId === null;
    const side = isRoot ? 'center' : (isMainBranch ? resolveMainBranchSide(direction, source.side) : inheritedSide);
    const colorIndex = normalizeColorIndex(source.colorIndex) ?? (isRoot ? 0 : inheritedColor);
    const transparent = source.transparent === true;
    const filled = !transparent && (isRoot ? source.filled !== false : source.filled === true);

    const isExtraRoot = isRoot && sourceId !== rootId;
    nodes[sourceId] = {
      id: sourceId,
      parentId,
      text: normalizeNodeText(source.text),
      side,
      colorIndex,
      transparent,
      filled,
      x: isExtraRoot ? sanitizeOffset(source.x) : 0,
      y: isExtraRoot ? sanitizeOffset(source.y) : 0,
      image: sanitizeNodeImage(source.image, images),
      childIds: [],
      ...(isRoot && VIEW_TYPES.includes(source.viewType) ? { viewType: source.viewType } : {}),
    };
    if (!isRoot) nodes[parentId].childIds.push(sourceId);

    const sourceChildIds = Array.isArray(source.childIds) ? source.childIds : [];
    for (const childId of sourceChildIds) {
      if (isValidId(childId)) queue.push({ sourceId: childId, parentId: sourceId, inheritedSide: side, inheritedColor: colorIndex });
    }
  }

  restoreSharedNodes(sourceNodes, { nodes, images }, isValidId);
  const extraRootIds = extraCandidates.filter((candidate) => nodes[candidate]?.parentId === null);
  const usedImages = pickReferencedImages({ nodes, images });

  return {
    id,
    rootId,
    extraRootIds,
    images: usedImages,
    createdAt: Number.isFinite(raw.createdAt) ? /** @type {number} */ (raw.createdAt) : Date.now(),
    direction,
    shape,
    background,
    lineStyle,
    viewType: VIEW_TYPES.includes(raw.viewType) ? raw.viewType : DEFAULT_VIEW_TYPE,
    view: sanitizeView(raw.view),
    nodes,
  };
}

/* ################################################################
   3. PDF HELPERS
   ################################################################ */

/* ============================================================
   MINDMAP PDF (pure helpers)
   ------------------------------------------------------------
   Everything needed to turn a rendered map image into a PDF
   file without any third-party library, so Arabic text keeps the
   browser's own shaping (the map is drawn on a canvas first and
   embedded here as a JPEG):
     - buildPdfDocument   : writes a one-page PDF around a JPEG
     - computePageLayout  : fits the image on an A4 page
     - wrapTextLines      : word-wraps text for the canvas
     - detectTextDirection: rtl / ltr from the first strong letter
     - buildPdfFileName   : safe download file name
   ============================================================ */

/**
 * @typedef {Object} PageLayout
 * @property {number} pageWidth
 * @property {number} pageHeight
 * @property {number} imageX
 * @property {number} imageY
 * @property {number} imageWidth
 * @property {number} imageHeight
 */

const A4_SHORT_SIDE_PT = 595.28;
const A4_LONG_SIDE_PT = 841.89;
const PAGE_MARGIN_PT = 28;
const PDF_DECIMALS = 2;
const XREF_OFFSET_DIGITS = 10;
const DEFAULT_FILE_BASE_NAME = 'mindmap';
const MAX_FILE_BASE_NAME_LENGTH = 80;
const RTL_LETTER_PATTERN = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LTR_LETTER_PATTERN = /\p{L}/u;

const textEncoder = new TextEncoder();
const DEFAULT_PAGE_BACKGROUND_HEX = '#ffffff';

/**
 * @param {number} value
 * @returns {string}
 */
function formatNumber(value) {
  return Number(value.toFixed(PDF_DECIMALS)).toString();
}

/**
 * Converts "#rrggbb" to PDF colour operands ("r g b", each 0–1); invalid input falls back to white.
 * @param {string} hex
 * @returns {string}
 */
function hexToPdfRgb(hex) {
  const match = HEX_COLOR_PATTERN.exec(hex) ?? HEX_COLOR_PATTERN.exec(DEFAULT_PAGE_BACKGROUND_HEX);
  return [0, 2, 4]
    .map((start) => formatNumber(parseInt(match[1].slice(start, start + 2), 16) / MAX_CHANNEL_VALUE))
    .join(' ');
}

/**
 * @param {number} value
 * @param {string} label For the error message.
 */
function assertPositiveFinite(value, label) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive number (received ${value}).`);
  }
}

/**
 * Concatenates byte chunks into one Uint8Array.
 * @param {Uint8Array[]} chunks
 * @returns {Uint8Array}
 */
function concatBytes(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

/**
 * Fits content of the given size on an A4 page (portrait or landscape, whichever
 * matches the content shape), centred, keeping its aspect ratio.
 * @param {number} contentWidth
 * @param {number} contentHeight
 * @returns {PageLayout}
 */
export function computePageLayout(contentWidth, contentHeight) {
  assertPositiveFinite(contentWidth, 'contentWidth');
  assertPositiveFinite(contentHeight, 'contentHeight');

  const isLandscape = contentWidth >= contentHeight;
  const pageWidth = isLandscape ? A4_LONG_SIDE_PT : A4_SHORT_SIDE_PT;
  const pageHeight = isLandscape ? A4_SHORT_SIDE_PT : A4_LONG_SIDE_PT;
  const fitScale = Math.min(
    (pageWidth - PAGE_MARGIN_PT * 2) / contentWidth,
    (pageHeight - PAGE_MARGIN_PT * 2) / contentHeight,
  );
  const imageWidth = contentWidth * fitScale;
  const imageHeight = contentHeight * fitScale;
  return {
    pageWidth,
    pageHeight,
    imageWidth,
    imageHeight,
    imageX: (pageWidth - imageWidth) / 2,
    imageY: (pageHeight - imageHeight) / 2,
  };
}

/**
 * Builds a complete one-page PDF whose only content is the given JPEG.
 * @param {Object} options
 * @param {Uint8Array} options.jpegBytes
 * @param {number} options.imageWidth   Pixel width of the JPEG.
 * @param {number} options.imageHeight  Pixel height of the JPEG.
 * @param {PageLayout} options.layout   Page size and where the image is drawn (points).
 * @param {string} [options.pageBackground] "#rrggbb" colour painted behind the image over the whole page.
 * @returns {Uint8Array}
 */
export function buildPdfDocument({ jpegBytes, imageWidth, imageHeight, layout, pageBackground = DEFAULT_PAGE_BACKGROUND_HEX }) {
  if (!(jpegBytes instanceof Uint8Array) || jpegBytes.length === 0) {
    throw new TypeError('jpegBytes must be a non-empty Uint8Array.');
  }
  assertPositiveFinite(imageWidth, 'imageWidth');
  assertPositiveFinite(imageHeight, 'imageHeight');

  const ascii = (text) => textEncoder.encode(text);
  const drawCommands = ascii(
    `q ${hexToPdfRgb(pageBackground)} rg 0 0 ${formatNumber(layout.pageWidth)} ${formatNumber(layout.pageHeight)} re f Q `
    + `q ${formatNumber(layout.imageWidth)} 0 0 ${formatNumber(layout.imageHeight)} `
    + `${formatNumber(layout.imageX)} ${formatNumber(layout.imageY)} cm /Im0 Do Q`,
  );

  /** Object bodies in id order (object ids start at 1). */
  const objectBodies = [
    [ascii('<< /Type /Catalog /Pages 2 0 R >>')],
    [ascii('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
    [ascii(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${formatNumber(layout.pageWidth)} ${formatNumber(layout.pageHeight)}] `
      + '/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>',
    )],
    [ascii(`<< /Length ${drawCommands.length} >>\nstream\n`), drawCommands, ascii('\nendstream')],
    [
      ascii(
        `<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} `
        + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`,
      ),
      jpegBytes,
      ascii('\nendstream'),
    ],
  ];

  return assemblePdfFile(objectBodies);
}

/**
 * Wraps object bodies into a complete PDF file (header, numbered objects, xref table, trailer).
 * Object 1 must be the catalog.
 * @param {Uint8Array[][]} objectBodies Body chunks of each object, in id order (ids start at 1).
 * @returns {Uint8Array}
 */
function assemblePdfFile(objectBodies) {
  const ascii = (text) => textEncoder.encode(text);
  // "%" followed by high-bit bytes tells tools the file is binary.
  const header = concatBytes([ascii('%PDF-1.4\n%'), new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3]), ascii('\n')]);
  const chunks = [header];
  const offsets = [];
  let position = header.length;

  objectBodies.forEach((body, index) => {
    const objectBytes = concatBytes([ascii(`${index + 1} 0 obj\n`), ...body, ascii('\nendobj\n')]);
    offsets.push(position);
    chunks.push(objectBytes);
    position += objectBytes.length;
  });

  const xrefLines = offsets.map((offset) => `${String(offset).padStart(XREF_OFFSET_DIGITS, '0')} 00000 n \n`);
  const objectCount = objectBodies.length + 1;
  chunks.push(ascii(
    `xref\n0 ${objectCount}\n0000000000 65535 f \n${xrefLines.join('')}`
    + `trailer\n<< /Size ${objectCount} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF\n`,
  ));
  return concatBytes(chunks);
}

/* ---------------- Export quality presets ---------------- */

const POINTS_PER_INCH = 72;
/** Largest side (pixels) of one text layer, so a huge box never exhausts the browser's memory. */
const MAX_TEXT_RASTER_SIDE = 4096;

/**
 * Quality choices offered when exporting.
 * - textDpi / minTextScale: sharpness of the text layers inside the PDF (shapes are always vector).
 * - pngPixelRatio: pixels per map unit in the PNG export.
 */
export const EXPORT_QUALITY = Object.freeze({
  medium: Object.freeze({ textDpi: 150, minTextScale: 1.5, pngPixelRatio: 2 }),
  high: Object.freeze({ textDpi: 300, minTextScale: 3, pngPixelRatio: 4 }),
});
export const DEFAULT_EXPORT_QUALITY = 'medium';

/**
 * @param {unknown} value Possibly stored / user supplied quality key.
 * @returns {'medium' | 'high'} A valid key (the default for anything unknown).
 */
export function normalizeExportQuality(value) {
  return typeof value === 'string' && Object.hasOwn(EXPORT_QUALITY, value) ? value : DEFAULT_EXPORT_QUALITY;
}

/**
 * Pixels per map unit for the text layer of one box in the PDF.
 * @param {Object} options
 * @param {number} options.pageScale Points per map unit once the map is fitted on the page.
 * @param {string} options.quality   Key of EXPORT_QUALITY.
 * @param {number} options.width     Layer width in map units.
 * @param {number} options.height    Layer height in map units.
 * @returns {number}
 */
export function computeTextRasterScale({ pageScale, quality, width, height }) {
  assertPositiveFinite(pageScale, 'pageScale');
  assertPositiveFinite(width, 'width');
  assertPositiveFinite(height, 'height');
  const preset = EXPORT_QUALITY[normalizeExportQuality(quality)];
  const wantedScale = Math.max(preset.minTextScale, (preset.textDpi / POINTS_PER_INCH) * pageScale);
  return Math.min(wantedScale, MAX_TEXT_RASTER_SIDE / Math.max(width, height));
}

/* ---------------- Vector PDF building blocks ---------------- */

const BEZIER_CIRCLE_KAPPA = 0.5523;
const DEGREES_TO_RADIANS_FACTOR = Math.PI / 180;
const SVG_NUMBER_PATTERN = /[MLCZ]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
const SVG_COMMAND_ARITY = Object.freeze({ M: 2, L: 2, C: 6, Z: 0 });
const JPEG_DATA_URL_PREFIX = 'data:image/jpeg;base64,';
const LINE_JOIN_CODES = Object.freeze({ miter: 0, round: 1, bevel: 2 });
const LINE_CAP_CODES = Object.freeze({ butt: 0, round: 1 });
const MAX_BLEND_ALPHA = 1;

/**
 * @typedef {['M' | 'L', number, number] | ['C', number, number, number, number, number, number] | ['Z']} PathSegment
 */

/**
 * Mixes two "#rrggbb" colours (what a translucent foreground looks like over an opaque background).
 * @param {string} foreground
 * @param {string} background
 * @param {number} alpha 0 (only background) to 1 (only foreground).
 * @returns {string} "#rrggbb"
 */
export function blendHexColors(foreground, background, alpha) {
  const foregroundMatch = HEX_COLOR_PATTERN.exec(foreground);
  const backgroundMatch = HEX_COLOR_PATTERN.exec(background);
  if (!foregroundMatch || !backgroundMatch) throw new TypeError('blendHexColors expects "#rrggbb" colours.');
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > MAX_BLEND_ALPHA) throw new RangeError('alpha must be between 0 and 1.');
  const channels = [0, 2, 4].map((start) => {
    const front = parseInt(foregroundMatch[1].slice(start, start + 2), 16);
    const back = parseInt(backgroundMatch[1].slice(start, start + 2), 16);
    return Math.round(front * alpha + back * (1 - alpha)).toString(16).padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

/**
 * Rounded rectangle outline as Bézier segments (radius is limited to half the shorter side).
 * @param {number} left
 * @param {number} top
 * @param {number} width
 * @param {number} height
 * @param {number} radius
 * @returns {PathSegment[]}
 */
export function buildRoundedRectSegments(left, top, width, height, radius) {
  const corner = Math.max(0, Math.min(radius, width / 2, height / 2));
  const handle = corner * BEZIER_CIRCLE_KAPPA;
  const right = left + width;
  const bottom = top + height;
  return [
    ['M', left + corner, top],
    ['L', right - corner, top],
    ['C', right - corner + handle, top, right, top + corner - handle, right, top + corner],
    ['L', right, bottom - corner],
    ['C', right, bottom - corner + handle, right - corner + handle, bottom, right - corner, bottom],
    ['L', left + corner, bottom],
    ['C', left + corner - handle, bottom, left, bottom - corner + handle, left, bottom - corner],
    ['L', left, top + corner],
    ['C', left, top + corner - handle, left + corner - handle, top, left + corner, top],
    ['Z'],
  ];
}

/**
 * @param {Array<[number, number]>} points At least three corners.
 * @returns {PathSegment[]} Closed polygon.
 */
export function buildPolygonSegments(points) {
  if (!Array.isArray(points) || points.length < 3) throw new RangeError('A polygon needs at least three points.');
  return [
    ['M', ...points[0]],
    ...points.slice(1).map(([x, y]) => ['L', x, y]),
    ['Z'],
  ];
}

/**
 * Outline of a node box in the map's box shape (same shapes as the on-screen CSS).
 * @param {import('./mindmap-core.js').NodeShape} shape
 * @param {number} left
 * @param {number} top
 * @param {number} width
 * @param {number} height
 * @returns {PathSegment[]}
 */
export function buildNodeShapeSegments(shape, left, top, width, height) {
  if (shape === 'sharp') return buildPolygonSegments([[left, top], [left + width, top], [left + width, top + height], [left, top + height]]);
  if (shape === 'parallelogram') {
    const slant = (height / 2) * Math.tan(NODE_BOX.PARALLELOGRAM_SKEW_DEGREES * DEGREES_TO_RADIANS_FACTOR);
    return buildPolygonSegments([
      [left + slant, top], [left + width + slant, top], [left + width - slant, top + height], [left - slant, top + height],
    ]);
  }
  return buildRoundedRectSegments(left, top, width, height, NODE_BOX.CORNER_RADIUS);
}

/**
 * Reads SVG path data made of absolute M / L / C / Z commands (what getConnectorPathData produces).
 * @param {string} pathData
 * @returns {PathSegment[]}
 * @throws {SyntaxError} For any other command or a wrong number of coordinates.
 */
export function parseSvgPathSegments(pathData) {
  const tokens = String(pathData).match(SVG_NUMBER_PATTERN) ?? [];
  const segments = [];
  let index = 0;
  while (index < tokens.length) {
    const command = tokens[index].toUpperCase();
    const arity = SVG_COMMAND_ARITY[command];
    if (arity === undefined) throw new SyntaxError(`Unsupported SVG path token "${tokens[index]}".`);
    const numbers = tokens.slice(index + 1, index + 1 + arity).map(Number);
    if (numbers.length !== arity || numbers.some((value) => !Number.isFinite(value))) {
      throw new SyntaxError(`SVG command ${command} needs ${arity} numbers.`);
    }
    segments.push([command, ...numbers]);
    index += 1 + arity;
  }
  return segments;
}

/**
 * Decodes an embedded "data:image/jpeg;base64,…" picture into its JPEG bytes.
 * @param {string} dataUrl
 * @returns {Uint8Array}
 * @throws {TypeError} When the value is not a JPEG data URL.
 */
export function dataUrlToJpegBytes(dataUrl) {
  if (typeof dataUrl !== 'string' || !IMAGE_DATA_URL_PATTERN.test(dataUrl)) {
    throw new TypeError('The picture is not a base64 JPEG data URL.');
  }
  const binary = atob(dataUrl.slice(JPEG_DATA_URL_PREFIX.length));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/**
 * @param {Uint8ClampedArray | Uint8Array} rgbaPixels Canvas pixels (4 bytes each).
 * @returns {Uint8Array} Just the opacity of every pixel.
 */
export function extractAlphaChannel(rgbaPixels) {
  const alpha = new Uint8Array(Math.floor(rgbaPixels.length / 4));
  for (let index = 0; index < alpha.length; index += 1) alpha[index] = rgbaPixels[index * 4 + 3];
  return alpha;
}

/**
 * Compresses bytes with zlib when the runtime supports it (browsers and Node 18+).
 * @param {Uint8Array} bytes
 * @returns {Promise<{bytes: Uint8Array, filter: 'FlateDecode' | null}>} Unchanged bytes when unsupported.
 */
export async function deflateBytes(bytes) {
  if (typeof CompressionStream === 'undefined') return { bytes, filter: null };
  const compressed = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return { bytes: new Uint8Array(await new Response(compressed).arrayBuffer()), filter: 'FlateDecode' };
}

/**
 * @typedef {{kind: 'jpeg', width: number, height: number, bytes: Uint8Array}
 *   | {kind: 'mask', width: number, height: number, colorHex: string, maskBytes: Uint8Array, maskFilter: 'FlateDecode' | null}
 * } PdfImage  A picture, or a one-colour layer whose shape is given by a soft mask (used for text).
 */

/**
 * Records drawing commands for a one-page PDF. Positions are in map units; the painter maps them onto
 * the page the same way computePageLayout fits the map, and flips the y axis for PDF.
 * @param {Object} options
 * @param {PageLayout} options.layout
 * @param {number} options.contentWidth Map width in map units (including padding) that fills layout.imageWidth.
 * @returns {Object} painter
 * @example
 * const painter = createPdfPainter({ layout, contentWidth });
 * painter.addPath(buildRoundedRectSegments(0, 0, 100, 40, 8));
 * painter.paint({ fill: '#ffffff', stroke: '#226864', lineWidth: 2 });
 */
export function createPdfPainter({ layout, contentWidth }) {
  assertPositiveFinite(contentWidth, 'contentWidth');
  const scale = layout.imageWidth / contentWidth;
  const originY = layout.imageY + layout.imageHeight;
  const operations = [];
  const images = [];
  const imageNames = new Map();
  let offset = { x: 0, y: 0 };
  let pendingPath = [];

  const toPageX = (x) => formatNumber(layout.imageX + (x + offset.x) * scale);
  const toPageY = (y) => formatNumber(originY - (y + offset.y) * scale);
  const segmentToOperators = ([command, ...numbers]) => {
    if (command === 'Z') return 'h';
    const coordinates = numbers.map((value, index) => (index % 2 === 0 ? toPageX(value) : toPageY(value)));
    return `${coordinates.join(' ')} ${command === 'M' ? 'm' : command === 'L' ? 'l' : 'c'}`;
  };
  const takePath = () => {
    const operators = pendingPath.map(segmentToOperators);
    pendingPath = [];
    return operators;
  };

  return {
    /** Shifts every later map position (used to skip the padding around the map). */
    setOffset(x, y) { offset = { x, y }; },
    save() { operations.push('q'); },
    restore() { operations.push('Q'); },
    /** Paints the whole page, including the margins, with one colour. */
    fillPage(colorHex) {
      operations.push(`q ${hexToPdfRgb(colorHex)} rg 0 0 ${formatNumber(layout.pageWidth)} ${formatNumber(layout.pageHeight)} re f Q`);
    },
    /** @param {PathSegment[]} segments Appended to the path used by the next paint() or clip(). */
    addPath(segments) { pendingPath.push(...segments); },
    /** Fills and / or strokes the current path, then forgets it. */
    paint({ fill = null, stroke = null, lineWidth = 1, lineJoin = 'miter', lineCap = 'butt' }) {
      if (!fill && !stroke) { pendingPath = []; return; }
      const state = [
        fill ? `${hexToPdfRgb(fill)} rg` : '',
        stroke ? `${hexToPdfRgb(stroke)} RG ${formatNumber(lineWidth * scale)} w ${LINE_JOIN_CODES[lineJoin]} j ${LINE_CAP_CODES[lineCap]} J` : '',
      ].filter(Boolean);
      const paintOperator = fill && stroke ? 'B' : fill ? 'f' : 'S';
      operations.push(`q ${state.join(' ')} ${takePath().join(' ')} ${paintOperator} Q`);
    },
    /** Limits later drawing to the current path (wrap in save() / restore()). */
    clip() { operations.push(`${takePath().join(' ')} W n`); },
    /**
     * Registers a picture once per key.
     * @param {string} key
     * @param {PdfImage} image
     * @returns {string} Name to pass to drawImage.
     */
    registerImage(key, image) {
      if (!imageNames.has(key)) {
        imageNames.set(key, `Im${images.length}`);
        images.push(image);
      }
      return imageNames.get(key);
    },
    /** Stretches a registered picture over the given rectangle (map units). */
    drawImage(name, left, top, width, height) {
      operations.push(`q ${formatNumber(width * scale)} 0 0 ${formatNumber(height * scale)} ${toPageX(left)} ${toPageY(top + height)} cm /${name} Do Q`);
    },
    /** @returns {Uint8Array} Content stream text. */
    getContentBytes() { return textEncoder.encode(operations.join('\n')); },
    /** @returns {PdfImage[]} In the order of their names (Im0, Im1, …). */
    getImages() { return images; },
  };
}

/**
 * Object chunks of one image (and, for a text layer, its soft mask) for the PDF body.
 * @param {PdfImage} image
 * @param {number} firstId Object id given to the image; a soft mask takes the next id.
 * @returns {Uint8Array[][]} One body per object used.
 */
function buildImageObjects(image, firstId) {
  const ascii = (text) => textEncoder.encode(text);
  if (image.kind === 'jpeg') {
    return [[
      ascii(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} `
        + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.bytes.length} >>\nstream\n`),
      image.bytes,
      ascii('\nendstream'),
    ]];
  }
  const color = Uint8Array.from(hexToPdfRgb(image.colorHex).split(' '), (value) => Math.round(Number(value) * MAX_CHANNEL_VALUE));
  const filterEntry = image.maskFilter ? `/Filter /${image.maskFilter} ` : '';
  return [
    // One solid pixel stretched over the box; the soft mask below gives it the shape of the text.
    [
      ascii(`<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 `
        + `/SMask ${firstId + 1} 0 R /Length 3 >>\nstream\n`),
      color,
      ascii('\nendstream'),
    ],
    [
      ascii(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceGray `
        + `/BitsPerComponent 8 /Interpolate true ${filterEntry}/Length ${image.maskBytes.length} >>\nstream\n`),
      image.maskBytes,
      ascii('\nendstream'),
    ],
  ];
}

/**
 * Builds a one-page vector PDF from a painter's content (shapes, lines, pictures and text layers).
 * @param {Object} options
 * @param {PageLayout} options.layout
 * @param {Uint8Array} options.content Content stream bytes (compressed when `contentFilter` is set).
 * @param {'FlateDecode' | null} [options.contentFilter]
 * @param {PdfImage[]} [options.images] In painter order; image i is resource /Im{i}.
 * @returns {Uint8Array}
 */
export function buildVectorPdfDocument({ layout, content, contentFilter = null, images = [] }) {
  if (!(content instanceof Uint8Array) || content.length === 0) throw new TypeError('content must be a non-empty Uint8Array.');
  const ascii = (text) => textEncoder.encode(text);
  const FIRST_IMAGE_ID = 5;
  const imageObjects = [];
  const resourceEntries = [];
  let nextId = FIRST_IMAGE_ID;
  images.forEach((image, index) => {
    resourceEntries.push(`/Im${index} ${nextId} 0 R`);
    const bodies = buildImageObjects(image, nextId);
    imageObjects.push(...bodies);
    nextId += bodies.length;
  });

  const filterEntry = contentFilter ? `/Filter /${contentFilter} ` : '';
  return assemblePdfFile([
    [ascii('<< /Type /Catalog /Pages 2 0 R >>')],
    [ascii('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
    [ascii(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${formatNumber(layout.pageWidth)} ${formatNumber(layout.pageHeight)}] `
      + `/Resources << /XObject << ${resourceEntries.join(' ')} >> >> /Contents 4 0 R >>`,
    )],
    [ascii(`<< ${filterEntry}/Length ${content.length} >>\nstream\n`), content, ascii('\nendstream')],
    ...imageObjects,
  ]);
}

/**
 * Word-wraps `text` so no line is wider than `maxWidth`. Explicit line breaks are kept
 * and words wider than the box are split by characters (like CSS overflow-wrap:anywhere).
 * @param {string} text
 * @param {number} maxWidth
 * @param {(candidate: string) => number} measureWidth
 * @returns {string[]}
 */
export function wrapTextLines(text, maxWidth, measureWidth) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    let currentLine = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (measureWidth(candidate) <= maxWidth) {
        currentLine = candidate;
        continue;
      }
      if (currentLine) lines.push(currentLine);
      currentLine = '';
      for (const character of word) {
        if (currentLine && measureWidth(currentLine + character) > maxWidth) {
          lines.push(currentLine);
          currentLine = '';
        }
        currentLine += character;
      }
    }
    lines.push(currentLine);
  }
  return lines;
}

/**
 * Text direction decided by the first strong letter (same rule as dir="auto").
 * @param {string} text
 * @returns {'rtl' | 'ltr'}
 */
export function detectTextDirection(text) {
  for (const character of String(text)) {
    if (RTL_LETTER_PATTERN.test(character)) return 'rtl';
    if (LTR_LETTER_PATTERN.test(character)) return 'ltr';
  }
  return 'ltr';
}

/**
 * Safe download name: keeps letters (any language), digits, spaces, dot, underscore, dash.
 * @param {string} title
 * @param {string} extension File extension without the dot, e.g. "png".
 * @returns {string} e.g. "My map.png"
 */
export function buildExportFileName(title, extension) {
  const cleaned = String(title)
    .replace(/[^\p{L}\p{N} ._-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_FILE_BASE_NAME_LENGTH)
    .trim();
  return `${cleaned || DEFAULT_FILE_BASE_NAME}.${extension}`;
}

/**
 * @param {string} title
 * @returns {string} e.g. "My map.pdf"
 */
export function buildPdfFileName(title) {
  return buildExportFileName(title, 'pdf');
}

/* ################################################################
   4. STORAGE
   ################################################################ */

/* ============================================================
   MINDMAP STORE
   ------------------------------------------------------------
   Saves each signed-in user's maps in this browser's
   localStorage under a key that includes their uid, so two
   accounts on one device never see each other's maps.
   Everything read back is re-validated with sanitizeMap().
   The storage object is injected (and may be null), which keeps
   this module testable and safe when storage is blocked.
   ============================================================ */

/**
 * @typedef {import('./mindmap-core.js').MindMap} MindMap
 *
 * @typedef {Object} Workspace
 * @property {MindMap[]} maps
 * @property {string} activeMapId
 * @property {boolean} [guideSeeded]  True once the feature guide map was added.
 *
 * @typedef {Object} StorageLike
 * @property {(key: string) => string | null} getItem
 * @property {(key: string, value: string) => void} setItem
 */

const STORAGE_KEY_PREFIX = 'moswada-mindmaps-v1:';
const SCHEMA_VERSION = 1;
const log = createLogger('mindmap-store');

/**
 * @param {string} userId
 * @returns {string}
 */
function storageKeyFor(userId) {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw new TypeError('A signed-in user id is required to read or save mind maps.');
  }
  return `${STORAGE_KEY_PREFIX}${userId}`;
}

/**
 * @returns {Workspace}
 */
export function createEmptyWorkspace() {
  const firstMap = createMap();
  return { maps: [firstMap], activeMapId: firstMap.id };
}

/**
 * Loads the user's maps; falls back to one empty map when nothing valid is stored.
 * @param {StorageLike | null} storage
 * @param {string} userId
 * @returns {Workspace}
 */
export function loadWorkspace(storage, userId) {
  const key = storageKeyFor(userId);
  if (!storage) return createEmptyWorkspace();

  try {
    const rawText = storage.getItem(key);
    if (!rawText) return createEmptyWorkspace();

    const parsed = JSON.parse(rawText);
    const rawMaps = Array.isArray(parsed?.maps) ? parsed.maps : [];
    const seenIds = new Set();
    const maps = rawMaps
      .slice(0, LIMITS.MAX_MAPS)
      .map(sanitizeMap)
      .filter((map) => map !== null && !seenIds.has(map.id) && seenIds.add(map.id));

    if (maps.length === 0) return createEmptyWorkspace();
    const activeMapId = maps.some((map) => map.id === parsed.activeMapId) ? parsed.activeMapId : maps[0].id;
    return { maps, activeMapId, guideSeeded: parsed.guideSeeded === true };
  } catch (error) {
    log.error('Stored mind maps could not be read; starting with an empty workspace.', error);
    return createEmptyWorkspace();
  }
}

/**
 * Writes the workspace; never throws (storage can be full or blocked).
 * @param {StorageLike | null} storage
 * @param {string} userId
 * @param {Workspace} workspace
 * @returns {{ok: boolean, error?: unknown}}
 */
export function saveWorkspace(storage, userId, workspace) {
  if (!storage) return { ok: false, error: new Error('Browser storage is unavailable.') };
  try {
    // Pictures no box uses any more (kept in memory for "undo") are not written to storage.
    const maps = workspace.maps.map((map) => ({ ...map, images: pickReferencedImages(map) }));
    const guideSeeded = workspace.guideSeeded === true;
    const payload = { version: SCHEMA_VERSION, activeMapId: workspace.activeMapId, guideSeeded, maps };
    storage.setItem(storageKeyFor(userId), JSON.stringify(payload));
    return { ok: true };
  } catch (error) {
    log.error('Mind maps could not be saved.', error);
    return { ok: false, error };
  }
}
