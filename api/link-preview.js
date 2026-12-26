/* ============================================================
   /api/link-preview?url=PAGE_URL — Vercel serverless function
   ------------------------------------------------------------
   Returns { title, siteName, description, image } of a public page.
   Requires a verified Firebase user (same check as /api/playlist),
   is rate limited per user, and fetches through _safe-fetch.js.
   Env: FIREBASE_WEB_API_KEY (already used by /api/playlist).
   ============================================================ */
const { requireSignedInUser, ApiError } = require('./playlist');
const { createRateLimiter } = require('./_rate-limit');
const { parsePublicUrl, fetchPublicHtml } = require('./_safe-fetch');
const { extractMetadata } = require('./_html-metadata');

const RATE_LIMIT_MAX_REQUESTS = 30;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const CACHE_SECONDS = 3600;
const HTTP = { OK: 200, BAD_REQUEST: 400, METHOD: 405, UNPROCESSABLE: 422, TOO_MANY: 429, SERVER: 500 };

const checkRateLimit = createRateLimiter({ maxRequests: RATE_LIMIT_MAX_REQUESTS, windowMs: RATE_LIMIT_WINDOW_MS });

/** Fetches and parses the page; any failure becomes one generic client error. */
async function buildPreview(url) {
  try {
    const { html, finalUrl } = await fetchPublicHtml(url);
    return await extractMetadata(html, finalUrl);
  } catch (error) {
    // Host only: full URLs may carry private tokens.
    console.error(JSON.stringify({ level: 'ERROR', event: 'link_preview_failed', host: url.hostname, reason: error.code || error.message }));
    throw new ApiError(HTTP.UNPROCESSABLE, 'preview_unavailable');
  }
}

/** Maps a thrown error to a response without leaking internals. */
function sendError(res, error) {
  const isExpected = error instanceof ApiError;
  if (!isExpected) console.error(JSON.stringify({ level: 'ERROR', event: 'link_preview_crashed', reason: error.message }));
  res.status(isExpected ? error.status : HTTP.SERVER).json({ error: isExpected ? error.code : 'internal_error' });
}

/**
 * Vercel entry point.
 * @example GET /api/link-preview?url=https%3A%2F%2Fexample.com  (Authorization: Bearer <idToken>)
 */
module.exports = async function handler(req, res) {
  try {
    if (req.method !== 'GET') throw new ApiError(HTTP.METHOD, 'method_not_allowed');
    const url = parsePublicUrl(req.query.url);
    if (!url) throw new ApiError(HTTP.BAD_REQUEST, 'invalid_url');

    const { uid } = await requireSignedInUser(req);
    const rateLimit = checkRateLimit(uid);
    if (rateLimit.limited) {
      res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
      throw new ApiError(HTTP.TOO_MANY, 'rate_limited');
    }

    const preview = await buildPreview(url);
    res.setHeader('Cache-Control', `private, max-age=${CACHE_SECONDS}`);
    res.status(HTTP.OK).json(preview);
  } catch (error) {
    sendError(res, error);
  }
};
