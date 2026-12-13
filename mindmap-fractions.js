/**
 * Mind map — stacked fraction rendering (DOM + canvas). No libraries.
 *
 * Node text stays plain text; a fraction is stored as the token "⟦numerator|denominator⟧"
 * (see mindmap-core.js). This module turns tokens into a real stacked fraction on screen
 * (numerator, bar, denominator) and draws the same look on the PDF canvas.
 * All text is written with textContent / fillText only — never innerHTML — so it is XSS-safe.
 */
import { parseTextSegments, getPlainText } from './mindmap-core.js';

const FRACTION_CLASS = 'mm-frac';
const NUMERATOR_CLASS = 'mm-frac-num';
const DENOMINATOR_CLASS = 'mm-frac-den';
const ARIA_FRACTION_SEPARATOR = ' / ';

/** Canvas drawing proportions relative to the font size. */
export const CANVAS_FRACTION = Object.freeze({
  PART_SCALE: 0.82,
  PADDING_X_EM: 0.18,
  BAR_THICKNESS_EM: 0.07,
  BAR_RAISE_EM: 0.3,
  GAP_EM: 0.08,
  NUMERATOR_RAISE_EM: 0.2,
});

/**
 * Builds the stacked-fraction element for one fraction.
 * @param {Document} doc
 * @param {string} numerator
 * @param {string} denominator
 * @returns {HTMLSpanElement}
 */
export function createFractionElement(doc, numerator, denominator) {
  const root = doc.createElement('span');
  root.className = FRACTION_CLASS;
  root.setAttribute('role', 'math');
  root.setAttribute('aria-label', `${numerator}${ARIA_FRACTION_SEPARATOR}${denominator}`);
  root.append(createPart(doc, NUMERATOR_CLASS, numerator), createPart(doc, DENOMINATOR_CLASS, denominator));
  return root;
}

/**
 * @param {Document} doc
 * @param {string} className
 * @param {string} text
 * @returns {HTMLSpanElement}
 */
function createPart(doc, className, text) {
  const part = doc.createElement('span');
  part.className = className;
  part.dir = 'auto';
  part.textContent = text;
  return part;
}

/**
 * Fills `container` with the text, showing every fraction token as a stacked fraction.
 * Use it when the box is NOT being edited; while editing show the raw text (textContent).
 * @param {HTMLElement} container
 * @param {string} text
 * @returns {boolean} True when at least one fraction was drawn.
 */
export function renderRichText(container, text) {
  const doc = container.ownerDocument;
  const segments = parseTextSegments(text);
  const nodes = segments.map((segment) => (segment.type === 'text'
    ? doc.createTextNode(segment.value)
    : createFractionElement(doc, segment.numerator, segment.denominator)));
  container.replaceChildren(...nodes);
  return segments.some((segment) => segment.type === 'fraction');
}

/**
 * Measures a word or fraction on a canvas context.
 * @param {CanvasRenderingContext2D} context Font must already be set to the full-size font.
 * @param {import('./mindmap-core.js').LineItem} item
 * @param {number} fontSize
 * @returns {number} Width in canvas pixels.
 */
export function measureLineItem(context, item, fontSize) {
  if (item.type === 'word') return context.measureText(item.value).width;
  const partFont = scaledFont(context, fontSize);
  const original = context.font;
  context.font = partFont;
  const widest = Math.max(context.measureText(item.numerator).width, context.measureText(item.denominator).width);
  context.font = original;
  return widest + fontSize * CANVAS_FRACTION.PADDING_X_EM * 2;
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {number} fontSize
 * @returns {string} The current font with the size swapped for the smaller fraction-part size.
 */
function scaledFont(context, fontSize) {
  const partSize = Math.round(fontSize * CANVAS_FRACTION.PART_SCALE * 10) / 10;
  return context.font.replace(/[\d.]+px/, `${partSize}px`);
}

/**
 * Draws one stacked fraction centred on `centerX`, with its bar at the text's mid-height.
 * @param {CanvasRenderingContext2D} context Text baseline must be 'alphabetic'.
 * @param {{ numerator: string, denominator: string }} fraction
 * @param {number} centerX
 * @param {number} baselineY Baseline of the surrounding text line.
 * @param {number} fontSize
 * @param {number} width Value from measureLineItem (bar length).
 */
export function drawFraction(context, fraction, centerX, baselineY, fontSize, width) {
  const original = context.font;
  const originalAlign = context.textAlign;
  const barY = baselineY - fontSize * CANVAS_FRACTION.BAR_RAISE_EM;
  const gap = fontSize * CANVAS_FRACTION.GAP_EM;
  const thickness = Math.max(1, fontSize * CANVAS_FRACTION.BAR_THICKNESS_EM);

  context.font = scaledFont(context, fontSize);
  context.textAlign = 'center';
  const numeratorRaise = fontSize * CANVAS_FRACTION.NUMERATOR_RAISE_EM;
  context.fillText(fraction.numerator, centerX, barY - gap - thickness / 2 - numeratorRaise);
  context.textBaseline = 'top';
  context.fillText(fraction.denominator, centerX, barY + gap + thickness / 2);
  context.textBaseline = 'alphabetic';
  context.fillRect(centerX - width / 2, barY - thickness / 2, width, thickness);

  context.font = original;
  context.textAlign = originalAlign;
}

export { getPlainText };
