/**
 * One-time script: grants the `admin: true` custom claim to a Firebase user.
 *
 * Usage:
 *   GOOGLE_APPLICATION_CREDENTIALS=./service-account.json ADMIN_UID=<uid> node scripts/set-admin-claim.mjs
 *   (add REVOKE=1 to remove the claim)
 *
 * The service-account file must never be committed or deployed.
 */
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const EXIT_FAILURE = 1;

/** Reads a required environment variable or exits with a clear message. */
function requireEnv(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    console.error(`Missing required environment variable: ${name}`);
    process.exit(EXIT_FAILURE);
  }
  return value.trim();
}

/** Sets or removes the admin claim for the given uid. */
async function main() {
  const uid = requireEnv("ADMIN_UID");
  requireEnv("GOOGLE_APPLICATION_CREDENTIALS");
  const shouldRevoke = process.env.REVOKE === "1";

  initializeApp({ credential: applicationDefault() });
  const auth = getAuth();

  const user = await auth.getUser(uid);
  if (!shouldRevoke && !user.emailVerified) {
    throw new Error("Refusing to grant admin to an account with an unverified email.");
  }

  await auth.setCustomUserClaims(uid, shouldRevoke ? { admin: false } : { admin: true });
  await auth.revokeRefreshTokens(uid); // force a fresh token carrying the new claim
  console.log(`${shouldRevoke ? "Revoked" : "Granted"} admin claim for ${user.email}. Sign out and in again.`);
}

main().catch((error) => {
  console.error("Failed to update admin claim:", error.code || error.message);
  process.exit(EXIT_FAILURE);
});
