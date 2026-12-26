/* ============================================================
   _html-metadata.js — extracts title, site name, description and
   thumbnail from a page's HTML. Uses a real HTML parser and returns
   plain text only; the page's own markup never reaches the client.
   ============================================================ */
const MAX_TITLE_LENGTH = 150;
const MAX_SITE_NAME_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 300;
const MAX_IMAGE_URL_LENGTH = 2000;

/**
 * Collects <meta>, <title> and <link rel="image_src"> values.
 * @param {string} html
 * @returns {Promise<Map<string, string>>} First value wins for each key.
 */
async function collectTags(html) {
  const { Parser } = await import('htmlparser2'); // ESM-only package
  const tags = new Map();
  const remember = (key, value) => { if (key && value && !tags.has(key)) tags.set(key, value); };
  let insideTitle = false;
  let titleText = '';
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === 'title') insideTitle = true;
      if (name === 'meta') remember((attributes.property || attributes.name || '').toLowerCase(), attributes.content);
      if (name === 'link' && attributes.rel === 'image_src') remember('image_src', attributes.href);
    },
    ontext(text) { if (insideTitle) titleText += text; },
    onclosetag(name) {
      if (name !== 'title' || !insideTitle) return;
      insideTitle = false;
      remember('title', titleText);
    },
  }, { decodeEntities: true });
  parser.end(html);
  return tags;
}

/** @param {string|undefined} value @param {number} maxLength @returns {string} One clean line. */
function cleanText(value, maxLength) {
  const text = String(value || '').replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ');
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/** @param {string|undefined} value @param {URL} pageUrl @returns {string} Absolute https URL or ''. */
function toHttpsUrl(value, pageUrl) {
  if (!value || !URL.canParse(value, pageUrl)) return '';
  const url = new URL(value, pageUrl);
  const isUsable = url.protocol === 'https:' && !url.username && url.href.length <= MAX_IMAGE_URL_LENGTH;
  return isUsable ? url.href : '';
}

/**
 * Builds the preview of one page. A home page is named after the site;
 * an inner page is named after its own title.
 * @param {string} html
 * @param {URL} pageUrl  Final URL, used to resolve relative images.
 * @returns {Promise<{title: string, siteName: string, description: string, image: string}>}
 * @example await extractMetadata('<title>Docs</title>', new URL('https://a.com/x'))
 */
async function extractMetadata(html, pageUrl) {
  const tags = await collectTags(html);
  const first = (...keys) => keys.map((key) => tags.get(key)).find((value) => value?.trim());
  const siteName = cleanText(first('og:site_name', 'application-name'), MAX_SITE_NAME_LENGTH);
  const pageTitle = cleanText(first('og:title', 'twitter:title', 'title'), MAX_TITLE_LENGTH);
  const isHomePage = pageUrl.pathname === '/' && !pageUrl.search;
  return {
    title: (isHomePage ? siteName || pageTitle : pageTitle || siteName),
    siteName,
    description: cleanText(first('og:description', 'twitter:description', 'description'), MAX_DESCRIPTION_LENGTH),
    image: toHttpsUrl(first('og:image:secure_url', 'og:image', 'twitter:image', 'image_src'), pageUrl),
  };
}

module.exports = { extractMetadata };
