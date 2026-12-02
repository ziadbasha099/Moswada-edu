/**
 * Shared server-side auth helpers for Vercel functions.
 * Requires env: FIREBASE_SERVICE_ACCOUNT (JSON string). Never expose it to the frontend.
 */
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const BEARER_PREFIX = "Bearer ";
const RATE_LIMIT_MAX_REQUESTS = 20;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

const requestLog = new Map(); // uid -> timestamps (best-effort, per warm instance)

/** Lazily initialises the Admin SDK once per instance. */
function getAdminAuth() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT is not configured");
    initializeApp({ credential: cert(JSON.parse(raw)) });
  }
  return getAuth();
}

/**
 * Verifies the Bearer ID token (checking revocation) and requires a verified email.
 * @param {import("http").IncomingMessage} req
 * @returns {Promise<{uid: string, email: string}>}
 * @throws {Error} with `.status` 401/403 on failure.
 */
export async function requireVerifiedUser(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith(BEARER_PREFIX)) throw Object.assign(new Error("Missing token"), { status: 401 });
  let decoded;
  try {
    decoded = await getAdminAuth().verifyIdToken(header.slice(BEARER_PREFIX.length), true);
  } catch {
    throw Object.assign(new Error("Invalid token"), { status: 401 });
  }
  if (decoded.email_verified !== true) throw Object.assign(new Error("Email not verified"), { status: 403 });
  return { uid: decoded.uid, email: decoded.email };
}

/** Returns true if the uid exceeded its per-minute quota. */
export function isRateLimited(uid, now = Date.now()) {
  const recent = (requestLog.get(uid) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  recent.push(now);
  requestLog.set(uid, recent);
  return recent.length > RATE_LIMIT_MAX_REQUESTS;
}
