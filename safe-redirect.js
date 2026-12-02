/**
 * Open-redirect guard: accepts only same-origin relative paths.
 * @param {string|null|undefined} target Untrusted redirect target.
 * @param {string} fallback Safe default path.
 * @returns {string}
 */
export function toSameOriginPath(target, fallback = "/app.html") {
  if (typeof target !== "string" || !target.startsWith("/")) return fallback;
  if (target.startsWith("//") || target.startsWith("/\\") || /[\r\n\\]/.test(target)) return fallback;
  return target;
}
