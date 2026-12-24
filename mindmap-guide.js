/**
 * Mind map guide — the ready-made map that explains the section's features.
 * It is added once per account (per browser) as an ordinary map, so the user can
 * edit or delete it like any other. Pure logic: no DOM, no storage.
 */
import {
  LIMITS, addChild, addSharedNode, buildFractionToken, createMap, getRootIds, setNodeText,
} from './mindmap-core.js';

/** @typedef {import('./mindmap-core.js').MindMap} MindMap */
/** @typedef {import('./mindmap-core.js').Workspace} Workspace */
/** @typedef {{ar: string, en: string}} Label */
/** @typedef {'opened' | 'added' | 'skipped'} GuideResult */

/** Zoom the guide opens with, so most of it is visible at first sight. */
const GUIDE_VIEW_SCALE = 0.6;
const FALLBACK_LANGUAGE = 'en';

const EXAMPLE_FRACTION = buildFractionToken('1', '2');

const ROOT_LABEL = {
  ar: 'دليلك للخرائط الذهنية 🧠\nعدّل عليه كما تشاء',
  en: 'Your mind map guide 🧠\nEdit it as you like',
};

/** Main branches of the guide, each with its sub-branches. */
const GUIDE_BRANCHES = Object.freeze([
  {
    title: { ar: '✍️ الكتابة', en: '✍️ Writing' },
    items: [
      { ar: 'اضغط على العنصر لتحديده، ثم اضغط مرة أخرى للكتابة', en: 'Tap a box to select it, tap again to type' },
      { ar: '«إنشاء فرع» يضيف فرعاً تابعاً', en: '“Add branch” adds a child box' },
      { ar: '«إنشاء فرع جانبي» يضيف فرعاً بجانبه', en: '“Add side branch” adds one next to it' },
    ],
  },
  {
    title: { ar: '🧩 الترتيب', en: '🧩 Organising' },
    items: [
      { ar: 'اسحب الفرع لنقله إلى مكان آخر', en: 'Drag a branch to move it' },
      { ar: 'انسخ الفرع والصقه، أو امسحه', en: 'Copy, paste or delete a branch' },
      { ar: 'تراجع وتقدّم إذا أخطأت', en: 'Undo and redo any mistake' },
      { ar: '«مشترك» يربط عنصراً واحداً بعدة فروع', en: '“Shared” links one box to several branches' },
    ],
  },
  {
    title: { ar: '🎨 الشكل', en: '🎨 Style' },
    items: [
      { ar: 'لوّن الفرع أو اجعل خلفيته شفافة', en: 'Colour a branch or make it transparent' },
      { ar: 'أضف صورة داخل العنصر', en: 'Put a picture inside a box' },
      { ar: '«تنسيق الخريطة»: الاتجاه والحواف والخطوط والخلفية', en: '“Map style”: direction, shape, lines, background' },
      { ar: 'اعرض الخريطة على شكل جدول بيانات', en: 'Show the map as a data table' },
    ],
  },
  {
    title: { ar: '📐 للمذاكرة', en: '📐 For studying' },
    items: [
      { ar: 'رموز رياضية: π √ ∑', en: 'Math symbols: π √ ∑' },
      { ar: `كسور بشكلها الأصلي ${EXAMPLE_FRACTION}`, en: `Real stacked fractions ${EXAMPLE_FRACTION}` },
    ],
  },
  {
    title: { ar: '🗺️ خرائطك', en: '🗺️ Your maps' },
    items: [
      { ar: '«خرائطي»: أنشئ خرائط جديدة وبدّل بينها', en: '“My maps”: create and switch maps' },
      { ar: 'اضغط مطولاً على الخلفية لبدء خريطة أخرى هنا', en: 'Long-press the background to start another map here' },
      { ar: 'صدّر الخريطة PDF أو صورة', en: 'Export as PDF or image' },
      { ar: 'الحفظ تلقائي في هذا المتصفح', en: 'Saved automatically in this browser' },
    ],
  },
]);

/** Branches (by position) joined by the example shared box. */
const SHARED_EXAMPLE_SOURCES = Object.freeze([0, 2]);
const SHARED_LABEL = { ar: '💡 مثال على عنصر مشترك', en: '💡 A shared box example' };

/**
 * @param {Label} label
 * @param {string} language
 * @returns {string}
 */
function pickText(label, language) {
  return label[language] ?? label[FALLBACK_LANGUAGE];
}

/**
 * Adds a box under `parentId` and writes its text.
 * @param {MindMap} map
 * @param {string} parentId
 * @param {string} text
 * @returns {string} The new box id.
 * @throws {Error} When the map cannot take another box.
 */
function addLabelledChild(map, parentId, text) {
  const id = addChild(map, parentId);
  if (!id) throw new Error('The guide map is larger than a mind map can hold.');
  setNodeText(map, id, text);
  return id;
}

/**
 * Builds the guide in one language.
 * @param {string} language 'ar' or 'en' (anything else gives English).
 * @returns {MindMap}
 * @example const guide = buildGuideMap('ar');
 */
export function buildGuideMap(language) {
  const map = createMap();
  setNodeText(map, map.rootId, pickText(ROOT_LABEL, language));
  const branchIds = GUIDE_BRANCHES.map(({ title, items }) => {
    const branchId = addLabelledChild(map, map.rootId, pickText(title, language));
    items.forEach((item) => addLabelledChild(map, branchId, pickText(item, language)));
    return branchId;
  });
  const sharedId = addSharedNode(map, SHARED_EXAMPLE_SOURCES.map((index) => branchIds[index]));
  if (sharedId) setNodeText(map, sharedId, pickText(SHARED_LABEL, language));
  map.view = { ...map.view, scale: GUIDE_VIEW_SCALE };
  return map;
}

/** @param {Workspace} workspace @returns {boolean} true for a brand-new, untouched workspace. */
function isUntouched(workspace) {
  if (workspace.maps.length !== 1) return false;
  const [map] = workspace.maps;
  const root = map.nodes[map.rootId];
  return getRootIds(map).length === 1 && Object.keys(map.nodes).length === 1 && !root.text && !root.image;
}

/**
 * Adds the guide to a workspace that never received it. A new user starts on it;
 * an existing user keeps the open map and finds the guide in "My maps".
 * A full workspace is skipped and gets the guide after a map is deleted.
 * @param {Workspace} workspace Changed in place.
 * @param {string} language
 * @returns {GuideResult}
 */
export function addGuideMap(workspace, language) {
  if (workspace.guideSeeded) return 'skipped';
  const isNewUser = isUntouched(workspace);
  if (!isNewUser && workspace.maps.length >= LIMITS.MAX_MAPS) return 'skipped';

  const guide = buildGuideMap(language);
  workspace.guideSeeded = true;
  if (!isNewUser) {
    workspace.maps.push(guide);
    return 'added';
  }
  workspace.maps = [guide];
  workspace.activeMapId = guide.id;
  return 'opened';
}
