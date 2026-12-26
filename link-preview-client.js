/* ============================================================
   link-preview-client.js — "Add link" modal preview for web pages
   ------------------------------------------------------------
   Asks /api/link-preview for a page's title, description and image,
   fills the empty title field and shows a small preview. Video links
   are never sent here, so YouTube behaves exactly as before.
   ============================================================ */
const PREVIEW_API_PATH = '/api/link-preview';
const TYPING_DELAY_MS = 600;
const REQUEST_TIMEOUT_MS = 10000; // never keep "Save" waiting longer than this
const WEB_URL_PATTERN = /^https?:\/\/[^\s/]+\.[^\s]+$/i;

/**
 * Cached preview loader.
 * @param {{getToken: () => Promise<string>, isSupported: (url: string) => boolean, fetchFn?: typeof fetch}} deps
 * @returns {(url: string) => Promise<object|null>} null when no preview is available.
 * @example const load = createPreviewLoader({ getToken, isSupported }); await load('https://a.com');
 */
export function createPreviewLoader({ getToken, isSupported, fetchFn = (...args) => fetch(...args) }){
  const cache = new Map(); // url -> Promise<preview|null>

  async function request(url){
    try{
      const response = await fetchFn(`${PREVIEW_API_PATH}?url=${encodeURIComponent(url)}`, {
        headers: { Authorization: `Bearer ${await getToken()}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if(!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    }catch(err){
      console.warn('Link preview unavailable:', err.message);
      cache.delete(url); // allow a later retry
      return null;
    }
  }

  return function load(url){
    if(!WEB_URL_PATTERN.test(url) || !isSupported(url)) return Promise.resolve(null);
    if(!cache.has(url)) cache.set(url, request(url));
    return cache.get(url);
  };
}

/** Only the preview fields worth storing on the link document. */
export function previewFields(preview){
  const fields = {};
  if(preview?.image) fields.thumb = preview.image;
  if(preview?.description) fields.description = preview.description;
  return fields;
}

/** Draws the preview box with DOM APIs (remote text is never parsed as HTML). */
function renderPreview(box, preview, loadingText){
  const hasContent = Boolean(preview && (preview.image || preview.description || preview.siteName));
  box.classList.toggle('hidden', !loadingText && !hasContent);
  const image = box.querySelector('img');
  image.hidden = !preview?.image;
  if(preview?.image) image.src = preview.image; else image.removeAttribute('src');
  image.onerror = () => { image.hidden = true; };
  box.querySelector('.link-preview-site').textContent = loadingText || preview?.siteName || '';
  box.querySelector('.link-preview-text').textContent = preview?.description || '';
}

/**
 * Connects a loader to the modal.
 * @param {{load: Function, box: HTMLElement, titleField: HTMLInputElement, loadingText: () => string}} deps
 * @returns {{onUrlInput: (url: string) => void, reset: () => void}}
 * @example preview.onUrlInput(urlField.value.trim());
 */
export function createPreviewController({ load, box, titleField, loadingText }){
  let timerId = 0;
  let currentUrl = '';
  let autoTitle = '';

  async function show(url){
    renderPreview(box, null, loadingText());
    const preview = await load(url);
    if(url !== currentUrl) return; // the user typed something else meanwhile
    renderPreview(box, preview, '');
    if(preview?.title && !titleField.value) titleField.value = autoTitle = preview.title;
  }

  function onUrlInput(url){
    if(url === currentUrl) return;
    currentUrl = url;
    clearTimeout(timerId);
    if(autoTitle && titleField.value === autoTitle) titleField.value = '';
    autoTitle = '';
    renderPreview(box, null, '');
    if(url) timerId = setTimeout(() => show(url), TYPING_DELAY_MS);
  }

  return { onUrlInput, reset: () => onUrlInput('') };
}
