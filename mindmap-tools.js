/**
 * Mind map tools — everything the editing tools need, in one module.
 * Sections, in order:
 *   1. Moving and copy / paste of branches (pure logic, testable in Node)
 *   2. Layout of the two view types (tree / table) and of shared boxes (pure)
 *   3. Press-and-hold symbol names (DOM)
 *   4. Page controller: shared boxes, copy / paste, view type (DOM)
 */
import {
  BRANCH_COLOR_COUNT, LAYOUT, LIMITS,
  MIN_SHARED_SOURCES, addChild, addSharedNode, computeLayout, countNodes, detectTextDirection,
  getBranchNodeIds, getNodeLevel, getNodeWidth, getPlainText, getRootIds, getViewType, isSharedNode,
  setMapViewType, setNodeImage, setNodeImageWidth, setNodeText, setSharedSources,
} from './mindmap-core.js';

/** @typedef {import('./mindmap-core.js').MindMap} MindMap */
/** @typedef {import('./mindmap-core.js').NodeBox} NodeBox */

/* ################################################################
   1. MOVING AND COPY / PASTE
   ################################################################ */

/** @typedef {'before' | 'after' | 'inside'} DropPosition */
/**
 * @typedef {Object} BranchClip  Self-contained copy of a branch (safe to paste into any map).
 * @property {string} text
 * @property {number} colorIndex
 * @property {boolean} transparent
 * @property {boolean} filled
 * @property {{dataUrl: string, ratio: number, width: number} | null} image
 * @property {BranchClip[]} children
 */

/**
 * @param {MindMap} map
 * @param {string} nodeId  Branch being moved.
 * @param {string} targetId
 * @param {DropPosition} position
 * @returns {boolean} true when the move would keep the map a valid tree.
 */
export function canMoveNode(map, nodeId, targetId, position) {
  const node = map.nodes[nodeId];
  const target = map.nodes[targetId];
  if (!node || !target || node.parentId === null || isSharedNode(target)) return false;
  if (position !== 'inside' && target.parentId === null) return false;
  return !getBranchNodeIds(map, nodeId).includes(targetId);
}

/**
 * @param {MindMap} map
 * @param {string} rootId
 * @returns {number} First palette colour no main branch of this root uses.
 */
function pickFreeColor(map, rootId) {
  const used = new Set(map.nodes[rootId].childIds.map((id) => map.nodes[id].colorIndex));
  const free = Array.from({ length: BRANCH_COLOR_COUNT }, (_, index) => index).find((index) => !used.has(index));
  return free ?? map.nodes[rootId].childIds.length % BRANCH_COLOR_COUNT;
}

/**
 * Side of the root a moved branch will grow on.
 * @param {MindMap} map
 * @param {string} parentId New parent.
 * @param {string | undefined} wantedSide Side requested by where the branch was dropped.
 * @returns {string}
 */
function resolveSide(map, parentId, wantedSide) {
  const parent = map.nodes[parentId];
  if (parent.parentId !== null) return parent.side;
  if (map.direction && map.direction !== 'both') return map.direction;
  return wantedSide === 'left' ? 'left' : 'right';
}

/**
 * Gives the moved branch the colour and side of its new place.
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {{oldParentId: string, side: string}} change
 */
function restyleMovedBranch(map, nodeId, { oldParentId, side }) {
  const node = map.nodes[nodeId];
  const parent = map.nodes[node.parentId];
  const ids = getBranchNodeIds(map, nodeId);
  ids.forEach((id) => { map.nodes[id].side = side; });
  if (oldParentId === node.parentId) return;
  const wasMainBranch = map.nodes[oldParentId].parentId === null;
  if (parent.parentId === null && wasMainBranch) return;
  const colorIndex = parent.parentId === null ? pickFreeColor(map, parent.id) : parent.colorIndex;
  ids.forEach((id) => { map.nodes[id].colorIndex = colorIndex; });
}

/**
 * Moves a branch anywhere: under another box, or before / after any branch.
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {{targetId: string, position: DropPosition, side?: string}} drop `side` applies to drops on a root.
 * @returns {boolean} false when the move is impossible or changes nothing.
 * @example moveNode(map, childId, { targetId: map.rootId, position: 'inside', side: 'left' })
 */
export function moveNode(map, nodeId, { targetId, position, side }) {
  if (!canMoveNode(map, nodeId, targetId, position)) return false;
  const node = map.nodes[nodeId];
  const oldParentId = node.parentId;
  const newParentId = position === 'inside' ? targetId : map.nodes[targetId].parentId;
  const newSide = position === 'inside'
    ? resolveSide(map, newParentId, side ?? node.side) : map.nodes[targetId].side;

  const before = JSON.stringify([oldParentId, map.nodes[oldParentId].childIds, node.side]);
  const oldParent = map.nodes[oldParentId];
  oldParent.childIds = oldParent.childIds.filter((id) => id !== nodeId);
  const siblings = map.nodes[newParentId].childIds;
  const index = position === 'inside' ? siblings.length : siblings.indexOf(targetId) + (position === 'after' ? 1 : 0);
  siblings.splice(index, 0, nodeId);
  node.parentId = newParentId;
  restyleMovedBranch(map, nodeId, { oldParentId, side: newSide });
  return before !== JSON.stringify([node.parentId, map.nodes[node.parentId].childIds, node.side]);
}

/**
 * Copies a branch with its text, colours and pictures. A root is copied with its whole tree.
 * @param {MindMap} map
 * @param {string} nodeId
 * @returns {BranchClip | null} null for unknown and shared boxes.
 */
export function copyBranch(map, nodeId) {
  const node = map.nodes[nodeId];
  if (!node || isSharedNode(node)) return null;
  const dataUrl = node.image ? map.images?.[node.image.id] : null;
  return {
    text: node.text,
    colorIndex: node.colorIndex,
    transparent: node.transparent === true,
    filled: node.filled === true && !getRootIds(map).includes(nodeId),
    image: dataUrl ? { dataUrl, ratio: node.image.ratio, width: node.image.width } : null,
    children: node.childIds.map((id) => copyBranch(map, id)),
  };
}

/** @param {BranchClip} clip @returns {number} Boxes the clip would add. */
export function countClipNodes(clip) {
  return clip.children.reduce((total, child) => total + countClipNodes(child), 1);
}

/**
 * @param {MindMap} map
 * @param {string} parentId
 * @param {BranchClip} clip
 * @returns {{id: string, skippedImages: number}}
 */
function insertClip(map, parentId, clip) {
  const id = addChild(map, parentId);
  if (!id) throw new Error('The branch could not be pasted under this box.');
  Object.assign(map.nodes[id], { colorIndex: clip.colorIndex, transparent: clip.transparent, filled: clip.filled });
  setNodeText(map, id, clip.text);
  let skippedImages = 0;
  if (clip.image) {
    if (setNodeImage(map, id, clip.image)) setNodeImageWidth(map, id, clip.image.width);
    else skippedImages += 1;
  }
  for (const child of clip.children) skippedImages += insertClip(map, id, child).skippedImages;
  return { id, skippedImages };
}

/**
 * Pastes a copied branch as a new child of `parentId`.
 * @param {MindMap} map
 * @param {string} parentId
 * @param {BranchClip | null} clip
 * @returns {{id: string, skippedImages: number} | null} null when nothing fits or the target cannot have branches.
 */
export function pasteBranch(map, parentId, clip) {
  const parent = map.nodes[parentId];
  if (!clip || !parent || isSharedNode(parent)) return null;
  if (countNodes(map) + countClipNodes(clip) > LIMITS.MAX_NODES_PER_MAP) return null;
  return insertClip(map, parentId, clip);
}

/* ################################################################
   2. VIEW LAYOUTS
   ################################################################ */

/** @typedef {import('./mindmap-core.js').NodeBox} NodeBox */
/** @typedef {{pathData: string, colorIndex: number}} SharedLink */
/** @typedef {{boxes: Record<string, NodeBox>, sharedLinks: SharedLink[], footerIds: string[]}} ViewLayout */

const TABLE_MIN_COLUMN_WIDTH = 96;
const TABLE_TOUCH_TOLERANCE = 0.5;
const BRACKET_GAP = 24;
const BRACKET_TICK = 12;
const BRACKET_STEM = 40;
const SHARED_DROP_GAP = 56;

/** @param {Record<string, number>} heights @param {string} id @returns {number} */
function heightOf(heights, id) {
  return Math.max(LAYOUT.MIN_NODE_HEIGHT, heights[id] ?? LAYOUT.MIN_NODE_HEIGHT);
}

const topOf = (box) => box.y - box.height / 2;
const bottomOf = (box) => box.y + box.height / 2;
const leftOf = (box) => box.x - box.width / 2;
const rightOf = (box) => box.x + box.width / 2;

/** @param {MindMap} map @param {string} nodeId @returns {string} Root of the tree holding the box. */
function findRootId(map, nodeId) {
  let current = map.nodes[nodeId];
  while (current.parentId !== null) current = map.nodes[current.parentId];
  return current.id;
}

/**
 * Column widths of one table (index 0 = first column = main branches).
 * @param {MindMap} map
 * @param {string} rootId
 * @returns {number[]}
 */
function tableColumnWidths(map, rootId) {
  const widths = [];
  for (const id of descendantsOf(map, rootId)) {
    const level = getNodeLevel(map, id);
    if (level === 0) continue;
    const width = Math.max(TABLE_MIN_COLUMN_WIDTH, getNodeWidth(map, id, level));
    widths[level - 1] = Math.max(widths[level - 1] ?? TABLE_MIN_COLUMN_WIDTH, width);
  }
  const total = widths.reduce((sum, width) => sum + width, 0);
  const headerWidth = getNodeWidth(map, rootId, 0);
  if (widths.length > 0 && headerWidth > total) widths[widths.length - 1] += headerWidth - total;
  return widths;
}

/** @param {MindMap} map @param {string} nodeId @returns {string[]} Every box below `nodeId`. */
function descendantsOf(map, nodeId) {
  return map.nodes[nodeId].childIds.flatMap((id) => [id, ...descendantsOf(map, id)]);
}

/**
 * Lays one tree out as a table: the root is the header, each level is a column, parents span their rows.
 * @returns {{boxes: Record<string, NodeBox>, width: number, height: number}} Coordinates start at (0, 0),
 * measured from the reading start edge.
 */
function layoutTableTree(map, rootId, heights) {
  const widths = tableColumnWidths(map, rootId);
  const width = widths.reduce((sum, value) => sum + value, 0) || getNodeWidth(map, rootId, 0);
  const boxes = {};
  const rowHeight = (id) => Math.max(heightOf(heights, id),
    map.nodes[id].childIds.reduce((sum, childId) => sum + rowHeight(childId), 0));

  const place = (id, column, top, height) => {
    const { childIds } = map.nodes[id];
    const startX = widths.slice(0, column).reduce((sum, value) => sum + value, 0);
    const cellWidth = childIds.length ? widths[column] : width - startX;
    boxes[id] = { x: startX + cellWidth / 2, y: top + height / 2, width: cellWidth, height };
    const spare = height - childIds.reduce((sum, childId) => sum + rowHeight(childId), 0);
    let childTop = top;
    childIds.forEach((childId, index) => {
      const childHeight = rowHeight(childId) + (index === childIds.length - 1 ? spare : 0);
      place(childId, column + 1, childTop, childHeight);
      childTop += childHeight;
    });
  };

  const headerHeight = heightOf(heights, rootId);
  boxes[rootId] = { x: width / 2, y: headerHeight / 2, width, height: headerHeight };
  let top = headerHeight;
  for (const id of map.nodes[rootId].childIds) {
    place(id, 0, top, rowHeight(id));
    top += rowHeight(id);
  }
  return { boxes, width, height: top };
}

/** @param {NodeBox[]} rows @returns {boolean} true when the rows form one unbroken block. */
function isContiguous(rows) {
  const sorted = [...rows].sort((a, b) => topOf(a) - topOf(b));
  let reached = bottomOf(sorted[0]);
  return sorted.every((row) => {
    const touches = topOf(row) <= reached + TABLE_TOUCH_TOLERANCE;
    reached = Math.max(reached, bottomOf(row));
    return touches;
  });
}

/**
 * Adds shared boxes to a table: a merged cell beside neighbouring rows, otherwise a footer row.
 * @returns {string[]} Ids placed as footer rows (they need a caption naming their branches).
 */
function addSharedCells(map, table, sharedNodes, heights) {
  const footerIds = [];
  let sideEdge = table.width;
  for (const node of sharedNodes) {
    const rows = node.sourceIds.map((id) => table.boxes[id]).filter(Boolean);
    if (rows.length === node.sourceIds.length && isContiguous(rows)) {
      const width = getNodeWidth(map, node.id, 1);
      const top = Math.min(...rows.map(topOf));
      const height = Math.max(Math.max(...rows.map(bottomOf)) - top, heightOf(heights, node.id));
      table.boxes[node.id] = { x: sideEdge + width / 2, y: top + height / 2, width, height };
      sideEdge += width;
    } else {
      const height = heightOf(heights, node.id);
      table.boxes[node.id] = { x: table.width / 2, y: table.height + height / 2, width: table.width, height };
      table.height += height;
      footerIds.push(node.id);
    }
  }
  return footerIds;
}

/** @param {MindMap} map @returns {boolean} Columns run right-to-left when the map's text is Arabic. */
function isRightToLeft(map) {
  const text = Object.values(map.nodes).map((node) => getPlainText(node.text)).join(' ');
  return detectTextDirection(text) === 'rtl';
}

/** @returns {ViewLayout} */
function computeTableLayout(map, heights) {
  const result = { boxes: {}, sharedLinks: [], footerIds: [] };
  const mirror = isRightToLeft(map) ? -1 : 1;
  const shared = Object.values(map.nodes).filter(isSharedNode);
  for (const rootId of getRootIds(map)) {
    const table = layoutTableTree(map, rootId, heights);
    const own = shared.filter((node) => findRootId(map, node.sourceIds[0]) === rootId);
    result.footerIds.push(...addSharedCells(map, table, own, heights));
    const origin = rootId === map.rootId ? { x: 0, y: 0 } : map.nodes[rootId];
    for (const [id, box] of Object.entries(table.boxes)) {
      result.boxes[id] = {
        ...box, x: origin.x + mirror * (box.x - table.width / 2), y: origin.y + box.y - table.height / 2,
      };
    }
  }
  return result;
}

/** @param {NodeBox} box @param {Record<string, NodeBox>} boxes Pushes the box down until it covers nothing. */
function avoidOverlap(box, boxes) {
  const overlaps = (other) => leftOf(box) < rightOf(other) && rightOf(box) > leftOf(other)
    && topOf(box) < bottomOf(other) && bottomOf(box) > topOf(other);
  let blocker = Object.values(boxes).find(overlaps);
  while (blocker) {
    box.y = bottomOf(blocker) + LAYOUT.VERTICAL_GAP + box.height / 2;
    blocker = Object.values(boxes).find(overlaps);
  }
}

/** @returns {string | null} The side all sources share, or null when they are on different sides / maps. */
function commonSide(map, sourceIds) {
  const keys = new Set(sourceIds.map((id) => `${findRootId(map, id)}:${map.nodes[id].side}`));
  return keys.size === 1 ? map.nodes[sourceIds[0]].side : null;
}

/** Bracket around the sources (right / left maps). @returns {{box: NodeBox, pathData: string}} */
function sideBracket(sources, boxes, side, size) {
  const sign = side === 'left' ? -1 : 1;
  const top = Math.min(...sources.map(topOf));
  const bottom = Math.max(...sources.map(bottomOf));
  const outer = (box) => sign * box.x + box.width / 2;
  const inBand = Object.values(boxes).filter((box) => topOf(box) < bottom && bottomOf(box) > top);
  const bracket = sign * (Math.max(...inBand.map(outer), ...sources.map(outer)) + BRACKET_GAP);
  const tick = bracket - sign * BRACKET_TICK;
  const box = { x: bracket + sign * (BRACKET_STEM + size.width / 2), y: (top + bottom) / 2, ...size };
  const pathData = `M ${tick} ${top} L ${bracket} ${top} L ${bracket} ${bottom} L ${tick} ${bottom} `
    + `M ${bracket} ${box.y} L ${bracket + sign * BRACKET_STEM} ${box.y}`;
  return { box, pathData };
}

/** Bracket under the sources (downward maps). @returns {{box: NodeBox, pathData: string}} */
function downBracket(sources, boxes, size) {
  const left = Math.min(...sources.map(leftOf));
  const right = Math.max(...sources.map(rightOf));
  const inBand = Object.values(boxes).filter((box) => leftOf(box) < right && rightOf(box) > left);
  const bracket = Math.max(...inBand.map(bottomOf)) + BRACKET_GAP;
  const tick = bracket - BRACKET_TICK;
  const box = { x: (left + right) / 2, y: bracket + BRACKET_STEM + size.height / 2, ...size };
  const pathData = `M ${left} ${tick} L ${left} ${bracket} L ${right} ${bracket} L ${right} ${tick} `
    + `M ${box.x} ${bracket} L ${box.x} ${topOf(box)}`;
  return { box, pathData };
}

/** Separate curves, used when the sources sit on different sides. @returns {{box: NodeBox, pathData: string}} */
function spreadLinks(sources, boxes, size) {
  const x = sources.reduce((sum, box) => sum + box.x, 0) / sources.length;
  const y = Math.max(...Object.values(boxes).map(bottomOf)) + SHARED_DROP_GAP + size.height / 2;
  const box = { x, y, ...size };
  const pathData = sources.map((source) => {
    const middle = (bottomOf(source) + topOf(box)) / 2;
    return `M ${source.x} ${bottomOf(source)} C ${source.x} ${middle}, ${box.x} ${middle}, ${box.x} ${topOf(box)}`;
  }).join(' ');
  return { box, pathData };
}

/** @returns {ViewLayout} */
function computeTreeViewLayout(map, heights) {
  const boxes = computeLayout(map, heights);
  const sharedLinks = [];
  for (const node of Object.values(map.nodes).filter(isSharedNode)) {
    const sources = node.sourceIds.map((id) => boxes[id]);
    const size = { width: getNodeWidth(map, node.id, 1), height: heightOf(heights, node.id) };
    const side = commonSide(map, node.sourceIds);
    let placed;
    if (side === null) placed = spreadLinks(sources, boxes, size);
    else if (side === 'down') placed = downBracket(sources, boxes, size);
    else placed = sideBracket(sources, boxes, side, size);
    avoidOverlap(placed.box, boxes);
    boxes[node.id] = placed.box;
    sharedLinks.push({ pathData: placed.pathData, colorIndex: node.colorIndex });
  }
  return { boxes, sharedLinks, footerIds: [] };
}

/**
 * Lays out the whole map in its current view type.
 * @param {MindMap} map
 * @param {Record<string, number>} measuredHeights Rendered height per box id.
 * @returns {ViewLayout}
 * @example const { boxes } = computeViewLayout(map, {});
 */
export function computeViewLayout(map, measuredHeights) {
  return getViewType(map) === 'table'
    ? computeTableLayout(map, measuredHeights)
    : computeTreeViewLayout(map, measuredHeights);
}

/* ################################################################
   3. SYMBOL NAME TIP
   ################################################################ */

const HOLD_DELAY_MS = 500;
const TIP_DURATION_MS = 1600;
const MOVE_SLOP_PX = 8;
const TIP_GAP_PX = 8;
const EDGE_MARGIN_PX = 8;

/**
 * @param {HTMLElement} panel Scrollable panel holding the `.mm-symbol` buttons (name in data-name-en).
 * Attach before the panel's click handlers so the click that ends a long press can be swallowed.
 * @example attachSymbolNameTip(document.getElementById('mmMathPopover'));
 */
export function attachSymbolNameTip(panel) {
  const tip = document.createElement('div');
  tip.className = 'mm-symbol-tip hidden';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('dir', 'ltr');
  document.body.append(tip);

  let holdTimer = 0;
  let hideTimer = 0;
  let start = { x: 0, y: 0 };
  let swallowClick = false;
  const cancelHold = () => clearTimeout(holdTimer);
  const hide = () => tip.classList.add('hidden');

  const show = (button) => {
    swallowClick = true;
    tip.textContent = button.dataset.nameEn ?? '';
    tip.classList.remove('hidden');
    positionTip(tip, button.getBoundingClientRect());
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(hide, TIP_DURATION_MS);
  };

  panel.addEventListener('pointerdown', (event) => {
    const button = event.target instanceof Element ? event.target.closest('.mm-symbol') : null;
    swallowClick = false;
    cancelHold();
    if (!(button instanceof HTMLElement) || button.disabled) return;
    start = { x: event.clientX, y: event.clientY };
    holdTimer = window.setTimeout(() => show(button), HOLD_DELAY_MS);
  });
  panel.addEventListener('pointermove', (event) => {
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_SLOP_PX) cancelHold();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => panel.addEventListener(type, cancelHold));
  panel.addEventListener('scroll', () => { cancelHold(); hide(); });
  panel.addEventListener('contextmenu', (event) => event.preventDefault());
  panel.addEventListener('click', (event) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.stopPropagation();
  }, true);
}

/** Centres the tip above the button, inside the screen. @param {HTMLElement} tip @param {DOMRect} anchor */
function positionTip(tip, anchor) {
  const maxLeft = window.innerWidth - tip.offsetWidth - EDGE_MARGIN_PX;
  const left = anchor.left + anchor.width / 2 - tip.offsetWidth / 2;
  tip.style.left = `${Math.max(EDGE_MARGIN_PX, Math.min(maxLeft, left))}px`;
  tip.style.top = `${anchor.top - tip.offsetHeight - TIP_GAP_PX}px`;
}

/* ################################################################
   4. PAGE CONTROLLER
   ################################################################ */

/**
 * @typedef {Object} ToolContext
 * @property {() => MindMap} getMap
 * @property {() => string | null} getSelectedId
 * @property {() => any} getCanvas
 * @property {(id: string) => void} selectNode
 * @property {(change: () => boolean, options?: {refit?: boolean}) => void} applyChange
 * @property {(key: string, ...args: unknown[]) => string} translate
 * @property {(message: string) => void} showToast
 * @property {() => void} closeFloating
 * @property {() => void} refresh
 */

const PICKABLE_HINT_KEY = 'sharedPickHint';

/** @param {string} id @returns {HTMLButtonElement} */
function requireButton(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing required element #${id} in mindmap.html`);
  return /** @type {HTMLButtonElement} */ (element);
}

/**
 * @param {ToolContext} context
 * @returns {{handleNodeTap: (id: string) => boolean, update: () => void, cancelPicking: () => void}}
 */
export function createMapTools(context) {
  const dom = Object.fromEntries(['mmSharedBtn', 'mmCopyBtn', 'mmPasteBtn', 'mmAddChildBtn', 'mmPickBar',
    'mmPickText', 'mmPickOkBtn', 'mmPickCancelBtn', 'mmViewOptions'].map((id) => [id, requireButton(id)]));
  /** @type {BranchClip | null} */
  let clipboard = null;
  /** @type {{editId: string | null, ids: Set<string>} | null} */
  let picking = null;

  const selectedNode = () => context.getMap().nodes[context.getSelectedId() ?? ''] ?? null;

  const showPicking = () => {
    dom.mmPickBar.classList.toggle('hidden', !picking);
    context.getCanvas().setPicked(picking ? [...picking.ids] : []);
    if (!picking) return;
    dom.mmPickText.textContent = context.translate(PICKABLE_HINT_KEY, picking.ids.size);
    dom.mmPickOkBtn.disabled = picking.ids.size < MIN_SHARED_SOURCES;
  };

  const cancelPicking = () => {
    picking = null;
    showPicking();
  };

  const startPicking = () => {
    const node = selectedNode();
    const isEdit = isSharedNode(node);
    const initial = isEdit ? node.sourceIds : [node?.parentId ? node.id : null];
    picking = { editId: isEdit ? node.id : null, ids: new Set(initial.filter(Boolean)) };
    context.closeFloating();
    showPicking();
  };

  const confirmPicking = () => {
    if (!picking) return;
    const { editId, ids } = picking;
    const map = context.getMap();
    let resultId = editId;
    cancelPicking();
    context.applyChange(() => {
      if (editId) return setSharedSources(map, editId, [...ids]);
      resultId = addSharedNode(map, [...ids]);
      return resultId !== null;
    });
    if (!resultId) return context.showToast(context.translate('nodeLimitReached'));
    context.selectNode(resultId);
    context.getCanvas().revealNode(resultId);
    if (!editId) context.getCanvas().startEditing(resultId);
  };

  /** While picking, a tap toggles a branch. @returns {boolean} true when the tap was consumed. */
  const handleNodeTap = (nodeId) => {
    if (!picking) return false;
    const node = context.getMap().nodes[nodeId];
    if (!node || node.parentId === null) context.showToast(context.translate('sharedOnlyBranches'));
    else if (!picking.ids.delete(nodeId)) picking.ids.add(nodeId);
    showPicking();
    return true;
  };

  const copy = () => {
    const clip = copyBranch(context.getMap(), context.getSelectedId() ?? '');
    if (!clip) return;
    clipboard = clip;
    context.showToast(context.translate('branchCopied'));
    context.refresh();
  };

  const paste = () => {
    const targetId = context.getSelectedId();
    if (!clipboard || !targetId) return;
    const map = context.getMap();
    let result = null;
    context.applyChange(() => {
      result = pasteBranch(map, targetId, clipboard);
      return result !== null;
    });
    if (!result) return context.showToast(context.translate('pasteFailed'));
    if (result.skippedImages) context.showToast(context.translate('imageLimit'));
    context.selectNode(result.id);
    context.getCanvas().revealNode(result.id);
  };

  const chooseView = (event) => {
    const button = event.target instanceof Element ? event.target.closest('button[data-view]') : null;
    if (!(button instanceof HTMLElement)) return;
    const map = context.getMap();
    cancelPicking();
    context.applyChange(() => setMapViewType(map, button.dataset.view), { refit: true });
    context.closeFloating();
  };

  /** Syncs the buttons with the selection, the clipboard and the view type. */
  const update = () => {
    const node = selectedNode();
    const isShared = isSharedNode(node);
    dom.mmCopyBtn.disabled = !node || isShared;
    dom.mmPasteBtn.disabled = !node || isShared || !clipboard;
    if (isShared) dom.mmAddChildBtn.disabled = true;
    const viewType = getViewType(context.getMap());
    dom.mmViewOptions.querySelectorAll('button').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.view === viewType));
    });
    document.querySelectorAll('[data-tree-only]').forEach((button) => { button.disabled = viewType === 'table'; });
  };

  const handleShortcut = (event) => {
    if (event.key === 'Escape') return cancelPicking();
    const target = event.target;
    const isTyping = target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement);
    if (isTyping || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const action = { c: copy, v: paste }[event.key.toLowerCase()];
    if (!action || window.getSelection()?.toString()) return;
    event.preventDefault();
    action();
  };

  dom.mmSharedBtn.addEventListener('click', () => (picking ? cancelPicking() : startPicking()));
  dom.mmPickOkBtn.addEventListener('click', confirmPicking);
  dom.mmPickCancelBtn.addEventListener('click', cancelPicking);
  dom.mmCopyBtn.addEventListener('click', copy);
  dom.mmPasteBtn.addEventListener('click', paste);
  dom.mmViewOptions.addEventListener('click', chooseView);
  document.addEventListener('keydown', handleShortcut);

  return { handleNodeTap, update, cancelPicking };
}
