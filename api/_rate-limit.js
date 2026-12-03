/**
 * Per-user sliding-window rate limiter for serverless functions.
 * Best-effort: state lives in memory of a warm instance, which is enough to blunt
 * quota-draining loops without adding a database.
 */
const DEFAULT_MAX_REQUESTS = 20;
const DEFAULT_WINDOW_MS = 60 * 1000;
const MAX_TRACKED_USERS = 5000;

/**
 * Creates an independent limiter.
 * @param {{maxRequests?: number, windowMs?: number}} [options]
 * @returns {(userId: string, now?: number) => {limited: boolean, retryAfterSeconds: number}}
 */
function createRateLimiter({ maxRequests = DEFAULT_MAX_REQUESTS, windowMs = DEFAULT_WINDOW_MS } = {}) {
  const requestLog = new Map(); // userId -> request timestamps inside the window

  return function check(userId, now = Date.now()) {
    if (requestLog.size >= MAX_TRACKED_USERS && !requestLog.has(userId)) requestLog.clear();

    const recent = (requestLog.get(userId) || []).filter((time) => now - time < windowMs);
    if (recent.length >= maxRequests) {
      requestLog.set(userId, recent);
      return { limited: true, retryAfterSeconds: Math.ceil((recent[0] + windowMs - now) / 1000) };
    }
    recent.push(now);
    requestLog.set(userId, recent);
    return { limited: false, retryAfterSeconds: 0 };
  };
}

module.exports = { createRateLimiter };
