/* ==================================================================
   LANDING.JS — everything the landing page (index.html) needs, in one file
   1. SLIDES   : the page content (edit this array to change the page)
   2. HELPERS  : pure functions (wrap index, colors, numbers) — unit-tested
   3. UI       : rotation, floating menu, swipe/keys, Arabic/English switch
   ================================================================== */

/* ==================================================================
   1. SLIDES — content of the landing page (data only)
   `href` values are site-relative; folder links follow the
   /downloads/<folder-slug> scheme defined in vercel.json.
   ================================================================== */
/** @typedef {{ ar: string, en: string }} LocalizedText */
/**
 * @typedef {Object} LandingSlide
 * @property {string} id            Stable identifier (used in the DOM).
 * @property {LocalizedText} title
 * @property {LocalizedText} description
 * @property {LocalizedText} buttonLabel
 * @property {string} backgroundColor  Hex color (#rrggbb).
 * @property {string} href             Target of the big button.
 */

/** @type {ReadonlyArray<LandingSlide>} */
export const LANDING_SLIDES = Object.freeze([
  {
    id: 'study',
    title: { ar: 'ادرس بلا تشتت', en: 'Study without distraction' },
    description: {
      ar: 'شاهد فيديوهاتك مباشرة على الموقع مع إمكانية مشاركتها وتنظيمها.',
      en: 'Watch your videos right on the site, with the option to share and organize them.',
    },
    buttonLabel: { ar: 'ابدأ الدراسة', en: 'Start studying' },
    backgroundColor: '#2A655E',
    href: 'guest.html',
  },
  {
    id: 'third-secondary',
    title: { ar: 'الصف الثالث الثانوي', en: 'Third year of secondary school' },
    description: {
      ar: 'احصل على ملخصات وخرائط ذهنية مجانية لكل المواد ولكل الشعب.',
      en: 'Get free summaries and mind maps for every subject and every track.',
    },
    buttonLabel: { ar: 'تصفح الملخصات', en: 'Browse summaries' },
    backgroundColor: '#c94927',
    href: 'downloads/thanaweya-amma-2027',
  },
  {
    id: 'websites-library',
    title: { ar: 'مكتبة المواقع التعليمية', en: 'Educational websites library' },
    description: {
      ar: 'مواقع تعليمية متنوعة مفيدة للطلاب والمعلمين في الدراسة والجامعة.',
      en: 'A variety of educational websites useful for students and teachers, at school and university.',
    },
    buttonLabel: { ar: 'تصفح المواقع', en: 'Browse websites' },
    backgroundColor: '#3e6f8f',
    href: 'downloads/university-study-sites',
  },
  {
    id: 'programming',
    title: { ar: 'البرمجة', en: 'Programming' },
    description: {
      ar: 'احصل على مهارات وطلبات جاهزة للذكاء الاصطناعي لتسريع عملك.',
      en: 'Get ready-made AI skills and prompts to speed up your work.',
    },
    buttonLabel: { ar: 'تصفح المهارات', en: 'Browse skills' },
    backgroundColor: '#5D6C97',
    href: 'downloads/programming',
  },
  {
    id: 'mind-maps',
    title: { ar: 'أنشئ خرائط ذهنية', en: 'Create mind maps' },
    description: {
      ar: 'لخص معلوماتك على شكل خريطة ذهنية وحمّلها مجانًا بواجهة سهلة.',
      en: 'Summarize your knowledge as a mind map and download it for free with an easy interface.',
    },
    buttonLabel: { ar: 'ابدأ الإنشاء', en: 'Start creating' },
    backgroundColor: '#2c8063',
    href: 'home.html?auth=signin',
  },
]);

/* ==================================================================
   2. HELPERS — pure functions (no DOM)
   ================================================================== */
const HEX_COLOR_PATTERN = /^#([0-9a-f]{6})$/i;
const LINEAR_RGB_THRESHOLD = 0.03928;
const LUMINANCE_WEIGHTS = Object.freeze({ red: 0.2126, green: 0.7152, blue: 0.0722 });
const CONTRAST_OFFSET = 0.05;
const MAX_CHANNEL_VALUE = 255;
const LIGHT_TEXT_COLOR = '#ffffff';
const DARK_TEXT_COLOR = '#111111';

/**
 * Wraps `index` into the range [0, length) so navigation is circular.
 * @param {number} index  Any integer (may be negative or too large).
 * @param {number} length Number of items; must be a positive integer.
 * @returns {number}
 * @throws {RangeError} when `length` is not a positive integer.
 */
export function wrapIndex(index, length) {
  if (!Number.isInteger(length) || length <= 0) {
    throw new RangeError(`length must be a positive integer, received: ${length}`);
  }
  return ((Math.trunc(index) % length) + length) % length;
}

/**
 * Parses "#rrggbb" into 0–255 channels.
 * @param {string} hex
 * @returns {{red: number, green: number, blue: number}}
 * @throws {TypeError} for anything other than a 6-digit hex color.
 */
export function parseHexColor(hex) {
  const match = HEX_COLOR_PATTERN.exec(String(hex).trim());
  if (!match) throw new TypeError(`Invalid hex color: "${hex}"`);
  const value = parseInt(match[1], 16);
  return { red: (value >> 16) & 0xff, green: (value >> 8) & 0xff, blue: value & 0xff };
}

/**
 * WCAG relative luminance of a hex color (0 = black, 1 = white).
 * @param {string} hex
 * @returns {number}
 */
export function relativeLuminance(hex) {
  const { red, green, blue } = parseHexColor(hex);
  const toLinear = (channel) => {
    const unit = channel / MAX_CHANNEL_VALUE;
    return unit <= LINEAR_RGB_THRESHOLD ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  return (
    LUMINANCE_WEIGHTS.red * toLinear(red) +
    LUMINANCE_WEIGHTS.green * toLinear(green) +
    LUMINANCE_WEIGHTS.blue * toLinear(blue)
  );
}

/**
 * WCAG contrast ratio between two hex colors (1–21).
 * @param {string} firstHex
 * @param {string} secondHex
 * @returns {number}
 */
export function contrastRatio(firstHex, secondHex) {
  const [lighter, darker] = [relativeLuminance(firstHex), relativeLuminance(secondHex)].sort((a, b) => b - a);
  return (lighter + CONTRAST_OFFSET) / (darker + CONTRAST_OFFSET);
}

/**
 * Chooses white or near-black text, whichever is more readable on `backgroundHex`.
 * @param {string} backgroundHex
 * @returns {string} A hex color.
 */
export function pickReadableTextColor(backgroundHex) {
  return contrastRatio(backgroundHex, LIGHT_TEXT_COLOR) >= contrastRatio(backgroundHex, DARK_TEXT_COLOR)
    ? LIGHT_TEXT_COLOR
    : DARK_TEXT_COLOR;
}

/**
 * Formats a number with the digits of the active language
 * (Arabic-Indic digits for "ar", Latin digits for "en").
 * @param {number} value
 * @param {'ar'|'en'} language
 * @returns {string}
 */
export function formatNumber(value, language) {
  return new Intl.NumberFormat(language === 'ar' ? 'ar-EG' : 'en-US', { useGrouping: false }).format(value);
}

/**
 * Returns the text for `language`, falling back to Arabic.
 * @param {{ar: string, en: string}} localized
 * @param {'ar'|'en'} language
 * @returns {string}
 */
export function pickText(localized, language) {
  return (localized && (localized[language] || localized.ar)) || '';
}

/**
 * Only allows same-site relative links (blocks `javascript:`, `//host`, absolute URLs).
 * @param {string} href
 * @returns {boolean}
 */
export function isSafeRelativeHref(href) {
  return typeof href === 'string' && href.length > 0 && !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href.trim());
}

/* ==================================================================
   3. UI — behavior of the page
   ================================================================== */
const LANGUAGE_STORAGE_KEY = 'preferred-language';
const DEFAULT_LANGUAGE = 'ar';
const SUPPORTED_LANGUAGES = Object.freeze(['ar', 'en']);
const AUTO_ADVANCE_MS = 7000;
const FADE_OUT_MS = 280;
const SWIPE_MIN_DISTANCE_PX = 50;
const WHEEL_MIN_DELTA = 30;
const NEXT_PAGE_URL = 'home.html';
const WHEEL_GESTURE_GAP_MS = 200; // pause that separates two wheel gestures
const FULLY_VISIBLE_TOLERANCE_PX = 2;
const LANGUAGE_BUTTON_LABEL = Object.freeze({ ar: 'English', en: 'العربية' });

/** @typedef {'ar'|'en'} Language */

/** Returns an element by id or throws a descriptive error (fail loudly, not silently). */
function requireElement(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Landing page: missing element #${id}`);
  return element;
}

/** @returns {Language} Saved language or the default; storage failures are tolerated. */
function readStoredLanguage() {
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return SUPPORTED_LANGUAGES.includes(stored) ? /** @type {Language} */ (stored) : DEFAULT_LANGUAGE;
  } catch (error) {
    console.warn('Could not read the saved language:', error);
    return DEFAULT_LANGUAGE;
  }
}

/** @param {Language} language */
function storeLanguage(language) {
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch (error) {
    console.warn('Could not save the language:', error);
  }
}

class LandingController {
  /** @param {ReadonlyArray<import('./landing-slides.js').LandingSlide>} slides */
  constructor(slides) {
    if (!slides.length) throw new Error('Landing page: no slides were provided');
    this.slides = slides;
    this.language = readStoredLanguage();
    this.activeIndex = 0;
    this.timerId = null;
    this.pauseReasons = new Set();
    this.isReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.dom = {
      root: document.documentElement,
      stage: requireElement('stage'),
      content: requireElement('slideContent'),
      title: requireElement('slideTitle'),
      description: requireElement('slideDescription'),
      button: requireElement('slideButton'),
      counterCurrent: requireElement('counterCurrent'),
      counterTotal: requireElement('counterTotal'),
      menuButton: requireElement('menuButton'),
      menuLabel: requireElement('menuLabel'),
      menuList: requireElement('menuList'),
      langButton: requireElement('lang-btn'),
      startLink: requireElement('startLink'),
      moreLink: requireElement('moreLink'),
    };
  }

  /** Wires everything up and shows the first section. */
  init() {
    this.applyLanguage(this.language);
    this.bindEvents();
    this.render(false);
    this.resume('boot');
  }

  /* ---------------- rendering ---------------- */

  /** Paints the active slide. @param {boolean} animate fade the text between slides */
  render(animate) {
    const apply = () => {
      const slide = this.slides[this.activeIndex];
      this.dom.title.textContent = pickText(slide.title, this.language);
      this.dom.description.textContent = pickText(slide.description, this.language);
      this.dom.button.textContent = pickText(slide.buttonLabel, this.language);
      this.dom.button.href = isSafeRelativeHref(slide.href) ? slide.href : 'guest.html';
      this.dom.root.style.setProperty('--slide-bg', slide.backgroundColor);
      this.dom.root.style.setProperty('--slide-fg', pickReadableTextColor(slide.backgroundColor));
      this.dom.counterCurrent.textContent = formatNumber(this.activeIndex + 1, this.language);
      this.dom.counterTotal.textContent = formatNumber(this.slides.length, this.language);
      this.updateMenuSelection();
      this.dom.content.classList.remove('is-leaving');
    };

    if (!animate || this.isReducedMotion) return apply();
    this.dom.content.classList.add('is-leaving');
    window.setTimeout(apply, FADE_OUT_MS);
  }

  /** Builds the floating menu entries for the current language. */
  buildMenu() {
    const fragment = document.createDocumentFragment();
    this.slides.forEach((slide, index) => {
      const option = document.createElement('li');
      option.className = 'menu-option';
      option.setAttribute('role', 'option');
      option.tabIndex = -1;
      option.dataset.index = String(index);

      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = slide.backgroundColor;

      const label = document.createElement('span');
      label.textContent = pickText(slide.title, this.language);

      const number = document.createElement('span');
      number.className = 'num';
      number.textContent = formatNumber(index + 1, this.language);

      option.append(dot, label, number);
      fragment.append(option);
    });
    this.dom.menuList.replaceChildren(fragment);
    this.updateMenuSelection();
  }

  updateMenuSelection() {
    this.dom.menuList.querySelectorAll('.menu-option').forEach((option) => {
      option.setAttribute('aria-selected', String(Number(option.dataset.index) === this.activeIndex));
    });
  }

  /* ---------------- navigation ---------------- */

  /** Moves to a slide (index is wrapped, so -1 goes to the last one). */
  goTo(index, animate = true) {
    const nextIndex = wrapIndex(index, this.slides.length);
    if (nextIndex === this.activeIndex) return;
    this.activeIndex = nextIndex;
    this.render(animate);
    this.restartTimer();
  }

  next() { this.goTo(this.activeIndex + 1); }
  previous() { this.goTo(this.activeIndex - 1); }

  /* ---------------- auto rotation ---------------- */

  restartTimer() {
    window.clearInterval(this.timerId);
    this.timerId = null;
    if (this.pauseReasons.size === 0 && !this.isReducedMotion) {
      this.timerId = window.setInterval(() => this.next(), AUTO_ADVANCE_MS);
    }
  }

  /** @param {string} reason */
  pause(reason) { this.pauseReasons.add(reason); this.restartTimer(); }
  /** @param {string} reason */
  resume(reason) { this.pauseReasons.delete(reason); this.restartTimer(); }

  /* ---------------- menu ---------------- */

  isMenuOpen() { return !this.dom.menuList.hidden; }

  openMenu() {
    this.dom.menuList.hidden = false;
    this.dom.menuButton.setAttribute('aria-expanded', 'true');
    this.pause('menu');
    const selected = this.dom.menuList.querySelector('[aria-selected="true"]');
    if (selected instanceof HTMLElement) selected.focus();
  }

  closeMenu({ returnFocus = false } = {}) {
    this.dom.menuList.hidden = true;
    this.dom.menuButton.setAttribute('aria-expanded', 'false');
    this.resume('menu');
    if (returnFocus) this.dom.menuButton.focus();
  }

  /** Keyboard navigation inside the open menu. @param {KeyboardEvent} event */
  handleMenuKeys(event) {
    const options = [...this.dom.menuList.querySelectorAll('.menu-option')];
    const current = options.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    const focusAt = (i) => options[wrapIndex(i, options.length)].focus();

    if (event.key === 'ArrowDown') { event.preventDefault(); focusAt(current + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); focusAt(current - 1); }
    else if (event.key === 'Home') { event.preventDefault(); focusAt(0); }
    else if (event.key === 'End') { event.preventDefault(); focusAt(options.length - 1); }
    else if ((event.key === 'Enter' || event.key === ' ') && current >= 0) {
      event.preventDefault();
      this.goTo(current);
      this.closeMenu({ returnFocus: true });
    }
  }

  /* ---------------- language ---------------- */

  /** @param {Language} language */
  applyLanguage(language) {
    this.language = language;
    const isArabic = language === 'ar';
    this.dom.root.lang = language;
    this.dom.root.dir = isArabic ? 'rtl' : 'ltr';
    this.dom.langButton.querySelector('.lang-btn-label').textContent = LANGUAGE_BUTTON_LABEL[language];

    document.querySelectorAll('[data-ar][data-en]').forEach((element) => {
      element.textContent = element.getAttribute(`data-${language}`);
    });
    document.querySelectorAll('[data-ar-title]').forEach((element) => {
      const text = element.getAttribute(`data-${language}-title`);
      element.setAttribute('title', text);
      element.setAttribute('aria-label', text);
    });
    this.dom.stage.setAttribute('aria-label', isArabic ? 'أقسام الموقع' : 'Site sections');
    document.querySelectorAll('[data-ar-label]').forEach((element) => {
      element.setAttribute('aria-label', element.getAttribute(`data-${language}-label`));
    });
    this.buildMenu();
    storeLanguage(language);
  }

  toggleLanguage() {
    this.applyLanguage(this.language === 'ar' ? 'en' : 'ar');
    this.render(false);
  }

  /* ---------------- events ---------------- */

  bindEvents() {
    const { menuButton, menuList, langButton, stage, content } = this.dom;

    menuButton.addEventListener('click', () => (this.isMenuOpen() ? this.closeMenu() : this.openMenu()));
    menuList.addEventListener('click', (event) => {
      const option = /** @type {HTMLElement|null} */ (event.target instanceof Element ? event.target.closest('.menu-option') : null);
      if (!option) return;
      this.goTo(Number(option.dataset.index));
      this.closeMenu({ returnFocus: true });
    });
    menuList.addEventListener('keydown', (event) => this.handleMenuKeys(event));
    langButton.addEventListener('click', () => this.toggleLanguage());

    document.addEventListener('click', (event) => {
      if (this.isMenuOpen() && event.target instanceof Node
        && !menuList.contains(event.target) && !menuButton.contains(event.target)) this.closeMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.isMenuOpen()) this.closeMenu({ returnFocus: true });
      else if (!this.isMenuOpen() && !(event.target instanceof HTMLInputElement)) {
        const isRtl = this.dom.root.dir === 'rtl';
        if (event.key === 'ArrowLeft') isRtl ? this.next() : this.previous();
        if (event.key === 'ArrowRight') isRtl ? this.previous() : this.next();
      }
    });

    // Pause while the person is reading / interacting, or the tab is hidden.
    content.addEventListener('pointerenter', () => this.pause('hover'));
    content.addEventListener('pointerleave', () => this.resume('hover'));
    content.addEventListener('focusin', () => this.pause('focus'));
    content.addEventListener('focusout', () => this.resume('focus'));
    document.addEventListener('visibilitychange', () => (document.hidden ? this.pause('hidden') : this.resume('hidden')));

    this.bindSwipe(stage);
    this.bindScrollToNextPage();
  }

  /**
   * True only when the whole main section (down to the arrow) is on screen and the
   * page cannot scroll further — i.e. the person has really seen everything.
   */
  isMainFullyVisible() {
    const mainBottom = this.dom.stage.getBoundingClientRect().bottom;
    const atPageBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - FULLY_VISIBLE_TOLERANCE_PX;
    return atPageBottom && mainBottom <= window.innerHeight + FULLY_VISIBLE_TOLERANCE_PX;
  }

  /** Opens the old landing page (home.html); used by scroll-down gestures. */
  goToNextPage() {
    if (this.isMenuOpen() || this.isLeaving) return;
    this.isLeaving = true;
    window.location.href = NEXT_PAGE_URL;
  }

  /**
   * A scroll-down gesture opens the next page only if it STARTS while the whole
   * main section is visible. A flick that merely arrives at the bottom is ignored,
   * so people can scroll through the content without being thrown to the next page.
   */
  bindScrollToNextPage() {
    let lastWheelAt = 0;
    // Visibility as it was BEFORE the current gesture scrolled the page: some browsers
    // apply the scroll before dispatching `wheel`, so a live measurement would be too late.
    let wasFullyVisible = this.isMainFullyVisible();
    const refreshVisibility = () => { wasFullyVisible = this.isMainFullyVisible(); };
    window.addEventListener('scroll', refreshVisibility, { passive: true });
    window.addEventListener('resize', refreshVisibility);
    window.addEventListener('load', refreshVisibility);
    document.addEventListener('wheel', (event) => {
      const now = performance.now();
      const startsNewGesture = now - lastWheelAt > WHEEL_GESTURE_GAP_MS;
      lastWheelAt = now;
      const insideMenu = event.target instanceof Element && event.target.closest('.menu-list');
      if (startsNewGesture && event.deltaY > WHEEL_MIN_DELTA && !insideMenu && wasFullyVisible) this.goToNextPage();
    }, { passive: true });
    document.addEventListener('keydown', (event) => {
      if (event.repeat || this.isMenuOpen() || event.target instanceof HTMLInputElement) return;
      if ((event.key === 'ArrowDown' || event.key === 'PageDown') && this.isMainFullyVisible()) this.goToNextPage();
    });
  }

  /** Touch gestures: horizontal swipe changes the section, swipe up opens the next page. @param {HTMLElement} target */
  bindSwipe(target) {
    let start = null;
    target.addEventListener('touchstart', (event) => {
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY, fullyVisible: this.isMainFullyVisible() };
    }, { passive: true });
    target.addEventListener('touchend', (event) => {
      if (start === null) return;
      const deltaX = event.changedTouches[0].clientX - start.x;
      const deltaY = event.changedTouches[0].clientY - start.y;
      const wasFullyVisible = start.fullyVisible;
      start = null;
      if (Math.abs(deltaY) > Math.abs(deltaX)) {
        if (deltaY < -SWIPE_MIN_DISTANCE_PX && wasFullyVisible) this.goToNextPage();
        return;
      }
      if (Math.abs(deltaX) < SWIPE_MIN_DISTANCE_PX) return;
      const swipedTowardsNext = this.dom.root.dir === 'rtl' ? deltaX > 0 : deltaX < 0;
      swipedTowardsNext ? this.next() : this.previous();
    }, { passive: true });
  }
}

/* ==================================================================
   START — only in a browser (so the helpers can be unit-tested in Node)
   ================================================================== */
if (typeof document !== 'undefined') {
  try {
    new LandingController(LANDING_SLIDES).init();
  } catch (error) {
    // Fail visibly in the console and leave the static <noscript>/links usable.
    console.error('Landing page failed to start:', error);
  }
}
