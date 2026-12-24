/* ============================================================
   MINDMAP PAGE  (كل ما يخص الصفحة: الرسم والحركة والتصدير والأزرار)
   ------------------------------------------------------------
   Sections, in order:
     1. Canvas   — draws the boxes and connectors, drag to pan, pinch / wheel to zoom, tap to type
     2. PDF export — draws the whole map on a canvas and wraps it in a PDF
     3. Page     — route guard, autosave, task bar, "my maps" window, confirmations, language
   Rules, maths, PDF building and storage come from mindmap-core.js.
   ============================================================ */
import { auth, currentLang, setDynamicTranslationHook, showToast } from './shared.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  BRANCH_PALETTE, LIMITS, NODE_BOX,
  addChild, addSibling, canAddNode, countNodes, createMap, fitView, getConnectorPathData,
  getContentBounds, getDescendantCount, getMapTitle, getNodeLevel, getNodeStyle, panBy, removeBranch,
  revealBox, setNodeText, viewToTransform, zoomAt,
  IMAGE_LIMITS, addRoot, canAddImage, getNodeWidth, getRootIds, removeNodeImage, setNodeImage, setNodeImageWidth,
  serializeMapState, restoreMapState, screenToWorld, moveRoot, getBranchNodeIds,
  BACKGROUND_OPTIONS, getBackgroundOption, getLineStyle, setMapBackground, setMapLineStyle,
  getDirection, getShape, setBranchColor, setBranchTransparent, setMapDirection, setMapShape, BRANCH_COLOR_COUNT,
  buildFractionText, buildFractionToken, getPlainText, wrapRichTextLines,
  getReadableTextColor, isNodeFilled, setBranchFilled,
  isSharedNode,
  buildExportFileName, computePageLayout, detectTextDirection,
  DEFAULT_EXPORT_QUALITY, EXPORT_QUALITY, blendHexColors, buildNodeShapeSegments, buildRoundedRectSegments,
  buildVectorPdfDocument, computeTextRasterScale, createPdfPainter, dataUrlToJpegBytes, deflateBytes,
  extractAlphaChannel, normalizeExportQuality, parseSvgPathSegments,
  loadWorkspace, saveWorkspace, createLogger,
} from './mindmap-core.js';
import { addGuideMap } from './mindmap-guide.js';
import { renderRichText, measureLineItem, drawFraction } from './mindmap-fractions.js';
import {
  attachDockScrollHints, attachSymbolNameTip, canMoveNode, computeViewLayout, createMapTools, moveNode,
} from './mindmap-tools.js';

/** One logger for the whole page. */
const log = createLogger('mindmap');


/* ################################################################
   1. CANVAS
   ################################################################ */

/* ============================================================
   MINDMAP CANVAS
   ------------------------------------------------------------
   The DOM side of the infinite canvas:
     - draws nodes (editable boxes) and the curved connectors
     - drag to pan, two-finger pinch / mouse wheel to zoom
     - tap a box to type in it
   All maths comes from mindmap-core.js; this file only touches
   the DOM and reports changes through the handlers it is given.
   ============================================================ */

/**
 * @typedef {import('./mindmap-core.js').MindMap} MindMap
 * @typedef {import('./mindmap-core.js').NodeBox} NodeBox
 *
 * @typedef {Object} CanvasElements
 * @property {HTMLElement} viewport  The visible, clipped area.
 * @property {HTMLElement} world     Moved / scaled container for everything drawn.
 * @property {SVGSVGElement} links   SVG layer for connectors (child of `world`).
 *
 * @typedef {Object} CanvasHandlers
 * @property {(nodeId: string) => void} onNodeTap
 * @property {() => void} onBackgroundTap
 * @property {(point: {x: number, y: number}) => void} onBackgroundLongPress  Press and hold on an empty spot (world coordinates).
 * @property {(nodeId: string, text: string) => void} onTextChange
 * @property {() => void} onViewChange
 * @property {(nodeId: string) => void} onEditEnd
 * @property {() => void} onRootMoveEnd  A secondary map was dragged and released.
 * @property {(nodeId: string, drop: DropTarget) => void} onNodeMove  A branch was dropped on a new place.
 * @property {(nodeIds: string[]) => string} getSharedCaption  Names the branches of a shared table row.
 * @property {(level: number) => string} getPlaceholder
 */

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const TAP_SLOP_PX = 6;
const LONG_PRESS_MS = 700;
const LONG_PRESS_VIBRATION_MS = 25;
const WHEEL_ZOOM_SPEED = 0.0015;
const WHEEL_PINCH_ZOOM_SPEED = 0.01;
const WHEEL_LINE_HEIGHT_PX = 16;
const WHEEL_DELTA_MODE_LINES = 1;
const GRID_BASE_SPACING_PX = 24;
const GRID_MIN_SPACING_PX = 14;
const FIT_PADDING_PX = 56;
const REVEAL_MARGINS = Object.freeze({ top: 24, right: 24, bottom: 96, left: 24 });
const MAIN_BRANCH_LINE_WIDTH = 3;
const DEEP_BRANCH_LINE_WIDTH = 2;
const PREFERRED_EDITABLE_MODE = 'plaintext-only';
/** Outer share of a box that means "before" / "after" it; the middle means "inside". */
const DROP_EDGE_RATIO = 0.28;


/**
 * Reads the plain text typed in a node and normalises browser quirks (trailing <br>, \r).
 * @param {HTMLElement} textEl
 * @returns {string}
 */
function readEditableText(textEl) {
  return textEl.innerText.replace(/\r/g, '').replace(/\n+$/, '');
}

/**
 * Puts the caret at the end of an element's text.
 * @param {HTMLElement} element
 */
function placeCaretAtEnd(element) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** @returns {readonly string[]} Branch colours for the current light / dark theme. */
function getActivePalette() {
  return document.body.getAttribute('data-theme') === 'dark' ? BRANCH_PALETTE.dark : BRANCH_PALETTE.light;
}

/**
 * @typedef {Object} DropTarget
 * @property {string} targetId   Box the dragged branch would land on or next to.
 * @property {'before' | 'after' | 'inside'} position
 * @property {'left' | 'right'} [side]  Side of the root, for drops on a root.
 */

class MindMapCanvas {
  #viewportEl;
  #worldEl;
  #linksEl;
  #handlers;
  /** @type {MindMap | null} */
  #map = null;
  /** @type {Map<string, HTMLElement>} */
  #nodeEls = new Map();
  /** @type {Map<string, SVGPathElement>} */
  #pathEls = new Map();
  /** @type {SVGPathElement[]} */
  #sharedPathEls = [];
  /** @type {Set<string>} */
  #pickedIds = new Set();
  /** @type {Record<string, number>} */
  #cellWidths = {};
  /** Boxes drawn as table cells (their map's view type is "table"). @type {Set<string>} */
  #tableIds = new Set();
  /** @type {Record<string, NodeBox>} */
  #boxes = {};
  /** @type {string | null} */
  #selectedId = null;
  /** @type {string | null} */
  #editingId = null;
  #viewportSize = { width: 0, height: 0 };
  /** @type {Map<number, {x: number, y: number, lastX: number, lastY: number, nodeId: string | null, moved: boolean, dragRootId: string | null, dragNodeId: string | null, dragDX: number, dragDY: number, dropTarget: DropTarget | null}>} */
  #pointers = new Map();
  /** @type {{distance: number, x: number, y: number} | null} */
  #pinch = null;
  #renderFrame = 0;
  #longPressTimer = 0;

  /**
   * @param {CanvasElements} elements
   * @param {CanvasHandlers} handlers
   */
  constructor(elements, handlers) {
    this.#viewportEl = elements.viewport;
    this.#worldEl = elements.world;
    this.#linksEl = elements.links;
    this.#handlers = handlers;
    this.#bindEvents();
    this.#measureViewport();
    new ResizeObserver(() => {
      this.#measureViewport();
      this.#applyView();
    }).observe(this.#viewportEl);
  }

  /* ---------------- Public API ---------------- */

  /**
   * Shows a different map (clears everything drawn for the previous one).
   * @param {MindMap} map
   */
  setMap(map) {
    this.#nodeEls.forEach((el) => el.remove());
    this.#pathEls.forEach((el) => el.remove());
    this.#nodeEls.clear();
    this.#pathEls.clear();
    this.#applySharedLinks([]);
    this.#pickedIds.clear();
    this.#map = map;
    this.#selectedId = null;
    this.#editingId = null;
    this.render();
  }

  /** Re-lays-out and redraws immediately (call after changing the map data). */
  render() {
    if (!this.#map) return;
    cancelAnimationFrame(this.#renderFrame);
    this.#renderFrame = 0;
    // Table widths and captions depend only on the structure, so they are known before measuring.
    const draft = computeViewLayout(this.#map, {});
    this.#tableIds = new Set(draft.tableIds);
    this.#cellWidths = Object.fromEntries(draft.tableIds.map((id) => [id, draft.boxes[id].width]));
    this.#syncElements();
    this.#syncCaptions(draft.footerIds);
    const layout = computeViewLayout(this.#map, this.#measureHeights());
    this.#boxes = layout.boxes;
    this.#applyBoxes();
    this.#applyConnectors();
    this.#applySharedLinks(layout.sharedLinks);
    this.#applyView();
  }

  /** Coalesces many quick changes (typing) into one redraw per frame. */
  requestRender() {
    if (this.#renderFrame) return;
    this.#renderFrame = requestAnimationFrame(() => {
      this.#renderFrame = 0;
      this.render();
    });
  }

  /** @param {string | null} nodeId */
  setSelected(nodeId) {
    if (this.#selectedId) this.#nodeEls.get(this.#selectedId)?.classList.remove('is-selected');
    this.#selectedId = nodeId;
    if (nodeId) this.#nodeEls.get(nodeId)?.classList.add('is-selected');
  }

  /** Outlines the branches chosen for a shared box. @param {string[]} nodeIds */
  setPicked(nodeIds) {
    this.#pickedIds = new Set(nodeIds);
    this.#nodeEls.forEach((el, id) => el.classList.toggle('is-picked', this.#pickedIds.has(id)));
  }

  /**
   * Makes a node's text editable and focuses it with the caret at the end.
   * @param {string} nodeId
   */
  startEditing(nodeId) {
    const nodeEl = this.#nodeEls.get(nodeId);
    const textEl = nodeEl?.querySelector('.mm-node-text');
    if (!nodeEl || !(textEl instanceof HTMLElement)) return;

    this.#editingId = nodeId;
    nodeEl.classList.add('is-editing');
    textEl.contentEditable = PREFERRED_EDITABLE_MODE;
    if (textEl.contentEditable !== PREFERRED_EDITABLE_MODE) textEl.contentEditable = 'true';
    textEl.focus({ preventScroll: true });
    placeCaretAtEnd(textEl);
    this.#viewportEl.scrollTo(0, 0);
  }

  /**
   * @param {string} nodeId
   * @returns {boolean} true while the text of this box has the keyboard focus.
   */
  isEditing(nodeId) {
    return this.#editingId === nodeId;
  }

  /** Scrolls the view minimally so the node is fully visible above the toolbar. */
  revealNode(nodeId) {
    const box = this.#boxes[nodeId];
    if (!box || !this.#map) return;
    this.#map.view = revealBox(this.#map.view, box, this.#viewportSize.width, this.#viewportSize.height, REVEAL_MARGINS);
    this.#applyView();
    this.#handlers.onViewChange();
  }

  /** Zooms and centres so the whole map is visible. */
  fitToContent() {
    if (!this.#map) return;
    this.#map.view = fitView(getContentBounds(this.#boxes), this.#viewportSize.width, this.#viewportSize.height, FIT_PADDING_PX);
    this.#applyView();
    this.#handlers.onViewChange();
  }

  /**
   * Types `text` into a box: at the caret while that box is being edited, otherwise at the end.
   * @param {string} nodeId
   * @param {string} text
   * @returns {boolean} false when the box does not exist.
   */
  insertTextInNode(nodeId, text) {
    const textEl = this.#nodeEls.get(nodeId)?.querySelector('.mm-node-text');
    if (!(textEl instanceof HTMLElement) || text === '') return false;

    if (this.#editingId !== nodeId || document.activeElement !== textEl) this.startEditing(nodeId);
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !textEl.contains(selection.anchorNode)) placeCaretAtEnd(textEl);

    const range = window.getSelection().getRangeAt(0);
    range.deleteContents();
    range.insertNode(document.createTextNode(text));
    range.collapse(false);
    textEl.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  /** @returns {Record<string, NodeBox>} Current layout (world coordinates). */
  getBoxes() {
    return { ...this.#boxes };
  }

  /** @returns {string} Font stack used by the nodes (for the PDF export). */
  getFontFamily() {
    const textEl = this.#nodeEls.values().next().value?.querySelector('.mm-node-text');
    return textEl ? getComputedStyle(textEl).fontFamily : 'sans-serif';
  }

  /** Refreshes placeholder text after a language change. */
  refreshPlaceholders() {
    if (!this.#map) return;
    for (const [nodeId, nodeEl] of this.#nodeEls) {
      const textEl = nodeEl.querySelector('.mm-node-text');
      textEl?.setAttribute('data-placeholder', this.#handlers.getPlaceholder(getNodeLevel(this.#map, nodeId)));
    }
  }

  /* ---------------- Drawing ---------------- */

  /** Creates / removes DOM elements so they match the map, then refreshes their look. */
  #syncElements() {
    const { nodes } = this.#map;
    for (const nodeId of Object.keys(nodes)) {
      if (!this.#nodeEls.has(nodeId)) this.#createNodeElements(nodeId);
    }
    for (const [nodeId, nodeEl] of this.#nodeEls) {
      if (nodeId in nodes) continue;
      nodeEl.remove();
      this.#nodeEls.delete(nodeId);
      this.#pathEls.get(nodeId)?.remove();
      this.#pathEls.delete(nodeId);
      if (this.#selectedId === nodeId) this.#selectedId = null;
    }
    for (const nodeId of Object.keys(nodes)) this.#styleNode(nodeId);
  }

  /** @param {string} nodeId */
  #createNodeElements(nodeId) {
    const nodeEl = document.createElement('div');
    nodeEl.className = 'mm-node';
    nodeEl.dataset.id = nodeId;

    const textEl = document.createElement('div');
    textEl.className = 'mm-node-text';
    textEl.setAttribute('dir', 'auto');
    textEl.setAttribute('role', 'textbox');
    textEl.setAttribute('aria-multiline', 'true');
    textEl.contentEditable = 'false';
    nodeEl.append(textEl);

    this.#worldEl.append(nodeEl);
    this.#nodeEls.set(nodeId, nodeEl);

    if (this.#map.nodes[nodeId].parentId !== null) {
      const pathEl = document.createElementNS(SVG_NAMESPACE, 'path');
      pathEl.setAttribute('class', 'mm-link');
      this.#linksEl.append(pathEl);
      this.#pathEls.set(nodeId, pathEl);
    }
  }

  /** @param {string} nodeId */
  #styleNode(nodeId) {
    const node = this.#map.nodes[nodeId];
    const nodeEl = this.#nodeEls.get(nodeId);
    const textEl = /** @type {HTMLElement} */ (nodeEl.querySelector('.mm-node-text'));
    const level = getNodeLevel(this.#map, nodeId);
    const { fontSize, fontWeight } = getNodeStyle(level);

    nodeEl.style.width = `${this.#cellWidths[nodeId] ?? getNodeWidth(this.#map, nodeId, level)}px`;
    nodeEl.style.height = '';
    nodeEl.classList.toggle('is-deep', level > 1);
    nodeEl.classList.toggle('is-shared', isSharedNode(node));
    nodeEl.classList.toggle('is-picked', this.#pickedIds.has(nodeId));
    this.#syncNodeImage(nodeEl, node);
    nodeEl.style.setProperty('--branch', `var(--mm-c${node.colorIndex})`);
    nodeEl.classList.toggle('is-root', level === 0);
    nodeEl.classList.toggle('is-selected', nodeId === this.#selectedId);
    nodeEl.classList.toggle('is-transparent', node.transparent === true);
    nodeEl.classList.toggle('is-filled', isNodeFilled(node));
    nodeEl.classList.toggle('is-movable', this.#isMovableRoot(nodeId));
    nodeEl.style.setProperty('--mm-on-fill', getReadableTextColor(getActivePalette()[node.colorIndex]));
    const isTable = this.#tableIds.has(nodeId);
    nodeEl.classList.toggle('is-table', isTable);
    nodeEl.dataset.shape = isTable ? 'sharp' : getShape(this.#map);
    textEl.style.fontSize = `${fontSize}px`;
    textEl.style.fontWeight = String(fontWeight);
    textEl.setAttribute('data-placeholder', this.#handlers.getPlaceholder(level));

    // Never rewrite the text of the box being typed in (it would move the caret).
    if (document.activeElement !== textEl) renderRichText(textEl, node.text);
  }

  /**
   * Shows, updates or removes the picture at the top of a box. The width and aspect ratio are set
   * up front, so the box has its final height before the picture has finished loading.
   * @param {HTMLElement} nodeEl
   * @param {import('./mindmap-core.js').MindNode} node
   */
  #syncNodeImage(nodeEl, node) {
    let imageEl = nodeEl.querySelector('.mm-node-image');
    const source = node.image ? this.#map.images?.[node.image.id] : null;
    if (!node.image || !source) {
      imageEl?.remove();
      return;
    }
    if (!(imageEl instanceof HTMLImageElement)) {
      imageEl = document.createElement('img');
      imageEl.className = 'mm-node-image';
      imageEl.alt = '';
      imageEl.draggable = false;
      imageEl.decoding = 'async';
      nodeEl.prepend(imageEl);
    }
    if (imageEl.getAttribute('src') !== source) imageEl.setAttribute('src', source);
    imageEl.style.width = `${node.image.width}px`;
    imageEl.style.aspectRatio = `1 / ${node.image.ratio}`;
  }

  /** Table footer rows say which branches share them. @param {string[]} footerIds */
  #syncCaptions(footerIds) {
    for (const [nodeId, nodeEl] of this.#nodeEls) {
      if (footerIds.includes(nodeId)) nodeEl.dataset.caption = this.#handlers.getSharedCaption(this.#map.nodes[nodeId].sourceIds);
      else delete nodeEl.dataset.caption;
    }
  }

  /** @param {import('./mindmap-tools.js').SharedLink[]} links */
  #applySharedLinks(links) {
    this.#sharedPathEls.forEach((el) => el.remove());
    this.#sharedPathEls = links.map(({ pathData, colorIndex }) => {
      const pathEl = document.createElementNS(SVG_NAMESPACE, 'path');
      pathEl.setAttribute('class', 'mm-link');
      pathEl.setAttribute('d', pathData);
      pathEl.style.stroke = `var(--mm-c${colorIndex})`;
      pathEl.style.strokeWidth = String(DEEP_BRANCH_LINE_WIDTH);
      this.#linksEl.append(pathEl);
      return pathEl;
    });
  }

  /** @returns {Record<string, number>} Rendered height of every node. */
  #measureHeights() {
    /** @type {Record<string, number>} */
    const heights = {};
    for (const [nodeId, nodeEl] of this.#nodeEls) heights[nodeId] = nodeEl.offsetHeight;
    return heights;
  }

  #applyBoxes() {
    for (const [nodeId, nodeEl] of this.#nodeEls) {
      const box = this.#boxes[nodeId];
      nodeEl.style.transform = `translate(${box.x - box.width / 2}px, ${box.y - box.height / 2}px)`;
      if (this.#tableIds.has(nodeId)) nodeEl.style.height = `${box.height}px`;
    }
  }

  #applyConnectors() {
    for (const [nodeId, pathEl] of this.#pathEls) {
      pathEl.style.display = this.#tableIds.has(nodeId) ? 'none' : '';
      const node = this.#map.nodes[nodeId];
      const parentBox = this.#boxes[node.parentId];
      const childBox = this.#boxes[nodeId];
      if (!parentBox || !childBox) continue;
      const isMainBranch = this.#map.nodes[node.parentId].parentId === null;
      const lineStyle = getLineStyle(this.#map);
      pathEl.setAttribute('d', getConnectorPathData(parentBox, childBox, node.side, lineStyle));
      pathEl.style.strokeLinejoin = lineStyle === 'angled' ? 'miter' : 'round';
      pathEl.style.stroke = `var(--mm-c${node.colorIndex})`;
      pathEl.style.strokeWidth = String(isMainBranch ? MAIN_BRANCH_LINE_WIDTH : DEEP_BRANCH_LINE_WIDTH);
    }
  }

  #measureViewport() {
    const rect = this.#viewportEl.getBoundingClientRect();
    this.#viewportSize = { width: rect.width, height: rect.height };
  }

  /** Applies pan / zoom to the world layer and moves the dotted background with it. */
  #applyView() {
    if (!this.#map) return;
    if (this.#viewportSize.width === 0) this.#measureViewport();
    const { x, y, scale } = viewToTransform(this.#map.view, this.#viewportSize.width, this.#viewportSize.height);
    this.#worldEl.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;

    let spacing = GRID_BASE_SPACING_PX * scale;
    while (spacing < GRID_MIN_SPACING_PX) spacing *= 2;
    this.#viewportEl.style.setProperty('--mm-grid', `${spacing}px`);
    this.#viewportEl.style.setProperty('--mm-grid-x', `${x}px`);
    this.#viewportEl.style.setProperty('--mm-grid-y', `${y}px`);
  }

  /* ---------------- Events ---------------- */

  #bindEvents() {
    const viewport = this.#viewportEl;
    viewport.addEventListener('pointerdown', (event) => this.#onPointerDown(event));
    viewport.addEventListener('pointermove', (event) => this.#onPointerMove(event));
    viewport.addEventListener('pointerup', (event) => this.#onPointerEnd(event, true));
    viewport.addEventListener('pointercancel', (event) => this.#onPointerEnd(event, false));
    viewport.addEventListener('wheel', (event) => this.#onWheel(event), { passive: false });
    // Touch long-press would otherwise open the browser's context menu on top of our own gesture.
    viewport.addEventListener('contextmenu', (event) => event.preventDefault());

    this.#worldEl.addEventListener('input', (event) => this.#onInput(event));
    this.#worldEl.addEventListener('keydown', (event) => this.#onKeyDown(event));
    this.#worldEl.addEventListener('paste', (event) => this.#onPaste(event));
    this.#worldEl.addEventListener('focusin', (event) => this.#onFocusIn(event));
    this.#worldEl.addEventListener('focusout', (event) => this.#onFocusOut(event));
  }

  /** @param {Event} event @returns {string | null} Node id owning the event target. */
  #nodeIdFromEvent(event) {
    const nodeEl = event.target instanceof Element ? event.target.closest('.mm-node') : null;
    return nodeEl instanceof HTMLElement ? nodeEl.dataset.id ?? null : null;
  }

  /** @param {PointerEvent} event */
  #onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // Let the browser handle caret placement / text selection inside the box being edited.
    if (event.target instanceof Element && event.target.closest('.mm-node.is-editing')) return;

    this.#pointers.set(event.pointerId, {
      x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY,
      nodeId: this.#nodeIdFromEvent(event), moved: false, dragRootId: null,
      dragNodeId: null, dragDX: 0, dragDY: 0, dropTarget: null,
    });
    if (this.#pointers.size === 2) this.#startPinch();
    else if (this.#pointers.size === 1 && !this.#nodeIdFromEvent(event)) this.#startLongPressTimer(event.pointerId);
  }

  /**
   * Starts counting a long press on an empty spot; any movement, release or second finger cancels it.
   * @param {number} pointerId
   */
  #startLongPressTimer(pointerId) {
    this.#cancelLongPress();
    this.#longPressTimer = window.setTimeout(() => {
      this.#longPressTimer = 0;
      const pointer = this.#pointers.get(pointerId);
      if (!pointer || pointer.moved) return;
      pointer.moved = true; // the release that follows must not count as a tap
      navigator.vibrate?.(LONG_PRESS_VIBRATION_MS);
      if (!this.#map) return;
      const rect = this.#viewportEl.getBoundingClientRect();
      const { width, height } = this.#viewportSize;
      this.#handlers.onBackgroundLongPress(
        screenToWorld(this.#map.view, width, height, pointer.x - rect.left, pointer.y - rect.top),
      );
    }, LONG_PRESS_MS);
  }

  #cancelLongPress() {
    clearTimeout(this.#longPressTimer);
    this.#longPressTimer = 0;
  }

  /**
   * @param {string | null} nodeId
   * @returns {boolean} true for the root of a secondary map (the only boxes that can be dragged).
   */
  #isMovableRoot(nodeId) {
    return nodeId !== null && this.#map !== null && getRootIds(this.#map).slice(1).includes(nodeId);
  }

  /** @param {PointerEvent} event */
  #onPointerMove(event) {
    const pointer = this.#pointers.get(event.pointerId);
    if (!pointer || !this.#map) return;

    if (this.#pointers.size >= 2) {
      this.#updatePinch(event);
      return;
    }

    let deltaX = event.clientX - pointer.lastX;
    let deltaY = event.clientY - pointer.lastY;
    if (!pointer.moved) {
      if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) <= TAP_SLOP_PX) return;
      pointer.moved = true;
      this.#cancelLongPress();
      deltaX = event.clientX - pointer.x;
      deltaY = event.clientY - pointer.y;
      this.#viewportEl.setPointerCapture?.(event.pointerId);
      this.#viewportEl.classList.add('is-panning');
      // Dragging a secondary map's title moves that map instead of panning the canvas.
      if (this.#isMovableRoot(pointer.nodeId)) pointer.dragRootId = pointer.nodeId;
      else if (this.#isMovableBranch(pointer.nodeId)) pointer.dragNodeId = pointer.nodeId;
    }
    pointer.lastX = event.clientX;
    pointer.lastY = event.clientY;

    if (pointer.dragRootId) {
      const { scale } = this.#map.view;
      if (moveRoot(this.#map, pointer.dragRootId, deltaX / scale, deltaY / scale)) {
        this.requestRender();
        this.#handlers.onViewChange(); // schedules an autosave
      }
      return;
    }
    if (pointer.dragNodeId) {
      const { scale } = this.#map.view;
      this.#dragNodeBy(pointer, deltaX / scale, deltaY / scale);
      return;
    }
    this.#map.view = panBy(this.#map.view, deltaX, deltaY);
    this.#applyView();
    this.#handlers.onViewChange();
  }

  /** @param {string | null} nodeId @returns {boolean} true for any branch (not a root or shared box). */
  #isMovableBranch(nodeId) {
    return nodeId !== null && Boolean(this.#map?.nodes[nodeId]?.parentId);
  }

  /**
   * Moves the dragged branch with the pointer and marks where it would land.
   * @param {{dragNodeId: string | null, dragDX: number, dragDY: number, dropTarget: DropTarget | null}} pointer
   * @param {number} worldDeltaX
   * @param {number} worldDeltaY
   */
  #dragNodeBy(pointer, worldDeltaX, worldDeltaY) {
    pointer.dragDX += worldDeltaX;
    pointer.dragDY += worldDeltaY;
    for (const id of getBranchNodeIds(this.#map, pointer.dragNodeId)) {
      const box = this.#boxes[id];
      const nodeEl = this.#nodeEls.get(id);
      if (!box || !nodeEl) continue;
      nodeEl.classList.add('is-dragging');
      nodeEl.style.transform = `translate(${box.x - box.width / 2 + pointer.dragDX}px, ${box.y - box.height / 2 + pointer.dragDY}px)`;
    }
    this.#showDropTarget(pointer, this.#findDropTarget(pointer));
  }

  /**
   * Where the branch would land for the current pointer position: on the box under the finger,
   * or on the other side of the root when a main branch is dragged across it.
   * @param {{dragNodeId: string, dragDX: number, lastX: number, lastY: number}} pointer
   * @returns {DropTarget | null}
   */
  #findDropTarget(pointer) {
    const rect = this.#viewportEl.getBoundingClientRect();
    const { width, height } = this.#viewportSize;
    const point = screenToWorld(this.#map.view, width, height, pointer.lastX - rect.left, pointer.lastY - rect.top);
    const dragged = new Set(getBranchNodeIds(this.#map, pointer.dragNodeId));
    const hit = Object.entries(this.#boxes).find(([id, box]) => !dragged.has(id)
      && Math.abs(point.x - box.x) <= box.width / 2 && Math.abs(point.y - box.y) <= box.height / 2);
    if (!hit) return this.#findSideSwitch(pointer);
    const [targetId, box] = hit;
    const side = point.x < box.x ? 'left' : 'right';
    const isHorizontalAxis = this.#isHorizontalAxis(targetId);
    const offset = isHorizontalAxis
      ? (point.x - box.x) / box.width + 0.5 : (point.y - box.y) / box.height + 0.5;
    let position = 'inside';
    if (this.#map.nodes[targetId].parentId !== null) {
      if (offset < DROP_EDGE_RATIO) position = 'before';
      else if (offset > 1 - DROP_EDGE_RATIO) position = 'after';
    }
    return canMoveNode(this.#map, pointer.dragNodeId, targetId, position) ? { targetId, position, side } : null;
  }

  /** @returns {DropTarget | null} */
  #findSideSwitch(pointer) {
    const node = this.#map.nodes[pointer.dragNodeId];
    const root = this.#map.nodes[node.parentId];
    const isBalanced = getDirection(this.#map) === 'both' && !this.#tableIds.has(root.id);
    if (!isBalanced || root.parentId !== null) return null;
    const side = this.#boxes[node.id].x + pointer.dragDX < this.#boxes[root.id].x ? 'left' : 'right';
    return side === node.side ? null : { targetId: root.id, position: 'inside', side };
  }

  /** @param {string} nodeId @returns {boolean} true when siblings of this box sit side by side (downward trees). */
  #isHorizontalAxis(nodeId) {
    return getDirection(this.#map) === 'down' && !this.#tableIds.has(nodeId);
  }

  /**
   * @param {{dropTarget: DropTarget | null}} pointer
   * @param {DropTarget | null} dropTarget
   */
  #showDropTarget(pointer, dropTarget) {
    this.#clearDropMarks();
    pointer.dropTarget = dropTarget;
    if (!dropTarget) return;
    const targetEl = this.#nodeEls.get(dropTarget.targetId);
    targetEl?.classList.add(`drop-${dropTarget.position}`);
    this.#viewportEl.classList.toggle('mm-axis-x', this.#isHorizontalAxis(dropTarget.targetId));
  }

  #clearDropMarks() {
    this.#nodeEls.forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-inside'));
  }

  /**
   * Ends a branch drag: reorders when it was dropped next to a sibling, otherwise snaps back.
   * @param {{dropTarget: DropTarget | null, dragNodeId: string | null}} pointer
   */
  #finishNodeDrag(pointer) {
    const { dropTarget, dragNodeId } = pointer;
    this.#clearDropMarks();
    this.#viewportEl.classList.remove('mm-axis-x');
    this.#nodeEls.forEach((el) => el.classList.remove('is-dragging'));
    if (dropTarget && dragNodeId) {
      this.#handlers.onNodeMove(dragNodeId, dropTarget);
    } else {
      this.render(); // puts the box (and its sub-branches) back where they were
    }
  }

  /**
   * @param {PointerEvent} event
   * @param {boolean} completed false for pointercancel (never counts as a tap).
   */
  #onPointerEnd(event, completed) {
    const pointer = this.#pointers.get(event.pointerId);
    if (!pointer) return;
    this.#pointers.delete(event.pointerId);
    this.#cancelLongPress();
    if (pointer.dragRootId) this.#handlers.onRootMoveEnd();
    if (pointer.dragNodeId) this.#finishNodeDrag(completed ? pointer : { ...pointer, dropTarget: null });

    if (this.#pinch) {
      this.#pinch = null;
      this.#pointers.forEach((remaining) => { remaining.moved = true; });
    }
    if (this.#pointers.size === 0) this.#viewportEl.classList.remove('is-panning');

    if (completed && !pointer.moved && this.#pointers.size === 0) {
      if (pointer.nodeId) this.#handlers.onNodeTap(pointer.nodeId);
      else this.#handlers.onBackgroundTap();
    }
  }

  #startPinch() {
    this.#cancelLongPress();
    const [first, second] = [...this.#pointers.values()];
    this.#pointers.forEach((pointer) => { pointer.moved = true; });
    const rect = this.#viewportEl.getBoundingClientRect();
    this.#pinch = {
      distance: Math.hypot(first.x - second.x, first.y - second.y),
      x: (first.x + second.x) / 2 - rect.left,
      y: (first.y + second.y) / 2 - rect.top,
    };
    this.#viewportEl.classList.add('is-panning');
  }

  /** @param {PointerEvent} event */
  #updatePinch(event) {
    const moving = this.#pointers.get(event.pointerId);
    if (!moving || !this.#pinch || !this.#map) return;
    moving.x = event.clientX;
    moving.y = event.clientY;

    const [first, second] = [...this.#pointers.values()];
    const rect = this.#viewportEl.getBoundingClientRect();
    const distance = Math.hypot(first.x - second.x, first.y - second.y);
    const centerX = (first.x + second.x) / 2 - rect.left;
    const centerY = (first.y + second.y) / 2 - rect.top;
    if (distance === 0 || this.#pinch.distance === 0) return;

    const { width, height } = this.#viewportSize;
    let view = panBy(this.#map.view, centerX - this.#pinch.x, centerY - this.#pinch.y);
    view = zoomAt(view, distance / this.#pinch.distance, centerX, centerY, width, height);
    this.#map.view = view;
    this.#pinch = { distance, x: centerX, y: centerY };
    this.#applyView();
    this.#handlers.onViewChange();
  }

  /** @param {WheelEvent} event */
  #onWheel(event) {
    if (!this.#map) return;
    event.preventDefault();
    const lineFactor = event.deltaMode === WHEEL_DELTA_MODE_LINES ? WHEEL_LINE_HEIGHT_PX : 1;
    const speed = event.ctrlKey ? WHEEL_PINCH_ZOOM_SPEED : WHEEL_ZOOM_SPEED;
    const factor = Math.exp(-event.deltaY * lineFactor * speed);
    const rect = this.#viewportEl.getBoundingClientRect();
    this.#map.view = zoomAt(this.#map.view, factor, event.clientX - rect.left, event.clientY - rect.top,
      this.#viewportSize.width, this.#viewportSize.height);
    this.#applyView();
    this.#handlers.onViewChange();
  }

  /** @param {Event} event */
  #onInput(event) {
    const nodeId = this.#nodeIdFromEvent(event);
    const textEl = event.target;
    if (!nodeId || !(textEl instanceof HTMLElement)) return;

    let text = readEditableText(textEl);
    if (text.length > LIMITS.MAX_TEXT_LENGTH) {
      text = text.slice(0, LIMITS.MAX_TEXT_LENGTH);
      textEl.textContent = text;
      placeCaretAtEnd(textEl);
    } else if (text === '' && textEl.childNodes.length > 0) {
      textEl.textContent = ''; // lets the CSS placeholder (:empty) show again
    }
    this.#handlers.onTextChange(nodeId, text);
  }

  /** Enter / Escape finish editing; Shift+Enter inserts a new line. @param {KeyboardEvent} event */
  #onKeyDown(event) {
    const isFinishKey = (event.key === 'Enter' && !event.shiftKey) || event.key === 'Escape';
    if (!isFinishKey || !(event.target instanceof HTMLElement)) return;
    event.preventDefault();
    event.target.blur();
  }

  /** Pastes as plain text only (no markup from other pages). @param {ClipboardEvent} event */
  #onPaste(event) {
    const textEl = event.target;
    if (!(textEl instanceof HTMLElement)) return;
    event.preventDefault();
    const pasted = event.clipboardData?.getData('text/plain') ?? '';
    const selection = window.getSelection();
    if (!pasted || !selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    range.deleteContents();
    range.insertNode(document.createTextNode(pasted));
    range.collapse(false);
    textEl.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** Switches back to raw token text when editing starts so readEditableText always reads raw text. @param {FocusEvent} event */
  #onFocusIn(event) {
    const nodeId = this.#nodeIdFromEvent(event);
    const textEl = event.target;
    if (!nodeId || !(textEl instanceof HTMLElement) || !textEl.classList.contains('mm-node-text')) return;
    const node = this.#map?.nodes[nodeId];
    if (node) textEl.textContent = node.text;
  }

  /** @param {FocusEvent} event */
  #onFocusOut(event) {
    const nodeId = this.#nodeIdFromEvent(event);
    const textEl = event.target;
    if (!nodeId || !(textEl instanceof HTMLElement)) return;

    textEl.contentEditable = 'false';
    this.#nodeEls.get(nodeId)?.classList.remove('is-editing');
    if (this.#editingId === nodeId) this.#editingId = null;
    window.getSelection()?.removeAllRanges();
    log.debug(`Stopped editing node ${nodeId}`);
    this.#handlers.onEditEnd(nodeId);
    const node = this.#map?.nodes[nodeId];
    if (node) renderRichText(textEl, node.text);
  }
}

/* ################################################################
   2. PDF EXPORT
   ################################################################ */

/* ============================================================
   MINDMAP EXPORT
   ------------------------------------------------------------
   Draws the whole map (not just the visible part) on an
   off-screen canvas — always with the light colours (on the chosen
   background tint, white by default) so it prints well.
   PDF: boxes, lines and pictures are written as real vector shapes; text
   is drawn by the browser (so Arabic letters join correctly without a PDF
   font) and embedded as a high-resolution layer. PNG: the canvas itself.
   ============================================================ */

/**
 * @typedef {import('./mindmap-core.js').MindMap} MindMap
 * @typedef {import('./mindmap-core.js').NodeBox} NodeBox
 */

const EXPORT = Object.freeze({
  PADDING: 40,
  MAX_PIXEL_RATIO: 3,
  MAX_CANVAS_SIDE: 8000,
  MAX_CANVAS_PIXELS: 12_000_000,
});
const COLORS = Object.freeze({
  NODE_BACKGROUND: '#ffffff',
  NODE_TEXT: '#182220',
});
/** Credit line printed at the bottom of every exported PDF. */
const WATERMARK = Object.freeze({
  TEXT: 'تم بواسطة موقع مسودة التعليمية moswada-edu',
  COLOR: '#226864',
  FONT_FAMILY: 'Cairo',
  FONT_WEIGHT: 600,
  MIN_FONT_SIZE: 12,
  MAX_FONT_SIZE: 28,
  /** Font grows with the map width so the line stays readable after the page is scaled to A4. */
  FONT_WIDTH_RATIO: 0.018,
  AREA_HEIGHT_FACTOR: 2.6,
  BASELINE_OFFSET_FACTOR: 1.3,
});
const DEGREES_TO_RADIANS = Math.PI / 180;
const PDF_MIME_TYPE = 'application/pdf';
const PNG_MIME_TYPE = 'image/png';
const DOWNLOAD_URL_LIFETIME_MS = 10_000;
const FRACTION_EXTRA_LINE_HEIGHT_FACTOR = 0.6;
/** Same strength as the tinted table cells on screen (see mindmap.css). */
const TABLE_TINT_ALPHA = 0.2;

/**
 * Scale factor so the canvas stays within browser size limits.
 * @param {number} width
 * @param {number} height
 * @param {number} [maxPixelRatio] Wanted pixels per map unit (lowered when the canvas would get too large).
 * @returns {number}
 */
function choosePixelRatio(width, height, maxPixelRatio = EXPORT.MAX_PIXEL_RATIO) {
  return Math.min(
    maxPixelRatio,
    EXPORT.MAX_CANVAS_SIDE / Math.max(width, height),
    Math.sqrt(EXPORT.MAX_CANVAS_PIXELS / (width * height)),
  );
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {string} mimeType Image type to encode (JPEG or PNG).
 * @param {number} [quality] Only used by lossy types such as JPEG.
 * @returns {Promise<Blob>}
 */
function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The browser could not encode the map image.'))),
      mimeType,
      quality,
    );
  });
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {MindMap} map
 * @param {Record<string, NodeBox>} boxes
 * @param {Set<string>} tableIds Boxes drawn as table cells (they have no connector lines).
 */
function drawConnectors(ctx, map, boxes, tableIds) {
  const lineStyle = getLineStyle(map);
  ctx.lineCap = 'round';
  ctx.lineJoin = lineStyle === 'angled' ? 'miter' : 'round';
  for (const node of Object.values(map.nodes)) {
    if (node.parentId === null || tableIds.has(node.id)) continue;
    ctx.strokeStyle = BRANCH_PALETTE.light[node.colorIndex];
    ctx.lineWidth = map.nodes[node.parentId].parentId === null ? MAIN_BRANCH_LINE_WIDTH : DEEP_BRANCH_LINE_WIDTH;
    ctx.stroke(new Path2D(getConnectorPathData(boxes[node.parentId], boxes[node.id], node.side, lineStyle)));
  }
}

/**
 * Font size and reserved height of the watermark strip for a given map width.
 * @param {number} contentWidth
 * @returns {{fontSize: number, areaHeight: number}}
 */
function getWatermarkMetrics(contentWidth) {
  const fontSize = Math.min(
    WATERMARK.MAX_FONT_SIZE,
    Math.max(WATERMARK.MIN_FONT_SIZE, Math.round(contentWidth * WATERMARK.FONT_WIDTH_RATIO)),
  );
  return { fontSize, areaHeight: Math.ceil(fontSize * WATERMARK.AREA_HEIGHT_FACTOR) };
}

/**
 * Makes sure the watermark font is ready before drawing (canvas does not wait for web fonts).
 * @param {number} fontSize
 * @returns {Promise<void>}
 */
async function ensureWatermarkFontLoaded(fontSize) {
  try {
    await document.fonts?.load(`${WATERMARK.FONT_WEIGHT} ${fontSize}px ${WATERMARK.FONT_FAMILY}`, WATERMARK.TEXT);
  } catch (error) {
    log.error('Watermark font could not be loaded; a fallback font is used.', error);
  }
}

/**
 * Writes the credit line centred at the bottom of the page (call before the map is drawn).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} contentWidth
 * @param {number} contentHeight
 * @param {number} fontSize
 * @param {string} fallbackFontFamily
 */
function drawWatermark(ctx, contentWidth, contentHeight, fontSize, fallbackFontFamily) {
  ctx.save();
  ctx.font = `${WATERMARK.FONT_WEIGHT} ${fontSize}px ${WATERMARK.FONT_FAMILY}, ${fallbackFontFamily}`;
  ctx.fillStyle = WATERMARK.COLOR;
  ctx.direction = detectTextDirection(WATERMARK.TEXT);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // maxWidth squeezes the line instead of letting it spill out of a very narrow map.
  ctx.fillText(WATERMARK.TEXT, contentWidth / 2, contentHeight - fontSize * WATERMARK.BASELINE_OFFSET_FACTOR,
    contentWidth - EXPORT.PADDING);
  ctx.restore();
}

/**
 * Adds the outline of a box to the current canvas path (same shapes as the on-screen CSS).
 * @param {CanvasRenderingContext2D} ctx
 * @param {import('./mindmap-core.js').NodeShape} shape
 * @param {number} left
 * @param {number} top
 * @param {number} width
 * @param {number} height
 */
function traceNodeShape(ctx, shape, left, top, width, height) {
  if (shape === 'sharp') {
    ctx.rect(left, top, width, height);
  } else if (shape === 'parallelogram') {
    const slant = (height / 2) * Math.tan(NODE_BOX.PARALLELOGRAM_SKEW_DEGREES * DEGREES_TO_RADIANS);
    ctx.moveTo(left + slant, top);
    ctx.lineTo(left + width + slant, top);
    ctx.lineTo(left + width - slant, top + height);
    ctx.lineTo(left - slant, top + height);
    ctx.closePath();
  } else {
    ctx.roundRect(left, top, width, height, NODE_BOX.CORNER_RADIUS);
  }
}

/**
 * Paints the background and border of one node in the map's box shape.
 * Transparent nodes only get their outline.
 * @param {CanvasRenderingContext2D} ctx
 * @param {import('./mindmap-core.js').NodeShape} shape
 * @param {import('./mindmap-core.js').MindNode} node
 * @param {NodeBox} box
 */
function drawNodeBox(ctx, shape, node, box, isDeepCell = false) {
  const accent = BRANCH_PALETTE.light[node.colorIndex];
  const inset = NODE_BOX.BORDER / 2;

  ctx.beginPath();
  traceNodeShape(ctx, shape, box.x - box.width / 2 + inset, box.y - box.height / 2 + inset,
    box.width - NODE_BOX.BORDER, box.height - NODE_BOX.BORDER);
  if (node.transparent !== true) {
    ctx.fillStyle = isNodeFilled(node) ? accent : COLORS.NODE_BACKGROUND;
    ctx.fill();
    if (isDeepCell && !isNodeFilled(node)) {
      ctx.save();
      ctx.globalAlpha = TABLE_TINT_ALPHA;
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.lineWidth = NODE_BOX.BORDER;
  ctx.lineJoin = shape === 'rounded' ? 'round' : 'miter';
  ctx.strokeStyle = accent;
  ctx.stroke();
}

/**
 * Loads every picture of the map so the export can draw them synchronously.
 * @param {MindMap} map
 * @returns {Promise<Map<string, HTMLImageElement>>} Loaded pictures by node id (failed ones are left out).
 */
async function loadNodeImages(map) {
  /** @type {Map<string, HTMLImageElement>} */
  const loaded = new Map();
  await Promise.all(Object.values(map.nodes).map(async (node) => {
    const source = node.image ? map.images?.[node.image.id] : null;
    if (!source) return;
    try {
      const imageEl = new Image();
      imageEl.src = source;
      await imageEl.decode();
      loaded.set(node.id, imageEl);
    } catch (error) {
      log.error('A picture could not be loaded for the PDF; it is left out.', error);
    }
  }));
  return loaded;
}

/**
 * Colour of a box's text: contrast colour on filled boxes, branch colour in table cells, dark otherwise.
 * @param {import('./mindmap-core.js').MindNode} node
 * @param {number} level
 * @param {boolean} isTable
 * @returns {string}
 */
function getNodeTextColor(node, level, isTable) {
  const accent = BRANCH_PALETTE.light[node.colorIndex];
  if (isNodeFilled(node)) return getReadableTextColor(accent);
  return isTable && level > 0 ? accent : COLORS.NODE_TEXT;
}

/**
 * Where a box's picture sits: centred horizontally, just under the top border.
 * @param {import('./mindmap-core.js').NodeImage} image
 * @param {NodeBox} box
 * @returns {{left: number, top: number, width: number, height: number}}
 */
function getNodePictureRect(image, box) {
  return {
    left: box.x - image.width / 2,
    top: box.y - box.height / 2 + NODE_BOX.BORDER + NODE_BOX.PADDING_Y,
    width: image.width,
    height: image.width * image.ratio,
  };
}

/**
 * Draws a box's picture at the top of the box, with rounded corners.
 * @param {CanvasRenderingContext2D} ctx
 * @param {HTMLImageElement} imageEl
 * @param {import('./mindmap-core.js').NodeImage} image
 * @param {NodeBox} box
 */
function drawNodeImage(ctx, imageEl, image, box) {
  const { left, top, width, height } = getNodePictureRect(image, box);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(left, top, width, height, NODE_BOX.IMAGE_RADIUS);
  ctx.clip();
  ctx.drawImage(imageEl, left, top, width, height);
  ctx.restore();
}

/**
 * @param {import('./mindmap-core.js').MindNode} node
 * @param {string} caption Line naming the branches of a shared table row.
 * @returns {string} Everything written in the box (caption first).
 */
function getNodeFullText(node, caption) {
  return [caption, node.text].filter(Boolean).join('\n');
}

/**
 * Wraps the text and measures every line (the font must already be set on `ctx`).
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} fontSize
 * @param {number} maxTextWidth
 * @returns {{spaceWidth: number, lines: Array<{height: number, totalWidth: number, measuredItems: Array<{item: any, width: number}>}>}}
 */
function layoutNodeText(ctx, text, fontSize, maxTextWidth) {
  const spaceWidth = ctx.measureText(' ').width;
  const richLines = wrapRichTextLines(text, maxTextWidth, (item) => measureLineItem(ctx, item, fontSize), spaceWidth);
  const baseLineHeight = fontSize * NODE_BOX.LINE_HEIGHT;
  const lines = richLines.map((items) => {
    const hasFraction = items.some((item) => typeof item === 'object' && item !== null && item.type === 'fraction');
    const height = baseLineHeight + (hasFraction ? fontSize * FRACTION_EXTRA_LINE_HEIGHT_FACTOR : 0);
    const measuredItems = items.map((item) => ({ item, width: measureLineItem(ctx, item, fontSize) }));
    const totalWidth = measuredItems.reduce((sum, entry) => sum + entry.width, 0)
      + Math.max(0, measuredItems.length - 1) * spaceWidth;
    return { height, measuredItems, totalWidth };
  });
  return { spaceWidth, lines };
}

/**
 * Writes already measured lines, centred on the box and in reading order (right-to-left for Arabic).
 * @param {CanvasRenderingContext2D} ctx
 * @param {ReturnType<typeof layoutNodeText>} layout
 * @param {{box: NodeBox, isRtl: boolean, fontSize: number, startY: number}} placement
 */
function paintNodeTextLines(ctx, { spaceWidth, lines }, { box, isRtl, fontSize, startY }) {
  let cursorY = startY;
  for (const line of lines) {
    const centerY = cursorY + line.height / 2;
    let cursorX = isRtl ? box.x + line.totalWidth / 2 : box.x - line.totalWidth / 2;
    for (const { item, width } of line.measuredItems) {
      const itemCenterX = isRtl ? cursorX - width / 2 : cursorX + width / 2;
      if (typeof item === 'object' && item !== null && item.type === 'fraction') {
        drawFraction(ctx, item, itemCenterX, centerY, fontSize, width);
      } else {
        ctx.fillText(typeof item === 'string' ? item : String(item.text ?? item.value ?? ''), itemCenterX, centerY);
      }
      cursorX += isRtl ? -(width + spaceWidth) : (width + spaceWidth);
    }
    cursorY += line.height;
  }
}

/**
 * Writes the wrapped, centred text of one box (including stacked fractions). Draws nothing for an empty box.
 * @param {CanvasRenderingContext2D} ctx
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {NodeBox} box
 * @param {string} fontFamily
 * @param {string} [caption]
 * @param {boolean} [isTable]
 */
function drawNodeText(ctx, map, nodeId, box, fontFamily, caption = '', isTable = false) {
  const node = map.nodes[nodeId];
  const level = getNodeLevel(map, nodeId);
  const { fontSize, fontWeight } = getNodeStyle(level);
  const text = getNodeFullText(node, caption);
  if (text.trim() === '') return;

  const direction = detectTextDirection(getPlainText(text));
  ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
  ctx.fillStyle = getNodeTextColor(node, level, isTable);
  ctx.direction = direction;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const layout = layoutNodeText(ctx, text, fontSize, box.width - 2 * (NODE_BOX.PADDING_X + NODE_BOX.BORDER));
  const totalTextHeight = layout.lines.reduce((sum, line) => sum + line.height, 0);
  // With a picture the text starts below it; otherwise it is centred in the box.
  const startY = node.image
    ? box.y - box.height / 2 + NODE_BOX.BORDER + NODE_BOX.PADDING_Y + node.image.width * node.image.ratio + NODE_BOX.IMAGE_GAP
    : box.y - totalTextHeight / 2;
  paintNodeTextLines(ctx, layout, { box, isRtl: direction === 'rtl', fontSize, startY });
}

/**
 * Draws one node on the canvas: a box with a coloured border (shape follows the map), its picture and its text.
 * @param {CanvasRenderingContext2D} ctx
 * @param {MindMap} map
 * @param {string} nodeId
 * @param {NodeBox} box
 * @param {string} fontFamily
 * @param {HTMLImageElement | undefined} imageEl Loaded picture of this box, if it has one.
 * @param {string} [caption]
 * @param {boolean} [isTable] true when the box is a table cell.
 */
function drawNode(ctx, map, nodeId, box, fontFamily, imageEl, caption = '', isTable = false) {
  const node = map.nodes[nodeId];
  const level = getNodeLevel(map, nodeId);
  drawNodeBox(ctx, isTable ? 'sharp' : getShape(map), node, box, isTable && level > 1);
  if (node.image && imageEl) drawNodeImage(ctx, imageEl, node.image, box);
  drawNodeText(ctx, map, nodeId, box, fontFamily, caption, isTable);
}

/**
 * @typedef {Object} ExportOptions
 * @property {MindMap} map
 * @property {Record<string, NodeBox>} boxes Layout measured by the canvas (world coordinates).
 * @property {string} fontFamily Same font stack as the on-screen nodes.
 * @property {(sourceIds: string[]) => string} getCaption Names the branches of a shared table row.
 */

/**
 * @typedef {Object} ExportScene  Everything both exports need, measured once.
 * @property {MindMap} map
 * @property {Record<string, NodeBox>} boxes
 * @property {string} fontFamily
 * @property {ReturnType<typeof getContentBounds>} bounds
 * @property {number} contentWidth Map width including the padding.
 * @property {number} contentHeight Map height including padding and the credit-line strip.
 * @property {{fontSize: number, areaHeight: number}} watermark
 * @property {Map<string, HTMLImageElement>} nodeImages
 * @property {Array<{pathData: string, colorIndex: number}>} sharedLinks
 * @property {Set<string>} tableIds
 * @property {Record<string, string>} captions Caption line per box id ('' for most boxes).
 */

/**
 * Measures the whole map and loads its pictures and fonts.
 * @param {ExportOptions} options
 * @returns {Promise<ExportScene>}
 */
async function prepareExportScene({ map, boxes, fontFamily, getCaption }) {
  const bounds = getContentBounds(boxes);
  if (bounds.width === 0 || bounds.height === 0) throw new Error('There is nothing to export yet.');

  const contentWidth = bounds.width + EXPORT.PADDING * 2;
  const watermark = getWatermarkMetrics(contentWidth);
  const contentHeight = bounds.height + EXPORT.PADDING * 2 + watermark.areaHeight;
  await ensureWatermarkFontLoaded(watermark.fontSize);
  const nodeImages = await loadNodeImages(map);

  const heights = Object.fromEntries(Object.entries(boxes).map(([id, box]) => [id, box.height]));
  const { sharedLinks, footerIds, tableIds } = computeViewLayout(map, heights);
  const captions = Object.fromEntries(Object.keys(map.nodes).map((id) => [
    id, footerIds.includes(id) ? getCaption(map.nodes[id].sourceIds) : '',
  ]));
  return {
    map, boxes, fontFamily, bounds, contentWidth, contentHeight, watermark, nodeImages,
    sharedLinks, tableIds: new Set(tableIds), captions,
  };
}

/**
 * Draws the whole map (background, credit line, connectors, boxes) on an off-screen canvas.
 * @param {ExportOptions} options
 * @param {number} [maxPixelRatio] Most pixels per map unit (higher = sharper, bigger file).
 * @returns {Promise<{canvas: HTMLCanvasElement, contentWidth: number, contentHeight: number}>}
 */
async function renderMapToCanvas(options, maxPixelRatio = EXPORT.MAX_PIXEL_RATIO) {
  const scene = await prepareExportScene(options);
  const { map, boxes, fontFamily, bounds, contentWidth, contentHeight, watermark } = scene;
  const pixelRatio = choosePixelRatio(contentWidth, contentHeight, maxPixelRatio);

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(contentWidth * pixelRatio);
  canvas.height = Math.ceil(contentHeight * pixelRatio);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('The browser could not create a drawing surface.');

  ctx.scale(pixelRatio, pixelRatio);
  ctx.fillStyle = getBackgroundOption(map).light;
  ctx.fillRect(0, 0, contentWidth, contentHeight);
  drawWatermark(ctx, contentWidth, contentHeight, watermark.fontSize, fontFamily);
  ctx.translate(EXPORT.PADDING - bounds.minX, EXPORT.PADDING - bounds.minY);

  drawConnectors(ctx, map, boxes, scene.tableIds);
  ctx.lineWidth = DEEP_BRANCH_LINE_WIDTH;
  for (const { pathData, colorIndex } of scene.sharedLinks) {
    ctx.strokeStyle = BRANCH_PALETTE.light[colorIndex];
    ctx.stroke(new Path2D(pathData));
  }
  for (const nodeId of Object.keys(map.nodes)) {
    drawNode(ctx, map, nodeId, boxes[nodeId], fontFamily, scene.nodeImages.get(nodeId),
      scene.captions[nodeId], scene.tableIds.has(nodeId));
  }
  return { canvas, contentWidth, contentHeight };
}

/* ---------------- Vector PDF ---------------- */

/** Extra room (map units) around a box's text layer so glyph overhang is never cut off. */
const TEXT_LAYER_PADDING = 4;

/**
 * Fill colour of a box in the PDF (null = no fill). Table tint is pre-mixed because PDF fills are opaque here.
 * @param {import('./mindmap-core.js').MindNode} node
 * @param {boolean} isDeepCell
 * @returns {string | null}
 */
function getNodeFillColor(node, isDeepCell) {
  if (node.transparent === true) return null;
  const accent = BRANCH_PALETTE.light[node.colorIndex];
  if (isNodeFilled(node)) return accent;
  return isDeepCell ? blendHexColors(accent, COLORS.NODE_BACKGROUND, TABLE_TINT_ALPHA) : COLORS.NODE_BACKGROUND;
}

/**
 * Adds the connector lines (and the brackets of shared boxes) as vector strokes.
 * @param {ReturnType<typeof createPdfPainter>} painter
 * @param {ExportScene} scene
 */
function paintConnectorsVector(painter, scene) {
  const { map, boxes, tableIds } = scene;
  const lineStyle = getLineStyle(map);
  const lineJoin = lineStyle === 'angled' ? 'miter' : 'round';
  for (const node of Object.values(map.nodes)) {
    if (node.parentId === null || tableIds.has(node.id)) continue;
    const isMainBranch = map.nodes[node.parentId].parentId === null;
    painter.addPath(parseSvgPathSegments(getConnectorPathData(boxes[node.parentId], boxes[node.id], node.side, lineStyle)));
    painter.paint({
      stroke: BRANCH_PALETTE.light[node.colorIndex],
      lineWidth: isMainBranch ? MAIN_BRANCH_LINE_WIDTH : DEEP_BRANCH_LINE_WIDTH,
      lineJoin,
      lineCap: 'round',
    });
  }
  for (const { pathData, colorIndex } of scene.sharedLinks) {
    painter.addPath(parseSvgPathSegments(pathData));
    painter.paint({ stroke: BRANCH_PALETTE.light[colorIndex], lineWidth: DEEP_BRANCH_LINE_WIDTH, lineJoin, lineCap: 'round' });
  }
}

/**
 * Adds the background and border of one box as vector shapes.
 * @param {ReturnType<typeof createPdfPainter>} painter
 * @param {ExportScene} scene
 * @param {string} nodeId
 */
function paintNodeBoxVector(painter, scene, nodeId) {
  const { map, boxes } = scene;
  const node = map.nodes[nodeId];
  const box = boxes[nodeId];
  const isTable = scene.tableIds.has(nodeId);
  const shape = isTable ? 'sharp' : getShape(map);
  const inset = NODE_BOX.BORDER / 2;
  painter.addPath(buildNodeShapeSegments(shape, box.x - box.width / 2 + inset, box.y - box.height / 2 + inset,
    box.width - NODE_BOX.BORDER, box.height - NODE_BOX.BORDER));
  painter.paint({
    fill: getNodeFillColor(node, isTable && getNodeLevel(map, nodeId) > 1),
    stroke: BRANCH_PALETTE.light[node.colorIndex],
    lineWidth: NODE_BOX.BORDER,
    lineJoin: shape === 'rounded' ? 'round' : 'miter',
  });
}

/**
 * Embeds a box's original JPEG (no re-encoding) inside the rounded picture frame.
 * A picture that cannot be read is left out, like in the image export.
 * @param {ReturnType<typeof createPdfPainter>} painter
 * @param {ExportScene} scene
 * @param {string} nodeId
 */
function paintNodePictureVector(painter, scene, nodeId) {
  const node = scene.map.nodes[nodeId];
  const imageEl = scene.nodeImages.get(nodeId);
  if (!node.image || !imageEl) return;
  try {
    const name = painter.registerImage(node.image.id, {
      kind: 'jpeg',
      width: imageEl.naturalWidth,
      height: imageEl.naturalHeight,
      bytes: dataUrlToJpegBytes(scene.map.images[node.image.id]),
    });
    const { left, top, width, height } = getNodePictureRect(node.image, scene.boxes[nodeId]);
    painter.save();
    painter.addPath(buildRoundedRectSegments(left, top, width, height, NODE_BOX.IMAGE_RADIUS));
    painter.clip();
    painter.drawImage(name, left, top, width, height);
    painter.restore();
  } catch (error) {
    log.error('A picture could not be added to the PDF; it is left out.', error);
  }
}

/**
 * Returns a function that draws a small area of the map on a shared scratch canvas and
 * gives back only its opacity (alpha) channel — the shape of the text, shaped by the browser.
 * @returns {(area: {left: number, top: number, width: number, height: number, scale: number, draw: (ctx: CanvasRenderingContext2D) => void}) =>
 *   {left: number, top: number, width: number, height: number, pixelWidth: number, pixelHeight: number, alpha: Uint8Array}}
 */
function createAlphaRasterizer() {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('The browser could not create a drawing surface.');
  return ({ left, top, width, height, scale, draw }) => {
    canvas.width = Math.max(1, Math.ceil(width * scale)); // resizing also clears the canvas
    canvas.height = Math.max(1, Math.ceil(height * scale));
    ctx.setTransform(scale, 0, 0, scale, -left * scale, -top * scale);
    draw(ctx);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    return {
      left, top, width: canvas.width / scale, height: canvas.height / scale,
      pixelWidth: canvas.width, pixelHeight: canvas.height, alpha: extractAlphaChannel(pixels),
    };
  };
}

/**
 * Embeds an alpha raster as a one-colour layer and draws it where it was rasterised.
 * @param {ReturnType<typeof createPdfPainter>} painter
 * @param {string} key Unique name of the layer.
 * @param {string} colorHex
 * @param {ReturnType<ReturnType<typeof createAlphaRasterizer>>} raster
 */
async function addTextLayer(painter, key, colorHex, raster) {
  const { bytes, filter } = await deflateBytes(raster.alpha);
  const name = painter.registerImage(key, {
    kind: 'mask', width: raster.pixelWidth, height: raster.pixelHeight, colorHex, maskBytes: bytes, maskFilter: filter,
  });
  painter.drawImage(name, raster.left, raster.top, raster.width, raster.height);
}

/**
 * Adds the text of one box as a sharp, high-resolution layer in the text colour.
 * @param {ReturnType<typeof createPdfPainter>} painter
 * @param {ReturnType<typeof createAlphaRasterizer>} rasterize
 * @param {ExportScene} scene
 * @param {{nodeId: string, quality: string, pageScale: number}} request
 */
async function paintNodeTextVector(painter, rasterize, scene, { nodeId, quality, pageScale }) {
  const { map, boxes, fontFamily, captions } = scene;
  const node = map.nodes[nodeId];
  if (getNodeFullText(node, captions[nodeId]).trim() === '') return;
  const box = boxes[nodeId];
  const area = {
    left: box.x - box.width / 2 - TEXT_LAYER_PADDING,
    top: box.y - box.height / 2 - TEXT_LAYER_PADDING,
    width: box.width + TEXT_LAYER_PADDING * 2,
    height: box.height + TEXT_LAYER_PADDING * 2,
  };
  const isTable = scene.tableIds.has(nodeId);
  const raster = rasterize({
    ...area,
    scale: computeTextRasterScale({ pageScale, quality, width: area.width, height: area.height }),
    draw: (ctx) => drawNodeText(ctx, map, nodeId, box, fontFamily, captions[nodeId], isTable),
  });
  const color = getNodeTextColor(node, getNodeLevel(map, nodeId), isTable);
  await addTextLayer(painter, `text:${nodeId}`, color, raster);
}

/**
 * Adds the credit line at the bottom of the page as a sharp text layer.
 * @param {ReturnType<typeof createPdfPainter>} painter
 * @param {ReturnType<typeof createAlphaRasterizer>} rasterize
 * @param {ExportScene} scene
 * @param {{quality: string, pageScale: number}} request
 */
async function paintWatermarkVector(painter, rasterize, scene, { quality, pageScale }) {
  const { contentWidth, contentHeight, watermark, fontFamily } = scene;
  const area = { left: 0, top: contentHeight - watermark.areaHeight, width: contentWidth, height: watermark.areaHeight };
  const raster = rasterize({
    ...area,
    scale: computeTextRasterScale({ pageScale, quality, width: area.width, height: area.height }),
    draw: (ctx) => drawWatermark(ctx, contentWidth, contentHeight, watermark.fontSize, fontFamily),
  });
  await addTextLayer(painter, 'watermark', WATERMARK.COLOR, raster);
}

/**
 * Renders the full map to a one-page A4 PDF. Boxes, lines and pictures are true vector / original data,
 * so they stay sharp at any zoom; text is a high-resolution layer (Arabic joins correctly) whose
 * sharpness follows the chosen quality.
 * @param {ExportOptions} options
 * @param {string} [quality] 'medium' or 'high'.
 * @returns {Promise<Blob>}
 */
async function exportMapAsVectorPdf(options, quality = DEFAULT_EXPORT_QUALITY) {
  const scene = await prepareExportScene(options);
  const layout = computePageLayout(scene.contentWidth, scene.contentHeight);
  const painter = createPdfPainter({ layout, contentWidth: scene.contentWidth });
  const pageScale = layout.imageWidth / scene.contentWidth;
  const rasterize = createAlphaRasterizer();
  const textRequest = { quality: normalizeExportQuality(quality), pageScale };

  painter.fillPage(getBackgroundOption(scene.map).light);
  await paintWatermarkVector(painter, rasterize, scene, textRequest);
  painter.setOffset(EXPORT.PADDING - scene.bounds.minX, EXPORT.PADDING - scene.bounds.minY);
  paintConnectorsVector(painter, scene);
  for (const nodeId of Object.keys(scene.map.nodes)) {
    paintNodeBoxVector(painter, scene, nodeId);
    paintNodePictureVector(painter, scene, nodeId);
    await paintNodeTextVector(painter, rasterize, scene, { nodeId, ...textRequest });
  }

  const content = await deflateBytes(painter.getContentBytes());
  const pdfBytes = buildVectorPdfDocument({
    layout, content: content.bytes, contentFilter: content.filter, images: painter.getImages(),
  });
  return new Blob([pdfBytes], { type: PDF_MIME_TYPE });
}

/**
 * Renders the full map to a PNG image (lossless, sharp text).
 * @param {ExportOptions} options
 * @param {string} [quality] 'medium' (2 pixels per unit) or 'high' (4 pixels per unit).
 * @returns {Promise<Blob>}
 */
async function exportMapAsImage(options, quality = DEFAULT_EXPORT_QUALITY) {
  const { pngPixelRatio } = EXPORT_QUALITY[normalizeExportQuality(quality)];
  const { canvas } = await renderMapToCanvas(options, pngPixelRatio);
  return canvasToBlob(canvas, PNG_MIME_TYPE);
}

/**
 * Starts a browser download for a Blob.
 * @param {Blob} blob
 * @param {string} fileName
 */
function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
}

/* ################################################################
   3. PAGE
   ################################################################ */

/* ============================================================
   MINDMAP PAGE
   ------------------------------------------------------------
   Wires the page together:
     - route guard (signed-in users only, like games.html)
     - load / autosave the user's maps (mindmap-store.js)
     - the bottom task bar (add branch / add side branch / delete)
     - the floating "my maps" window and the delete confirmation
     - PDF export
   Heavy lifting lives in mindmap-core.js (rules), mindmap-canvas.js
   (drawing and gestures) and mindmap-export.js (PDF).
   ============================================================ */

/**
 * @typedef {import('./mindmap-core.js').MindMap} MindMap
 * @typedef {import('./mindmap-store.js').Workspace} Workspace
 */

const SIGNED_OUT_REDIRECT_URL = 'index.html';
const AUTOSAVE_DELAY_MS = 500;
const ROOT_LEVEL = 0;
const ARABIC_FEW_MIN = 3;
const ARABIC_FEW_MAX = 10;


/** Accessible names of the canvas background colours (keys come from BACKGROUND_OPTIONS). */
const BACKGROUND_NAMES = Object.freeze({
  en: { default: 'Default', cream: 'Cream', mint: 'Mint', sky: 'Sky', lavender: 'Lavender', rose: 'Rose', sand: 'Sand' },
  ar: { default: 'الافتراضي', cream: 'كريمي', mint: 'نعناعي', sky: 'سماوي', lavender: 'لافندر', rose: 'وردي', sand: 'رملي' },
});

/* ---------------- Dynamic text (static text lives in the HTML via data-en / data-ar) ---------------- */

const MESSAGES = {
  en: {
    untitledMap: 'Untitled map',
    rootPlaceholder: 'Main title',
    branchPlaceholder: 'Branch',
    nodeCount: (count) => `${count} node${count === 1 ? '' : 's'}`,
    deleteMap: 'Delete map',
    guideAdded: 'A feature guide map was added to “My maps”',
    toolsLabel: 'Mind map tools',
    siblingNeedsBranch: 'Select a branch first to add a side branch next to it',
    rootCannotBeDeleted: 'The main title cannot be deleted',
    nodeLimitReached: `This map reached the limit of ${LIMITS.MAX_NODES_PER_MAP} boxes`,
    mapLimitReached: `You can keep up to ${LIMITS.MAX_MAPS} maps — delete one to add another`,
    saveFailed: 'Could not save your maps on this device',
    exportDone: 'Map exported',
    exportFailed: 'Could not export the map. Please try again.',
    deleteBranchTitle: 'Delete this branch?',
    deleteBranchBody: (count) => (count
      ? `This branch and its ${count} sub-branch${count === 1 ? '' : 'es'} will be permanently deleted.`
      : 'This branch will be permanently deleted.'),
    deleteMapTitle: 'Delete this map?',
    deleteMapBody: (title) => `"${title}" will be permanently deleted. This cannot be undone.`,
    colorOption: (number) => `Color ${number}`,
    imageInvalid: 'Please choose an image file',
    imageTooBig: 'This image file is too large',
    imageLimit: `A map can hold up to ${IMAGE_LIMITS.MAX_PER_MAP} images`,
    imageFailed: 'Could not add this image. Try a smaller one.',
    mapSectionLimit: 'Too many separate maps on this canvas',
    sharedPickHint: (count) => `Tap the branches that share the element (${count} selected, 2 or more)`,
    sharedOnlyBranches: 'Choose branches, not a title or a shared element',
    sharedCaption: (names) => `Shared by: ${names}`,
    branchCopied: 'Branch copied — select a box and press Paste',
    pasteFailed: 'Could not paste here (the map may be full)',
    backgroundName: (key) => BACKGROUND_NAMES.en[key] ?? key,
  },
  ar: {
    untitledMap: 'خريطة بلا عنوان',
    rootPlaceholder: 'العنوان الرئيسي',
    branchPlaceholder: 'فرع',
    nodeCount: (count) => {
      if (count === 1) return 'عقدة واحدة';
      if (count === 2) return 'عقدتان';
      return `${count} ${count >= ARABIC_FEW_MIN && count <= ARABIC_FEW_MAX ? 'عقد' : 'عقدة'}`;
    },
    deleteMap: 'مسح الخريطة',
    guideAdded: 'أضفنا خريطة تشرح المميزات داخل «خرائطي»',
    toolsLabel: 'أدوات الخريطة الذهنية',
    siblingNeedsBranch: 'اختر فرعاً أولاً لإضافة فرع جانبي بجواره',
    rootCannotBeDeleted: 'لا يمكن مسح العنوان الرئيسي',
    nodeLimitReached: `وصلت الخريطة إلى الحد الأقصى (${LIMITS.MAX_NODES_PER_MAP} مستطيل)`,
    mapLimitReached: `يمكنك الاحتفاظ بـ ${LIMITS.MAX_MAPS} خريطة كحد أقصى — امسح واحدة لإضافة غيرها`,
    saveFailed: 'تعذّر حفظ خرائطك على هذا الجهاز',
    exportDone: 'تم تصدير الخريطة',
    exportFailed: 'تعذّر تصدير الخريطة. حاول مرة أخرى.',
    deleteBranchTitle: 'مسح هذا الفرع؟',
    deleteBranchBody: (count) => (count
      ? `سيتم مسح هذا الفرع و${count} فرع بداخله نهائياً.`
      : 'سيتم مسح هذا الفرع نهائياً.'),
    deleteMapTitle: 'مسح هذه الخريطة؟',
    deleteMapBody: (title) => `ستُحذف خريطة "${title}" نهائياً، ولا يمكن التراجع عن هذا الإجراء.`,
    colorOption: (number) => `اللون ${number}`,
    imageInvalid: 'اختر ملف صورة من فضلك',
    imageTooBig: 'ملف الصورة كبير جداً',
    imageLimit: `يمكن إضافة ${IMAGE_LIMITS.MAX_PER_MAP} صورة كحد أقصى في الخريطة`,
    imageFailed: 'تعذّرت إضافة الصورة. جرّب صورة أصغر.',
    mapSectionLimit: 'عدد الخرائط المنفصلة على اللوحة وصل للحد الأقصى',
    sharedPickHint: (count) => `اضغط على الفروع المشتركة في العنصر (المحدد ${count}، والمطلوب ٢ على الأقل)`,
    sharedOnlyBranches: 'اختر فروعاً، لا عنواناً رئيسياً ولا عنصراً مشتركاً',
    sharedCaption: (names) => `مشترك بين: ${names}`,
    branchCopied: 'تم نسخ الفرع — حدد عنصراً ثم اضغط لصق',
    pasteFailed: 'تعذّر اللصق هنا (قد تكون الخريطة ممتلئة)',
    backgroundName: (key) => BACKGROUND_NAMES.ar[key] ?? key,
  },
};

/**
 * @param {keyof typeof MESSAGES['en']} key
 * @param {...unknown} args
 * @returns {string}
 */
function translate(key, ...args) {
  const entry = MESSAGES[currentLang]?.[key] ?? MESSAGES.en[key];
  return typeof entry === 'function' ? entry(...args) : entry;
}

/* ---------------- DOM references ---------------- */

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
function requireElement(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing required element #${id} in mindmap.html`);
  return element;
}

const dom = {
  page: requireElement('mindmapPage'),
  title: requireElement('mmTitle'),
  viewport: requireElement('mmViewport'),
  world: requireElement('mmWorld'),
  links: /** @type {SVGSVGElement} */ (/** @type {unknown} */ (requireElement('mmLinks'))),
  dock: requireElement('mmDock'),
  dockShell: requireElement('mmDockShell'),
  dockArrowLeft: requireElement('mmDockArrowLeft'),
  dockArrowRight: requireElement('mmDockArrowRight'),
  addChildBtn: /** @type {HTMLButtonElement} */ (requireElement('mmAddChildBtn')),
  addSiblingBtn: /** @type {HTMLButtonElement} */ (requireElement('mmAddSiblingBtn')),
  deleteBtn: /** @type {HTMLButtonElement} */ (requireElement('mmDeleteBtn')),
  exportBtn: /** @type {HTMLButtonElement} */ (requireElement('mmExportBtn')),
  exportMenu: requireElement('mmExportMenu'),
  mapsBtn: requireElement('mmMapsBtn'),
  panel: requireElement('mmMapsPanel'),
  mapList: requireElement('mmMapList'),
  newMapBtn: requireElement('mmNewMapBtn'),
  closePanelBtn: requireElement('mmClosePanelBtn'),
  confirmBackdrop: requireElement('mmConfirmBackdrop'),
  confirmTitle: requireElement('mmConfirmTitle'),
  confirmBody: requireElement('mmConfirmBody'),
  confirmOkBtn: requireElement('mmConfirmOkBtn'),
  confirmCancelBtn: requireElement('mmConfirmCancelBtn'),
  confirmCloseBtn: requireElement('mmConfirmCloseBtn'),
  colorBtn: /** @type {HTMLButtonElement} */ (requireElement('mmColorBtn')),
  undoBtn: /** @type {HTMLButtonElement} */ (requireElement('mmUndoBtn')),
  redoBtn: /** @type {HTMLButtonElement} */ (requireElement('mmRedoBtn')),
  imageBtn: /** @type {HTMLButtonElement} */ (requireElement('mmImageBtn')),
  imagePopover: requireElement('mmImagePopover'),
  imagePickBtn: /** @type {HTMLButtonElement} */ (requireElement('mmImagePickBtn')),
  imageInput: /** @type {HTMLInputElement} */ (requireElement('mmImageInput')),
  imageSize: /** @type {HTMLInputElement} */ (requireElement('mmImageSize')),
  imageSizeValue: requireElement('mmImageSizeValue'),
  imageRemoveBtn: /** @type {HTMLButtonElement} */ (requireElement('mmImageRemoveBtn')),
  mapStyleBtn: requireElement('mmMapStyleBtn'),
  mapStylePopover: requireElement('mmMapStylePopover'),
  backgroundPopover: requireElement('mmBackgroundPopover'),
  backgroundSwatches: requireElement('mmBackgroundSwatches'),
  linesPopover: requireElement('mmLinesPopover'),
  linesOptions: requireElement('mmLinesOptions'),
  colorPopover: requireElement('mmColorPopover'),
  directionPopover: requireElement('mmDirectionPopover'),
  shapePopover: requireElement('mmShapePopover'),
  swatchGrid: requireElement('mmSwatches'),
  transparentBtn: /** @type {HTMLButtonElement} */ (requireElement('mmTransparentBtn')),
  directionOptions: requireElement('mmDirectionOptions'),
  shapeOptions: requireElement('mmShapeOptions'),
  fillBtn: /** @type {HTMLButtonElement} */ (requireElement('mmFillBtn')),
  mathBtn: /** @type {HTMLButtonElement} */ (requireElement('mmMathBtn')),
  mathPopover: requireElement('mmMathPopover'),
  greekGrid: requireElement('mmGreekGrid'),
  symbolGrid: requireElement('mmSymbolGrid'),
  fractionNum: /** @type {HTMLInputElement} */ (requireElement('mmFractionNum')),
  fractionDen: /** @type {HTMLInputElement} */ (requireElement('mmFractionDen')),
  fractionPreview: requireElement('mmFractionPreview'),
  fractionInsertBtn: /** @type {HTMLButtonElement} */ (requireElement('mmFractionInsertBtn')),
};

/**
 * Floating panels that open just above the task bar. The whole-map settings (direction, shape,
 * background, lines) are reached through the single "Map style" button and its menu.
 */
const popovers = Object.freeze({
  color: { button: dom.colorBtn, panel: dom.colorPopover },
  image: { button: dom.imageBtn, panel: dom.imagePopover },
  mapStyle: { button: dom.mapStyleBtn, panel: dom.mapStylePopover },
  direction: { button: dom.mapStyleBtn, panel: dom.directionPopover },
  shape: { button: dom.mapStyleBtn, panel: dom.shapePopover },
  background: { button: dom.mapStyleBtn, panel: dom.backgroundPopover },
  lines: { button: dom.mapStyleBtn, panel: dom.linesPopover },
  view: { button: dom.mapStyleBtn, panel: requireElement('mmViewPopover') },
  math: { button: dom.mathBtn, panel: dom.mathPopover },
});

/* ---------------- State ---------------- */

/** @type {{userId: string, workspace: Workspace, selectedId: string | null, canvas: MindMapCanvas | null, pendingConfirm: (() => void) | null, saveTimer: number, saveWarningShown: boolean, histories: Map<string, {states: string[], index: number}>}} */
const state = {
  userId: '',
  workspace: { maps: [], activeMapId: '' },
  selectedId: null,
  canvas: null,
  pendingConfirm: null,
  saveTimer: 0,
  saveWarningShown: false,
  histories: new Map(),
  /** Chosen in the export menu: 'medium' or 'high'. */
  exportQuality: DEFAULT_EXPORT_QUALITY,
  /** @type {ReturnType<typeof createMapTools> | null} */
  tools: null,
  /** @type {(() => void) | null} */
  refreshDockHints: null,
};

/** @returns {MindMap} */
function getActiveMap() {
  const map = state.workspace.maps.find((candidate) => candidate.id === state.workspace.activeMapId);
  if (!map) throw new Error('No active mind map is selected.');
  return map;
}

/** @returns {Storage | null} localStorage, or null when the browser blocks it. */
function getBrowserStorage() {
  try {
    return window.localStorage;
  } catch (error) {
    log.error('Browser storage is blocked.', error);
    return null;
  }
}

/* ---------------- Saving ---------------- */

/** Saves soon (batches rapid edits such as typing or panning). */
function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = window.setTimeout(flushSave, AUTOSAVE_DELAY_MS);
}

/** Saves right now. */
function flushSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = 0;
  if (!state.userId) return;
  const result = saveWorkspace(getBrowserStorage(), state.userId, state.workspace);
  if (!result.ok && !state.saveWarningShown) {
    state.saveWarningShown = true;
    showToast(translate('saveFailed'));
  }
}

/* ---------------- Colours and box sizes shared with CSS ---------------- */

/** Pushes the branch palette (for the current light / dark theme) and node box sizes into CSS variables. */
function applyDesignVariables() {
  getActivePalette().forEach((color, index) => dom.page.style.setProperty(`--mm-c${index}`, color));
  dom.page.style.setProperty('--mm-pad-x', `${NODE_BOX.PADDING_X}px`);
  dom.page.style.setProperty('--mm-pad-y', `${NODE_BOX.PADDING_Y}px`);
  dom.page.style.setProperty('--mm-border', `${NODE_BOX.BORDER}px`);
  dom.page.style.setProperty('--mm-line-height', String(NODE_BOX.LINE_HEIGHT));
  dom.page.style.setProperty('--mm-image-gap', `${NODE_BOX.IMAGE_GAP}px`);
  dom.page.style.setProperty('--mm-image-radius', `${NODE_BOX.IMAGE_RADIUS}px`);
  dom.page.style.setProperty('--mm-skew', `-${NODE_BOX.PARALLELOGRAM_SKEW_DEGREES}deg`);
  applyMapBackground();
  refreshBackgroundSwatches();
  state.canvas?.render(); // text on filled boxes depends on the theme colours
}

/** @returns {boolean} */
function isDarkTheme() {
  return document.body.getAttribute('data-theme') === 'dark';
}

/**
 * Screen colour of a background option for the current theme; null keeps the site's own page colour.
 * @param {{key: string, light: string, dark: string | null}} option
 * @returns {string | null}
 */
function getScreenBackground(option) {
  if (option.key === BACKGROUND_OPTIONS[0].key) return null;
  return isDarkTheme() ? option.dark : option.light;
}

/** Paints the canvas with the active map's background colour. */
function applyMapBackground() {
  const hasMap = state.workspace.maps.some((candidate) => candidate.id === state.workspace.activeMapId);
  const color = hasMap ? getScreenBackground(getBackgroundOption(getActiveMap())) : null;
  dom.viewport.style.backgroundColor = color ?? '';
}

/* ---------------- Rendering of page chrome ---------------- */

/** Page title = the map's main title (stripped of rich fraction tokens). */
function updateTitle() {
  dom.title.textContent = getPlainText(getMapTitle(getActiveMap(), translate('untitledMap')));
}

/** Enables or disables the task-bar buttons for the current selection. */
function updateDock() {
  const map = getActiveMap();
  const hasSelection = state.selectedId !== null && state.selectedId in map.nodes;
  const isAnyRoot = hasSelection && map.nodes[state.selectedId].parentId === null;
  const isFirstRoot = hasSelection && state.selectedId === map.rootId;
  dom.addChildBtn.disabled = !hasSelection;
  dom.addSiblingBtn.disabled = !hasSelection || isAnyRoot;
  dom.deleteBtn.disabled = !hasSelection || isFirstRoot;
  dom.colorBtn.disabled = !hasSelection;
  dom.imageBtn.disabled = !hasSelection;
  updateHistoryButtons();
  dom.mathBtn.disabled = !hasSelection;
  updateToolStates(map, hasSelection ? map.nodes[state.selectedId] : null);
  state.tools?.update();
}

/* ---------------- Style tools (colour / direction / shape) ---------------- */

/**
 * Marks the option button whose data value equals the active value.
 * @param {HTMLElement} container
 * @param {string} datasetKey
 * @param {string} activeValue
 */
function markPressedOption(container, datasetKey, activeValue) {
  container.querySelectorAll('button').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset[datasetKey] === activeValue));
  });
}

/**
 * Syncs the pressed / disabled state of every style control with the map and the selection.
 * @param {MindMap} map
 * @param {import('./mindmap-core.js').MindNode | null} selectedNode
 */
function updateToolStates(map, selectedNode) {
  dom.swatchGrid.querySelectorAll('.mm-swatch').forEach((swatch) => {
    const isActive = selectedNode !== null && Number(swatch.dataset.colorIndex) === selectedNode.colorIndex;
    swatch.setAttribute('aria-pressed', String(isActive));
    swatch.disabled = selectedNode === null;
  });
  dom.transparentBtn.setAttribute('aria-pressed', String(selectedNode?.transparent === true));
  dom.transparentBtn.disabled = selectedNode === null;
  dom.fillBtn.setAttribute('aria-pressed', String(selectedNode !== null && isNodeFilled(selectedNode)));
  dom.fillBtn.disabled = selectedNode === null;
  markPressedOption(dom.directionOptions, 'direction', getDirection(map));
  markPressedOption(dom.shapeOptions, 'shape', getShape(map));
  const image = selectedNode?.image ?? null;
  dom.imagePickBtn.disabled = selectedNode === null;
  dom.imageSize.disabled = image === null;
  dom.imageRemoveBtn.disabled = image === null;
  if (image) {
    dom.imageSize.value = String(image.width);
    dom.imageSizeValue.textContent = `${image.width}px`;
  } else {
    dom.imageSizeValue.textContent = '—';
  }
  markPressedOption(dom.linesOptions, 'lines', getLineStyle(map));
  markPressedOption(dom.backgroundSwatches, 'background', getBackgroundOption(map).key);
}

/** Creates the colour buttons once (colours come from the --mm-cN variables, so dark mode works). */
function buildSwatches() {
  const swatches = Array.from({ length: BRANCH_COLOR_COUNT }, (_, index) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'mm-swatch';
    swatch.dataset.colorIndex = String(index);
    swatch.style.setProperty('--swatch', `var(--mm-c${index})`);
    swatch.setAttribute('aria-pressed', 'false');
    return swatch;
  });
  dom.swatchGrid.replaceChildren(...swatches);
}

/** Creates the background colour buttons once. */
function buildBackgroundSwatches() {
  const swatches = BACKGROUND_OPTIONS.map((option) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'mm-swatch mm-bg-swatch';
    swatch.dataset.background = option.key;
    swatch.setAttribute('aria-pressed', 'false');
    return swatch;
  });
  dom.backgroundSwatches.replaceChildren(...swatches);
}

/** Sets the colour (theme dependent) and translated name of every background button. */
function refreshBackgroundSwatches() {
  dom.backgroundSwatches.querySelectorAll('.mm-bg-swatch').forEach((swatch) => {
    const option = BACKGROUND_OPTIONS.find((candidate) => candidate.key === swatch.dataset.background);
    if (!option) return;
    swatch.style.setProperty('--swatch', getScreenBackground(option) ?? 'var(--background)');
    const label = translate('backgroundName', option.key);
    swatch.title = label;
    swatch.setAttribute('aria-label', label);
  });
}

/** Re-translates the colour buttons' accessible names. */
function refreshSwatchLabels() {
  dom.swatchGrid.querySelectorAll('.mm-swatch').forEach((swatch) => {
    const label = translate('colorOption', Number(swatch.dataset.colorIndex) + 1);
    swatch.title = label;
    swatch.setAttribute('aria-label', label);
  });
}

/** Icon-only task-bar buttons (small screens) need their tooltip as an accessible name. */
function syncDockButtonLabels() {
  document.querySelectorAll('.mm-dock-btn[title], .mm-dock-arrow[title], .mm-float-btn[title]').forEach((button) => {
    button.setAttribute('aria-label', button.getAttribute('title'));
  });
}

/** @param {string | null} [exceptKey] Popover to leave open. */
function closePopovers(exceptKey = null) {
  for (const [key, { button, panel }] of Object.entries(popovers)) {
    if (key === exceptKey) continue;
    panel.classList.add('hidden');
    button.setAttribute('aria-expanded', 'false');
  }
}

/** @param {keyof typeof popovers} key */
function togglePopover(key) {
  const { button, panel } = popovers[key];
  const shouldOpen = panel.classList.contains('hidden');
  closePopovers();
  if (!shouldOpen) return;
  closePanel();
  closeExportMenu();
  panel.classList.remove('hidden');
  button.setAttribute('aria-expanded', 'true');
  button.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
}

/** @param {EventTarget | null} target @returns {boolean} */
function isInsidePopover(target) {
  if (!(target instanceof Node)) return false;
  return Object.values(popovers).some(({ button, panel }) => panel.contains(target) || button.contains(target));
}

/**
 * Runs a style change, then redraws, saves and (optionally) re-centres the whole map.
 * @param {() => boolean} applyChange Returns false when nothing changed.
 * @param {{refit?: boolean}} [options]
 */
function applyStyleChange(applyChange, { refit = false } = {}) {
  commitHistory(); // keeps text typed so far as its own undo step
  if (!applyChange()) return;
  state.canvas.render();
  if (refit) state.canvas.fitToContent();
  commitHistory();
  refreshChrome();
  scheduleSave();
}

/* ---------------- Undo / redo ---------------- */

const HISTORY_LIMIT = 100;

/**
 * @param {MindMap} map
 * @returns {{states: string[], index: number}} The map's undo history (created with its current state).
 */
function getHistory(map) {
  let history = state.histories.get(map.id);
  if (!history) {
    history = { states: [serializeMapState(map)], index: 0 };
    state.histories.set(map.id, history);
  }
  return history;
}

/** Records the active map's current state as a new undo step (does nothing when nothing changed). */
function commitHistory() {
  const map = getActiveMap();
  const history = getHistory(map);
  const current = serializeMapState(map);
  if (current === history.states[history.index]) return;
  history.states.splice(history.index + 1);
  history.states.push(current);
  if (history.states.length > HISTORY_LIMIT) history.states.shift();
  history.index = history.states.length - 1;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const history = getHistory(getActiveMap());
  dom.undoBtn.disabled = history.index === 0;
  dom.redoBtn.disabled = history.index >= history.states.length - 1;
}

/** Moves one step back (-1) or forward (+1) in the active map's history. @param {-1 | 1} step */
function stepHistory(step) {
  const active = document.activeElement;
  if (active instanceof HTMLElement && dom.world.contains(active)) active.blur(); // also records typed text
  commitHistory();

  const map = getActiveMap();
  const history = getHistory(map);
  const target = history.index + step;
  if (target < 0 || target >= history.states.length) return;
  history.index = target;
  restoreMapState(map, history.states[target]);

  state.canvas.render();
  applyMapBackground();
  selectNode(state.selectedId in map.nodes ? state.selectedId : map.rootId);
  refreshChrome();
  scheduleSave();
}

/** @param {KeyboardEvent} event Ctrl / Cmd + Z, Shift + Z or Y — only while not typing in a box or field. */
function handleHistoryShortcut(event) {
  const isShortcut = (event.ctrlKey || event.metaKey) && !event.altKey;
  const key = event.key.toLowerCase();
  if (!isShortcut || (key !== 'z' && key !== 'y')) return;
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement)) return;
  event.preventDefault();
  stepHistory(key === 'y' || event.shiftKey ? 1 : -1);
}

/* ---------------- Pictures in boxes ---------------- */

const IMAGE_PREPARATION = Object.freeze({
  MAX_SOURCE_BYTES: 15 * 1024 * 1024,
  MAX_SIDE_PX: 720,
  JPEG_QUALITIES: Object.freeze([0.8, 0.65, 0.5, 0.4]),
  BACKDROP_COLOR: '#ffffff',
});

/**
 * Shrinks a picture to a small JPEG (transparent areas become white) that fits the storage limit.
 * @param {File} file
 * @returns {Promise<{dataUrl: string, ratio: number}>}
 */
async function prepareImage(file) {
  const objectUrl = URL.createObjectURL(file);
  try {
    const source = new Image();
    source.src = objectUrl;
    await source.decode();
    if (!source.naturalWidth || !source.naturalHeight) throw new Error('The image has no size.');

    const scale = Math.min(1, IMAGE_PREPARATION.MAX_SIDE_PX / Math.max(source.naturalWidth, source.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The browser could not create a drawing surface.');
    ctx.fillStyle = IMAGE_PREPARATION.BACKDROP_COLOR;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

    for (const quality of IMAGE_PREPARATION.JPEG_QUALITIES) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= IMAGE_LIMITS.MAX_DATA_LENGTH) return { dataUrl, ratio: canvas.height / canvas.width };
    }
    throw new Error('The image is still too large after compression.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Opens the file picker for the selected box. */
function handleImagePick() {
  if (state.selectedId) dom.imageInput.click();
}

/** Adds the chosen file as the selected box's picture. */
async function handleImageChosen() {
  const file = dom.imageInput.files?.[0];
  dom.imageInput.value = '';
  const nodeId = state.selectedId;
  if (!file || !nodeId) return;

  const map = getActiveMap();
  if (!file.type.startsWith('image/')) return showToast(translate('imageInvalid'));
  if (file.size > IMAGE_PREPARATION.MAX_SOURCE_BYTES) return showToast(translate('imageTooBig'));
  if (!map.nodes[nodeId]?.image && !canAddImage(map)) return showToast(translate('imageLimit'));

  try {
    const picture = await prepareImage(file);
    if (getActiveMap() !== map || !(nodeId in map.nodes)) return; // the user moved on while it was loading
    commitHistory();
    if (!setNodeImage(map, nodeId, picture)) throw new Error('The picture was rejected by the map.');
    state.canvas.render();
    state.canvas.revealNode(nodeId);
    commitHistory();
    refreshChrome();
    scheduleSave();
  } catch (error) {
    log.error('The picture could not be added.', error);
    showToast(translate('imageFailed'));
  }
}

/** Live size change while the slider moves. */
function handleImageSizeInput() {
  const map = getActiveMap();
  if (!state.selectedId || !setNodeImageWidth(map, state.selectedId, Number(dom.imageSize.value))) return;
  dom.imageSizeValue.textContent = `${map.nodes[state.selectedId].image.width}px`;
  state.canvas.requestRender();
  scheduleSave();
}

function handleImageRemove() {
  const map = getActiveMap();
  if (!state.selectedId) return;
  applyStyleChange(() => removeNodeImage(map, state.selectedId));
}

/** @param {MouseEvent} event */
function handleSwatchClick(event) {
  const swatch = event.target instanceof Element ? event.target.closest('.mm-swatch') : null;
  if (!(swatch instanceof HTMLElement) || !state.selectedId) return;
  const colorIndex = Number(swatch.dataset.colorIndex);
  applyStyleChange(() => setBranchColor(getActiveMap(), state.selectedId, colorIndex));
}

function handleTransparentToggle() {
  const map = getActiveMap();
  const node = state.selectedId ? map.nodes[state.selectedId] : null;
  if (!node) return;
  applyStyleChange(() => setBranchTransparent(map, node.id, node.transparent !== true));
}

/** @param {MouseEvent} event */
function handleDirectionClick(event) {
  const button = event.target instanceof Element ? event.target.closest('button[data-direction]') : null;
  if (!(button instanceof HTMLElement)) return;
  const map = getActiveMap();
  applyStyleChange(() => setMapDirection(map, button.dataset.direction), { refit: true });
  closePopovers();
}

/** @param {MouseEvent} event */
function handleShapeClick(event) {
  const button = event.target instanceof Element ? event.target.closest('button[data-shape]') : null;
  if (!(button instanceof HTMLElement)) return;
  const map = getActiveMap();
  applyStyleChange(() => setMapShape(map, button.dataset.shape));
  closePopovers();
}

/** @param {MouseEvent} event Picks a background colour for the whole map. */
function handleBackgroundClick(event) {
  const swatch = event.target instanceof Element ? event.target.closest('.mm-bg-swatch') : null;
  if (!(swatch instanceof HTMLElement)) return;
  const map = getActiveMap();
  applyStyleChange(() => {
    const isChanged = setMapBackground(map, swatch.dataset.background);
    if (isChanged) applyMapBackground();
    return isChanged;
  });
}

/** @param {MouseEvent} event Picks curved or angled connector lines. */
function handleLinesClick(event) {
  const button = event.target instanceof Element ? event.target.closest('button[data-lines]') : null;
  if (!(button instanceof HTMLElement)) return;
  const map = getActiveMap();
  applyStyleChange(() => setMapLineStyle(map, button.dataset.lines));
  closePopovers();
}

/** @param {MouseEvent} event Opens the panel of the chosen entry in the "Map style" menu. */
function handleMapStyleMenuClick(event) {
  const item = event.target instanceof Element ? event.target.closest('button[data-open-popover]') : null;
  if (!(item instanceof HTMLElement) || !(item.dataset.openPopover in popovers)) return;
  togglePopover(item.dataset.openPopover);
}

function handleFillToggle() {
  const map = getActiveMap();
  const node = state.selectedId ? map.nodes[state.selectedId] : null;
  if (!node) return;
  applyStyleChange(() => setBranchFilled(map, node.id, !isNodeFilled(node)));
}

/* ---------------- Maths helpers (symbols and fractions) ---------------- */

/** Greek letters students meet most often, with their names in both languages. */
const GREEK_LETTERS = Object.freeze([
  { symbol: 'α', en: 'alpha', ar: 'ألفا' }, { symbol: 'β', en: 'beta', ar: 'بيتا' },
  { symbol: 'γ', en: 'gamma', ar: 'غاما' }, { symbol: 'δ', en: 'delta', ar: 'دلتا' },
  { symbol: 'ε', en: 'epsilon', ar: 'إبسيلون' }, { symbol: 'θ', en: 'theta', ar: 'ثيتا' },
  { symbol: 'λ', en: 'lambda', ar: 'لامدا' }, { symbol: 'μ', en: 'mu', ar: 'ميو' },
  { symbol: 'π', en: 'pi', ar: 'باي' }, { symbol: 'ρ', en: 'rho', ar: 'رو' },
  { symbol: 'σ', en: 'sigma', ar: 'سيجما' }, { symbol: 'τ', en: 'tau', ar: 'تاو' },
  { symbol: 'φ', en: 'phi', ar: 'فاي' }, { symbol: 'ψ', en: 'psi', ar: 'بساي' },
  { symbol: 'ω', en: 'omega', ar: 'أوميغا' }, { symbol: 'Δ', en: 'Delta', ar: 'دلتا (كبيرة)' },
  { symbol: 'Σ', en: 'Sigma', ar: 'سيجما (كبيرة)' }, { symbol: 'Ω', en: 'Omega', ar: 'أوميغا (كبيرة)' },
]);

/** Common maths symbols (superscripts included, since the box holds plain text). */
const MATH_SYMBOLS = Object.freeze([
  { symbol: '±', en: 'plus-minus' },
  { symbol: '×', en: 'multiplication' },
  { symbol: '÷', en: 'division' },
  { symbol: '=', en: 'equals' },
  { symbol: '≠', en: 'not equal' },
  { symbol: '≈', en: 'approximately equal' },
  { symbol: '≤', en: 'less than or equal' },
  { symbol: '≥', en: 'greater than or equal' },
  { symbol: '<', en: 'less than' },
  { symbol: '>', en: 'greater than' },
  { symbol: '√', en: 'square root' },
  { symbol: '∛', en: 'cube root' },
  { symbol: '∞', en: 'infinity' },
  { symbol: '∑', en: 'summation' },
  { symbol: '∫', en: 'integral' },
  { symbol: '∂', en: 'partial derivative' },
  { symbol: '°', en: 'degree' },
  { symbol: '²', en: 'squared' },
  { symbol: '³', en: 'cubed' },
  { symbol: 'ⁿ', en: 'power n' },
  { symbol: '⁻¹', en: 'inverse' },
  { symbol: '→', en: 'right arrow' },
  { symbol: '⇒', en: 'implies' },
  { symbol: '⇔', en: 'if and only if' },
  { symbol: '∈', en: 'element of' },
  { symbol: '∪', en: 'union' },
  { symbol: '∩', en: 'intersection' },
  { symbol: '⊂', en: 'subset of' },
  { symbol: '∴', en: 'therefore' },
  { symbol: '∵', en: 'because' },
  { symbol: '∠', en: 'angle' },
  { symbol: '⊥', en: 'perpendicular' },
]);

/**
 * Builds one symbol button.
 * @param {string} symbol
 * @param {{en: string, ar: string} | null} names Shown as the tooltip when given.
 * @returns {HTMLButtonElement}
 */
function createSymbolButton(symbol, names) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mm-symbol';
  button.dataset.symbol = symbol;
  button.textContent = symbol;
  if (names) {
    button.dataset.nameEn = names.en;
    button.dataset.nameAr = names.ar;
  }
  return button;
}

/** Creates the symbol buttons once. */
function buildSymbolButtons() {
  dom.greekGrid.replaceChildren(...GREEK_LETTERS.map((letter) => createSymbolButton(letter.symbol, letter)));
  dom.symbolGrid.replaceChildren(...MATH_SYMBOLS.map(({ symbol, en }) => createSymbolButton(symbol, { en, ar: '' })));
}

/** Re-translates the Greek letters' tooltips and gives every symbol an accessible name. */
function refreshSymbolLabels() {
  document.querySelectorAll('.mm-symbol').forEach((button) => {
    const name = currentLang === 'ar' ? button.dataset.nameAr : button.dataset.nameEn;
    const label = name ? `${button.dataset.symbol} — ${name}` : button.dataset.symbol;
    button.title = label;
    button.setAttribute('aria-label', label);
  });
}

/**
 * Adds text to the selected box: at the caret while it is being typed in, otherwise at its end
 * without opening the keyboard.
 * @param {string} text
 */
function insertIntoSelectedNode(text) {
  const nodeId = state.selectedId;
  if (!nodeId) return;
  if (state.canvas.isEditing(nodeId)) {
    state.canvas.insertTextInNode(nodeId, text);
    return;
  }
  const map = getActiveMap();
  commitHistory();
  handleTextChange(nodeId, map.nodes[nodeId].text + text);
  commitHistory();
}

/** @param {MouseEvent} event */
function handleSymbolClick(event) {
  const button = event.target instanceof Element ? event.target.closest('.mm-symbol') : null;
  if (!(button instanceof HTMLElement) || !state.selectedId) return;
  insertIntoSelectedNode(button.dataset.symbol);
}

/** Shows the fraction as it will be inserted and enables the insert button only when it is valid. */
function updateFractionPreview() {
  const fraction = buildFractionText(dom.fractionNum.value, dom.fractionDen.value);
  dom.fractionPreview.textContent = fraction ?? '—';
  dom.fractionInsertBtn.disabled = fraction === null;
}

function handleFractionInsert() {
  const token = buildFractionToken(dom.fractionNum.value, dom.fractionDen.value);
  if (token === null || !state.selectedId) return;
  insertIntoSelectedNode(token);
  dom.fractionNum.value = '';
  dom.fractionDen.value = '';
  updateFractionPreview();
}

/** @param {KeyboardEvent} event Enter inserts the fraction from either field. */
function handleFractionKeydown(event) {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  handleFractionInsert();
}

/** Rebuilds the list inside the floating maps window (text via textContent — never innerHTML). */
function renderMapList() {
  const fragment = document.createDocumentFragment();

  for (const map of state.workspace.maps) {
    const row = document.createElement('li');
    row.className = 'mm-map-row';
    row.classList.toggle('is-active', map.id === state.workspace.activeMapId);

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'mm-map-item';
    openBtn.dataset.action = 'open';
    openBtn.dataset.mapId = map.id;

    const name = document.createElement('span');
    name.className = 'mm-map-name';
    name.setAttribute('dir', 'auto');
    name.textContent = getPlainText(getMapTitle(map, translate('untitledMap')));
    const meta = document.createElement('span');
    meta.className = 'mm-map-meta';
    meta.textContent = translate('nodeCount', countNodes(map));
    openBtn.append(name, meta);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'mm-map-delete';
    deleteBtn.dataset.action = 'delete';
    deleteBtn.dataset.mapId = map.id;
    deleteBtn.setAttribute('aria-label', translate('deleteMap'));
    deleteBtn.title = translate('deleteMap');
    deleteBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>';

    row.append(openBtn, deleteBtn);
    fragment.append(row);
  }
  dom.mapList.replaceChildren(fragment);
}

/** Refreshes things that depend on the map data (title, panel list, buttons). */
function refreshChrome() {
  updateTitle();
  updateDock();
  if (!dom.panel.classList.contains('hidden')) renderMapList();
}

/* ---------------- Selection and editing ---------------- */

/** @param {string} nodeId */
function selectNode(nodeId) {
  state.selectedId = nodeId;
  state.canvas.setSelected(nodeId);
  updateDock();
}

/**
 * First tap on a box only selects it; tapping the selected box again lets you type in it,
 * so the keyboard never pops up while you are just choosing or styling a box.
 * @param {string} nodeId
 */
function handleNodeTap(nodeId) {
  if (state.tools?.handleNodeTap(nodeId)) return;
  const wasSelected = state.selectedId === nodeId;
  selectNode(nodeId);
  if (wasSelected) state.canvas.startEditing(nodeId);
}

/** @param {string} nodeId @param {string} text */
function handleTextChange(nodeId, text) {
  const map = getActiveMap();
  setNodeText(map, nodeId, text);
  state.canvas.requestRender();
  if (nodeId === map.rootId) refreshChrome();
  scheduleSave();
}

/* ---------------- Task bar actions ---------------- */

/**
 * Creates a node with `createNodeFn`, then selects it, scrolls it into view and starts typing in it.
 * @param {(map: MindMap) => string | null} createNodeFn
 * @param {'siblingNeedsBranch' | null} failureMessageKey Toast to show when nothing could be created.
 */
function addNodeAndSelect(createNodeFn, failureMessageKey) {
  const map = getActiveMap();
  if (!canAddNode(map)) {
    showToast(translate('nodeLimitReached'));
    return;
  }
  commitHistory();
  const newId = createNodeFn(map);
  if (!newId) {
    if (failureMessageKey) showToast(translate(failureMessageKey));
    return;
  }
  state.canvas.render();
  selectNode(newId);
  state.canvas.revealNode(newId);
  commitHistory();
  refreshChrome();
  scheduleSave();
  state.canvas.startEditing(newId); // typing continues in the new box without tapping it again
}

function handleAddChild() {
  if (!state.selectedId) return;
  addNodeAndSelect((map) => addChild(map, state.selectedId), null);
}

function handleAddSibling() {
  if (!state.selectedId) return;
  addNodeAndSelect((map) => addSibling(map, state.selectedId), 'siblingNeedsBranch');
}

/** Deletes the selected branch; asks first when it has sub-branches. */
function handleDeleteBranch() {
  const map = getActiveMap();
  const nodeId = state.selectedId;
  if (!nodeId || !(nodeId in map.nodes)) return;
  if (nodeId === map.rootId) {
    showToast(translate('rootCannotBeDeleted'));
    return;
  }
  const descendantCount = getDescendantCount(map, nodeId);
  if (descendantCount === 0) {
    performDeleteBranch(nodeId);
    return;
  }
  openConfirm(translate('deleteBranchTitle'), translate('deleteBranchBody', descendantCount), () => performDeleteBranch(nodeId));
}

/** @param {string} nodeId */
function performDeleteBranch(nodeId) {
  commitHistory();
  const result = removeBranch(getActiveMap(), nodeId);
  if (!result) return;
  state.canvas.render();
  selectNode(result.selectNextId);
  commitHistory();
  refreshChrome();
  scheduleSave();
}

/**
 * Press and hold on an empty spot: starts another, separate map on the same canvas, centred there.
 * @param {{x: number, y: number}} point World coordinates of the press.
 */
function handleStartMapHere({ x, y }) {
  const map = getActiveMap();
  if (!canAddNode(map)) {
    showToast(translate('nodeLimitReached'));
    return;
  }
  commitHistory();
  const rootId = addRoot(map, x, y);
  if (!rootId) {
    showToast(translate('mapSectionLimit'));
    return;
  }
  state.canvas.render();
  selectNode(rootId);
  commitHistory();
  refreshChrome();
  scheduleSave();
}

/* ---------------- Maps (several at once) ---------------- */

/** Shows a map on the canvas. @param {string} mapId */
function openMap(mapId) {
  state.tools?.cancelPicking();
  state.workspace.activeMapId = mapId;
  const map = getActiveMap();
  getHistory(map);
  state.canvas.setMap(map);
  applyMapBackground();
  selectNode(map.rootId);
  refreshChrome();
  scheduleSave();
}

function handleNewMap() {
  if (state.workspace.maps.length >= LIMITS.MAX_MAPS) {
    showToast(translate('mapLimitReached'));
    return;
  }
  const map = createMap();
  state.workspace.maps.push(map);
  openMap(map.id);
  closePanel();
}

/** @param {string} mapId */
function requestDeleteMap(mapId) {
  const map = state.workspace.maps.find((candidate) => candidate.id === mapId);
  if (!map) return;
  const title = getPlainText(getMapTitle(map, translate('untitledMap')));
  openConfirm(translate('deleteMapTitle'), translate('deleteMapBody', title), () => performDeleteMap(mapId));
}

/** @param {string} mapId */
function performDeleteMap(mapId) {
  const { workspace } = state;
  const wasActive = workspace.activeMapId === mapId;
  workspace.maps = workspace.maps.filter((map) => map.id !== mapId);
  state.histories.delete(mapId);
  if (workspace.maps.length === 0) workspace.maps.push(createMap());
  if (wasActive) {
    openMap(workspace.maps[0].id);
  } else {
    scheduleSave();
  }
  renderMapList();
}

/* ---------------- Floating maps window ---------------- */

function openPanel() {
  closePopovers();
  closeExportMenu();
  renderMapList();
  dom.panel.classList.remove('hidden');
  dom.mapsBtn.setAttribute('aria-expanded', 'true');
}

function closePanel() {
  dom.panel.classList.add('hidden');
  dom.mapsBtn.setAttribute('aria-expanded', 'false');
}

function togglePanel() {
  if (dom.panel.classList.contains('hidden')) openPanel();
  else closePanel();
}

/** @param {MouseEvent} event */
function handleMapListClick(event) {
  const button = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
  if (!(button instanceof HTMLElement)) return;
  const { action, mapId } = button.dataset;
  if (!mapId) return;
  if (action === 'open') {
    if (mapId !== state.workspace.activeMapId) openMap(mapId);
    closePanel();
  } else if (action === 'delete') {
    requestDeleteMap(mapId);
  }
}

/* ---------------- Confirmation modal ---------------- */

/**
 * @param {string} title
 * @param {string} body
 * @param {() => void} onConfirm
 */
function openConfirm(title, body, onConfirm) {
  dom.confirmTitle.textContent = title;
  dom.confirmBody.textContent = body;
  state.pendingConfirm = onConfirm;
  dom.confirmBackdrop.classList.add('show');
  dom.confirmOkBtn.focus();
}

function closeConfirm() {
  dom.confirmBackdrop.classList.remove('show');
  state.pendingConfirm = null;
}

function acceptConfirm() {
  const action = state.pendingConfirm;
  closeConfirm();
  if (action) action();
}

/* ---------------- PDF export ---------------- */

/** Where the chosen export quality is remembered between visits. */
const EXPORT_QUALITY_STORAGE_KEY = 'moswada-mindmap-export-quality';

/** Export formats offered in the export menu (keys match data-export-format in mindmap.html). */
const EXPORT_FORMATS = Object.freeze({
  pdf: Object.freeze({ build: exportMapAsVectorPdf, extension: 'pdf' }),
  image: Object.freeze({ build: exportMapAsImage, extension: 'png' }),
});

/** @returns {string} The remembered export quality (the default when nothing valid is stored). */
function loadExportQuality() {
  try {
    return normalizeExportQuality(getBrowserStorage()?.getItem(EXPORT_QUALITY_STORAGE_KEY));
  } catch (error) {
    log.error('The saved export quality could not be read.', error);
    return DEFAULT_EXPORT_QUALITY;
  }
}

/** @param {string} quality Remembers the choice for the next export. */
function saveExportQuality(quality) {
  try {
    getBrowserStorage()?.setItem(EXPORT_QUALITY_STORAGE_KEY, quality);
  } catch (error) {
    log.error('The export quality could not be saved.', error);
  }
}

/** Marks the chosen quality button in the export menu. */
function refreshExportQualityButtons() {
  dom.exportMenu.querySelectorAll('button[data-export-quality]').forEach((button) => {
    button.setAttribute('aria-checked', String(button.dataset.exportQuality === state.exportQuality));
  });
}

function closeExportMenu() {
  dom.exportMenu.classList.add('hidden');
  dom.exportBtn.setAttribute('aria-expanded', 'false');
}

function toggleExportMenu() {
  const shouldOpen = dom.exportMenu.classList.contains('hidden');
  closePopovers();
  closePanel();
  if (!shouldOpen) {
    closeExportMenu();
    return;
  }
  dom.exportMenu.classList.remove('hidden');
  dom.exportBtn.setAttribute('aria-expanded', 'true');
}

/** @param {EventTarget | null} target @returns {boolean} */
function isInsideExportMenu(target) {
  return target instanceof Node && (dom.exportMenu.contains(target) || dom.exportBtn.contains(target));
}

/**
 * Choosing a quality keeps the menu open; choosing a format starts the export.
 * @param {MouseEvent} event
 */
function handleExportMenuClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  const qualityButton = target?.closest('button[data-export-quality]');
  if (qualityButton instanceof HTMLElement) {
    state.exportQuality = normalizeExportQuality(qualityButton.dataset.exportQuality);
    saveExportQuality(state.exportQuality);
    refreshExportQualityButtons();
    return;
  }
  const formatButton = target?.closest('button[data-export-format]');
  if (!(formatButton instanceof HTMLElement)) return;
  closeExportMenu();
  handleExport(formatButton.dataset.exportFormat);
}

/** @param {string} formatKey One of the EXPORT_FORMATS keys. */
async function handleExport(formatKey) {
  const format = EXPORT_FORMATS[formatKey];
  if (!format) return;
  const map = getActiveMap();
  dom.exportBtn.disabled = true;
  try {
    if (document.fonts?.ready) await document.fonts.ready;
    state.canvas.render();
    const blob = await format.build({
      map, boxes: state.canvas.getBoxes(), fontFamily: state.canvas.getFontFamily(), getCaption: getSharedCaption,
    }, state.exportQuality);
    downloadBlob(blob, buildExportFileName(getPlainText(getMapTitle(map, translate('untitledMap'))), format.extension));
    showToast(translate('exportDone'));
  } catch (error) {
    log.error('Map export failed.', error);
    showToast(translate('exportFailed'));
  } finally {
    dom.exportBtn.disabled = false;
  }
}

/* ---------------- Language ---------------- */

/** Redraws every piece of text that is generated in JS (static text is handled by shared.js). */
function refreshDynamicText() {
  if (!state.canvas) return;
  dom.dock.closest('nav')?.setAttribute('aria-label', translate('toolsLabel'));
  state.canvas.refreshPlaceholders();
  refreshSwatchLabels();
  refreshSymbolLabels();
  syncDockButtonLabels();
  refreshChrome();
  state.refreshDockHints?.();
}

/* ---------------- Start-up ---------------- */

function bindEvents() {
  dom.addChildBtn.addEventListener('click', handleAddChild);
  dom.addSiblingBtn.addEventListener('click', handleAddSibling);
  dom.deleteBtn.addEventListener('click', handleDeleteBranch);
  dom.exportBtn.addEventListener('click', toggleExportMenu);
  dom.exportMenu.addEventListener('click', handleExportMenuClick);
  state.exportQuality = loadExportQuality();
  refreshExportQualityButtons();
  dom.mapsBtn.addEventListener('click', togglePanel);
  dom.closePanelBtn.addEventListener('click', closePanel);
  dom.newMapBtn.addEventListener('click', handleNewMap);
  dom.mapList.addEventListener('click', handleMapListClick);

  dom.colorBtn.addEventListener('click', () => togglePopover('color'));
  dom.undoBtn.addEventListener('click', () => stepHistory(-1));
  dom.redoBtn.addEventListener('click', () => stepHistory(1));
  dom.imageBtn.addEventListener('click', () => togglePopover('image'));
  dom.imagePickBtn.addEventListener('click', handleImagePick);
  dom.imageInput.addEventListener('change', handleImageChosen);
  dom.imageSize.min = String(IMAGE_LIMITS.MIN_WIDTH);
  dom.imageSize.max = String(IMAGE_LIMITS.MAX_WIDTH);
  dom.imageSize.addEventListener('input', handleImageSizeInput);
  dom.imageSize.addEventListener('change', commitHistory);
  dom.imageRemoveBtn.addEventListener('click', handleImageRemove);
  document.addEventListener('keydown', handleHistoryShortcut);
  dom.mapStyleBtn.addEventListener('click', () => togglePopover('mapStyle'));
  dom.mapStylePopover.addEventListener('click', handleMapStyleMenuClick);
  dom.backgroundSwatches.addEventListener('click', handleBackgroundClick);
  dom.linesOptions.addEventListener('click', handleLinesClick);
  dom.swatchGrid.addEventListener('click', handleSwatchClick);
  dom.transparentBtn.addEventListener('click', handleTransparentToggle);
  dom.directionOptions.addEventListener('click', handleDirectionClick);
  dom.shapeOptions.addEventListener('click', handleShapeClick);
  dom.fillBtn.addEventListener('click', handleFillToggle);
  dom.mathBtn.addEventListener('click', () => togglePopover('math'));
  dom.greekGrid.addEventListener('click', handleSymbolClick);
  dom.symbolGrid.addEventListener('click', handleSymbolClick);
  [dom.fractionNum, dom.fractionDen].forEach((input) => {
    input.addEventListener('input', updateFractionPreview);
    input.addEventListener('keydown', handleFractionKeydown);
  });
  dom.fractionInsertBtn.addEventListener('click', handleFractionInsert);
  // Keep the text caret in the selected box while using the floating style panels.
  Object.values(popovers).forEach(({ panel }) => panel.addEventListener('mousedown', (event) => {
    if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
  }));

  // Keep the keyboard open while using the task bar with a mouse.
  dom.dockShell.addEventListener('mousedown', (event) => event.preventDefault());

  dom.confirmOkBtn.addEventListener('click', acceptConfirm);
  dom.confirmCancelBtn.addEventListener('click', closeConfirm);
  dom.confirmCloseBtn.addEventListener('click', closeConfirm);
  dom.confirmBackdrop.addEventListener('click', (event) => {
    if (event.target === dom.confirmBackdrop) closeConfirm();
  });

  document.addEventListener('pointerdown', (event) => {
    const target = event.target;
    const isInsidePanel = target instanceof Node && (dom.panel.contains(target) || dom.mapsBtn.contains(target));
    if (!isInsidePanel && !dom.confirmBackdrop.classList.contains('show')) closePanel();
    if (!isInsidePopover(target)) closePopovers();
    if (!isInsideExportMenu(target)) closeExportMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (dom.confirmBackdrop.classList.contains('show')) {
      closeConfirm();
    } else {
      closePanel();
      closePopovers();
      closeExportMenu();
    }
  });

  window.addEventListener('pagehide', flushSave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
  });

  // The branch palette differs between light and dark mode.
  new MutationObserver(applyDesignVariables).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  setDynamicTranslationHook(refreshDynamicText);
}

/** @param {string[]} sourceIds @returns {string} "Shared by: A, B" in the page language. */
function getSharedCaption(sourceIds) {
  const { nodes } = getActiveMap();
  const names = sourceIds.map((id) => getPlainText(nodes[id]?.text ?? '').split('\n')[0] || translate('branchPlaceholder'));
  return translate('sharedCaption', names.join(currentLang === 'ar' ? '، ' : ', '));
}

/** Keeps panels and messages above the task bar, whose height changes when it wraps. */
function trackDockHeight() {
  new ResizeObserver(() => dom.page.style.setProperty('--mm-dock-height', `${dom.dockShell.offsetHeight}px`))
    .observe(dom.dockShell);
}

/** Creates the controller for shared boxes, copy / paste and the view type. */
function createTools() {
  return createMapTools({
    getMap: getActiveMap,
    getSelectedId: () => state.selectedId,
    getCanvas: () => state.canvas,
    selectNode,
    applyChange: applyStyleChange,
    translate,
    showToast,
    closeFloating: () => { closePopovers(); closePanel(); closeExportMenu(); },
    refresh: updateDock,
  });
}

/** Starts the page for a signed-in user. @param {string} userId */
function startForUser(userId) {
  state.userId = userId;
  state.workspace = loadWorkspace(getBrowserStorage(), userId);
  const guideResult = addGuideMap(state.workspace, currentLang);
  applyDesignVariables();
  dom.page.classList.remove('hidden'); // show before measuring sizes

  state.canvas = new MindMapCanvas(
    { viewport: dom.viewport, world: dom.world, links: dom.links },
    {
      onNodeTap: handleNodeTap,
      onBackgroundTap: () => {},
      onBackgroundLongPress: handleStartMapHere,
      onTextChange: handleTextChange,
      onViewChange: scheduleSave,
      onEditEnd: () => {
        commitHistory();
        scheduleSave();
      },
      onRootMoveEnd: () => {
        state.canvas.render();
        commitHistory();
        scheduleSave();
      },
      onNodeMove: (nodeId, drop) => {
        applyStyleChange(() => moveNode(getActiveMap(), nodeId, drop));
        state.canvas.render(); // snaps back when nothing changed
        selectNode(nodeId);
      },
      getSharedCaption,
      getPlaceholder: (level) => translate(level === ROOT_LEVEL ? 'rootPlaceholder' : 'branchPlaceholder'),
    },
  );
  buildSwatches();
  buildBackgroundSwatches();
  refreshBackgroundSwatches();
  buildSymbolButtons();
  updateFractionPreview();
  attachSymbolNameTip(dom.mathPopover);
  state.tools = createTools();
  trackDockHeight();
  state.refreshDockHints = attachDockScrollHints({
    scroller: dom.dock, leftArrow: dom.dockArrowLeft, rightArrow: dom.dockArrowRight,
  });
  bindEvents();
  openMap(state.workspace.activeMapId);
  refreshDynamicText();
  if (guideResult === 'added') showToast(translate('guideAdded'));
  log.info(`Mind maps ready (${state.workspace.maps.length} map(s)).`);
}

let hasStarted = false;
onAuthStateChanged(auth, (user) => {
  if (!user) {
    window.location.replace(SIGNED_OUT_REDIRECT_URL);
    return;
  }
  if (hasStarted) return;
  hasStarted = true;
  try {
    startForUser(user.uid);
  } catch (error) {
    log.error('The mind map page failed to start.', error);
    throw error;
  }
});