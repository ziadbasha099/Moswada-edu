/* ============================================================
   ADMIN-REPORTS.JS — loaded only by admin-reports.html
   ------------------------------------------------------------
   Lets the admin review reported shared folders and permanently
   ban the accounts behind them. Two independent lists:
     - reports/{shareId}      → reports awaiting review (with a count)
     - bannedUsers/{uid}      → accounts currently banned

   A shared folder stays visible until its report count reaches
   REPORTS_TO_DISABLE (3); see isShareVisible() in firestore.rules.
   Each report also has reports/{shareId}/reporters/{uid} docs (one
   per reporting account) which are removed when a report is dismissed
   so the folder can be reported again later.

   Real access control for both collections lives in
   firestore.rules (only a verified account with the `admin` custom
   claim may read/write reports and write bannedUsers) — the claim
   check below is a friendly client-side gate, not the security boundary.

   Banning writes bannedUsers/{uid}. Enforcement lives in auth.js
   (isUserBanned() on sign-in) and in firestore.rules (isBanned() on
   every users/{uid} write); this page only creates/removes that document.
   ============================================================ */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut,
  setPersistence, browserSessionPersistence
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, deleteDoc, onSnapshot, writeBatch, getDocs,
  query, orderBy, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { initializeAppCheck, ReCaptchaV3Provider } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js";
import { firebaseConfig, RECAPTCHA_V3_SITE_KEY } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);

/* App Check (reCAPTCHA v3) — same protection used on admin.html. */
if (RECAPTCHA_V3_SITE_KEY && !RECAPTCHA_V3_SITE_KEY.startsWith("PASTE_")) {
  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(RECAPTCHA_V3_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.error("App Check init failed:", err);
  }
}

const auth = getAuth(app);
const db = getFirestore(app);

const REPORTS_COLLECTION = "reports";
const REPORTERS_SUBCOLLECTION = "reporters";
const BANNED_COLLECTION = "bannedUsers";
const REPORT_STATUS_PENDING = "pending";
const REPORT_STATUS_BANNED = "banned";
const OWNER_UID_PREVIEW_LENGTH = 8;
/** Must match the "< 5" check in isShareVisible() inside firestore.rules. */
const REPORTS_TO_DISABLE = 5;
/** Reports created before the counter existed count as already disabled. */
const LEGACY_REPORT_COUNT = REPORTS_TO_DISABLE;

/* ---------------- i18n ---------------- */
const lang = localStorage.getItem("preferred-language") || "en";
const I18N = {
  en: {
    loginTitle: "Admin sign in", loginSub: "Sign in with the admin account to review reports.",
    email: "Email", password: "Password", signIn: "Sign in",
    invalidLogin: "Incorrect email or password.",
    tooManyAttempts: "Too many attempts. Try again shortly.",
    dashTitle: "Reports & bans", signOut: "Sign out", backToDownloads: "Manage downloads",
    pendingTitle: "Pending reports",
    pendingSub: "Folders flagged by visitors. A share link is disabled automatically at 5 reports. Banning an owner blocks their whole account immediately; dismissing restores the folder without banning anyone.",
    noPending: "No pending reports right now.",
    bannedTitle: "Banned accounts",
    bannedSub: "These accounts can no longer sign in or use the app.",
    noBanned: "No banned accounts yet.",
    banBtn: "Ban owner", dismissBtn: "Dismiss report", unbanBtn: "Unban",
    unknownOwner: "Unknown owner (report has no owner ID — can't be banned from here)",
    confirmBanBody: owner => `This blocks ${owner} from signing in or using Moswada, effective immediately. You can undo it with "Unban".`,
    bannedToast: "Account banned",
    unbannedToast: "Account unbanned",
    dismissedToast: "Report dismissed",
    genericError: "Something went wrong. Please try again.",
    reportedOn: "Reported", bannedOn: "Banned", folderLabel: "Folder", ownerLabel: "Owner",
    reportsLabel: "Reports",
    linkActive: "link still active", linkDisabled: "link disabled",
  },
  ar: {
    loginTitle: "تسجيل دخول المدير", loginSub: "سجّل الدخول بحساب المدير لمراجعة البلاغات.",
    email: "البريد الإلكتروني", password: "كلمة المرور", signIn: "تسجيل الدخول",
    invalidLogin: "البريد الإلكتروني أو كلمة المرور غير صحيحة.",
    tooManyAttempts: "محاولات كثيرة. حاول بعد قليل.",
    dashTitle: "البلاغات والحظر", signOut: "تسجيل الخروج", backToDownloads: "إدارة التنزيلات",
    pendingTitle: "البلاغات قيد المراجعة",
    pendingSub: "مجلدات أبلغ عنها الزوار. يُعطَّل رابط المشاركة تلقائياً عند 5 بلاغات. حظر المالك يوقف حسابه بالكامل فوراً، بينما تجاهل البلاغ يعيد إظهار المجلد دون حظر أحد.",
    noPending: "لا توجد بلاغات قيد المراجعة حالياً.",
    bannedTitle: "الحسابات المحظورة",
    bannedSub: "لم يعد بإمكان هذه الحسابات تسجيل الدخول أو استخدام التطبيق.",
    noBanned: "لا توجد حسابات محظورة بعد.",
    banBtn: "حظر المالك", dismissBtn: "تجاهل البلاغ", unbanBtn: "إلغاء الحظر",
    unknownOwner: "مالك غير معروف (البلاغ بلا معرّف مالك — لا يمكن حظره من هنا)",
    confirmBanBody: owner => `سيؤدي هذا إلى منع ${owner} من تسجيل الدخول أو استخدام مسودة فوراً. يمكنك التراجع لاحقاً بـ"إلغاء الحظر".`,
    bannedToast: "تم حظر الحساب",
    unbannedToast: "تم إلغاء حظر الحساب",
    dismissedToast: "تم تجاهل البلاغ",
    genericError: "حدث خطأ ما. حاول مرة أخرى.",
    reportedOn: "تاريخ البلاغ", bannedOn: "تاريخ الحظر", folderLabel: "المجلد", ownerLabel: "المالك",
    reportsLabel: "عدد البلاغات",
    linkActive: "الرابط ما زال فعّالاً", linkDisabled: "الرابط معطّل",
  }
};
function t(k){ return I18N[lang][k]; }

function applyStaticText(){
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.getElementById("loginTitle").textContent = t("loginTitle");
  document.getElementById("loginSub").textContent = t("loginSub");
  document.getElementById("emailLabel").textContent = t("email");
  document.getElementById("passLabel").textContent = t("password");
  document.getElementById("loginBtn").textContent = t("signIn");
  document.getElementById("dashTitle").textContent = t("dashTitle");
  document.getElementById("logoutBtn").textContent = t("signOut");
  document.getElementById("backToDownloadsLink").textContent = t("backToDownloads");
  document.getElementById("pendingTitle").textContent = t("pendingTitle");
  document.getElementById("pendingSub").textContent = t("pendingSub");
  document.getElementById("noReports").textContent = t("noPending");
  document.getElementById("bannedTitle").textContent = t("bannedTitle");
  document.getElementById("bannedSub").textContent = t("bannedSub");
  document.getElementById("noBanned").textContent = t("noBanned");
}
applyStaticText();

/* ---------------- Utilities ---------------- */
function escapeHtml(str){
  return String(str).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}

let toastTimer;
function showToast(msg){
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

function formatDate(ts){
  if(!ts || typeof ts.toDate !== "function") return "—";
  try{
    return ts.toDate().toLocaleDateString(lang === "ar" ? "ar-EG" : "en-US", { year: "numeric", month: "short", day: "numeric" });
  }catch(err){ return "—"; }
}

/**
 * Report count for a report document; older reports without the field are
 * treated as already at the disable threshold (matches firestore.rules).
 * @param {{count?: number}} report
 * @returns {number}
 */
function reportCountOf(report){
  return typeof report.count === "number" ? report.count : LEGACY_REPORT_COUNT;
}

/* ---------------- Auth ---------------- */
const loginView = document.getElementById("loginView");
const dashView = document.getElementById("dashView");
const loginError = document.getElementById("loginError");

/** Admin sessions end automatically after this long (no persistent login). */
const ADMIN_SESSION_MAX_MS = 30 * 60 * 1000;
const LOGIN_LOCKOUT_THRESHOLD = 4;
const LOGIN_LOCKOUT_BASE_MS = 4000;

/**
 * True when the account carries the `admin` custom claim and a verified email.
 * @param {import('firebase/auth').User} user
 * @returns {Promise<boolean>}
 */
async function hasAdminClaim(user){
  try{
    const { claims } = await user.getIdTokenResult(true);
    return claims.admin === true && user.emailVerified;
  }catch(err){
    console.error("Admin claim check failed:", err.code || err.message);
    return false;
  }
}

let failedLoginAttempts = 0;
let currentLockoutMs = LOGIN_LOCKOUT_BASE_MS;
let lockoutEndTime = 0;

/** Registers a failed attempt; starts a doubling lockout after the threshold. */
function registerFailedLogin(){
  failedLoginAttempts += 1;
  if(failedLoginAttempts < LOGIN_LOCKOUT_THRESHOLD) return;
  lockoutEndTime = Date.now() + currentLockoutMs;
  currentLockoutMs *= 2;
  failedLoginAttempts = 0;
}

/** @param {string} message */
function showLoginError(message){
  loginError.textContent = message;
  loginError.classList.remove("hidden");
}

document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.classList.add("hidden");
  if(lockoutEndTime > Date.now()){
    const seconds = Math.ceil((lockoutEndTime - Date.now()) / 1000);
    showLoginError(`${t("tooManyAttempts")} (${seconds}s)`);
    return;
  }
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;
  try {
    await setPersistence(auth, browserSessionPersistence); // no persistent admin login
    const cred = await signInWithEmailAndPassword(auth, email, password);
    if (!(await hasAdminClaim(cred.user))) {
      await signOut(auth);
      registerFailedLogin();
      showLoginError(t("invalidLogin"));
    }
  } catch (err) {
    console.error("Admin sign-in failed:", err.code || err.message);
    registerFailedLogin();
    showLoginError(t("invalidLogin"));
  }
});

document.getElementById("logoutBtn").addEventListener("click", () => signOut(auth));

let unsubReports = null;
let unsubBanned = null;
let sessionTimerId = null;

/* A regular account opening this page just sees the sign-in form; it is NOT
   signed out, so the shared app session is left untouched. */
onAuthStateChanged(auth, async (user) => {
  if (user && await hasAdminClaim(user)) {
    loginView.classList.add("hidden");
    dashView.classList.remove("hidden");
    clearTimeout(sessionTimerId);
    sessionTimerId = setTimeout(() => signOut(auth), ADMIN_SESSION_MAX_MS);
    if (!unsubReports) listenReports();
    if (!unsubBanned) listenBanned();
  } else {
    clearTimeout(sessionTimerId);
    dashView.classList.add("hidden");
    loginView.classList.remove("hidden");
    if (unsubReports) { unsubReports(); unsubReports = null; }
    if (unsubBanned) { unsubBanned(); unsubBanned = null; }
  }
});

/* ---------------- Pending reports ---------------- */
let reports = [];

function listenReports(){
  const q = query(collection(db, REPORTS_COLLECTION), orderBy("createdAt", "desc"));
  unsubReports = onSnapshot(q, (snap) => {
    reports = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderReports();
  }, err => console.error("reports listener:", err));
}

/**
 * Returns a readable owner label for a report: the email when present
 * (older reports), otherwise a shortened UID.
 * @param {{ownerEmail?: string, ownerUid?: string}} report
 * @returns {string}
 */
function describeOwner(report){
  if(report.ownerEmail) return report.ownerEmail;
  if(report.ownerUid) return `UID ${report.ownerUid.slice(0, OWNER_UID_PREVIEW_LENGTH)}…`;
  return t("unknownOwner");
}

/**
 * Describes a report's counter, e.g. "2/3 — link still active".
 * @param {{count?: number}} report
 * @returns {string}
 */
function describeReportCount(report){
  const count = reportCountOf(report);
  const state = count >= REPORTS_TO_DISABLE ? t("linkDisabled") : t("linkActive");
  return `${count}/${REPORTS_TO_DISABLE} — ${state}`;
}

/** Renders only reports still awaiting a decision (banned ones are hidden). */
function renderReports(){
  const list = document.getElementById("reportsList");
  const empty = document.getElementById("noReports");
  const pendingReports = reports.filter(r => (r.status || REPORT_STATUS_PENDING) === REPORT_STATUS_PENDING);

  if(!pendingReports.length){
    list.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  list.innerHTML = pendingReports.map(r => `
    <div class="admin-row report-row">
      <div class="meta">
        <div class="t">${escapeHtml(r.folderName || r.id)}</div>
        <div class="f">${t("ownerLabel")}: ${escapeHtml(describeOwner(r))} · ${t("reportsLabel")}: ${escapeHtml(describeReportCount(r))} · ${t("reportedOn")}: ${formatDate(r.createdAt)}</div>
      </div>
      <button type="button" class="admin-btn secondary small" data-action="dismiss" data-share-id="${escapeHtml(r.id)}">${t("dismissBtn")}</button>
      <button type="button" class="admin-btn danger small" data-action="ban"
        data-share-id="${escapeHtml(r.id)}"
        data-owner-uid="${escapeHtml(r.ownerUid || '')}"
        data-owner-label="${escapeHtml(describeOwner(r))}"
        data-folder-name="${escapeHtml(r.folderName || '')}"
        ${r.ownerUid ? '' : 'disabled'}>${t("banBtn")}</button>
    </div>`).join("");

  list.querySelectorAll('[data-action="dismiss"]').forEach(btn => {
    btn.addEventListener("click", () => openDismissModal(btn.getAttribute("data-share-id")));
  });
  list.querySelectorAll('[data-action="ban"]').forEach(btn => {
    btn.addEventListener("click", () => openBanModal(
      btn.getAttribute("data-share-id"),
      btn.getAttribute("data-owner-uid"),
      btn.getAttribute("data-owner-label"),
      btn.getAttribute("data-folder-name")
    ));
  });
}

/* ---------------- Banned accounts ---------------- */
let bannedAccounts = [];

function listenBanned(){
  const q = query(collection(db, BANNED_COLLECTION), orderBy("bannedAt", "desc"));
  unsubBanned = onSnapshot(q, (snap) => {
    bannedAccounts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderBanned();
  }, err => console.error("banned listener:", err));
}

/** Renders banned accounts; each document ID is the banned user's UID. */
function renderBanned(){
  const list = document.getElementById("bannedList");
  const empty = document.getElementById("noBanned");
  if(!bannedAccounts.length){
    list.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  list.innerHTML = bannedAccounts.map(b => `
    <div class="admin-row report-row">
      <div class="meta">
        <div class="t">${escapeHtml(b.id)}</div>
        <div class="f">${b.folderName ? `${t("folderLabel")}: ${escapeHtml(b.folderName)} · ` : ''}${t("bannedOn")}: ${formatDate(b.bannedAt)}</div>
      </div>
      <button type="button" class="admin-btn secondary small" data-uid="${escapeHtml(b.id)}" data-action="unban">${t("unbanBtn")}</button>
    </div>`).join("");

  list.querySelectorAll('[data-action="unban"]').forEach(btn => {
    btn.addEventListener("click", () => unbanAccount(btn.getAttribute("data-uid")));
  });
}

/**
 * Removes the ban record so the account can sign in again.
 * @param {string} uid
 */
async function unbanAccount(uid){
  try{
    await deleteDoc(doc(db, BANNED_COLLECTION, uid));
    showToast(t("unbannedToast"));
  }catch(err){
    console.error("Unban failed:", err.code || err.message);
    showToast(t("genericError"));
  }
}

/* ---------------- Ban confirmation modal ---------------- */
let pendingBan = null;

/**
 * Opens the confirmation dialog for banning a report's owner.
 * @param {string} shareId
 * @param {string} ownerUid
 * @param {string} ownerLabel  Human-readable owner description for the dialog.
 * @param {string} folderName
 */
function openBanModal(shareId, ownerUid, ownerLabel, folderName){
  if(!ownerUid) return; // defense-in-depth; the button is already disabled in this case
  pendingBan = { shareId, ownerUid, ownerLabel, folderName };
  document.getElementById("banModalBody").textContent = t("confirmBanBody")(ownerLabel);
  document.getElementById("banModalBackdrop").classList.add("show");
}
function closeBanModal(){
  document.getElementById("banModalBackdrop").classList.remove("show");
  pendingBan = null;
}

/**
 * Bans the owner and marks the report as handled in one atomic batch,
 * so a report can never end up banned-but-still-pending (or vice versa).
 */
async function confirmBan(){
  if(!pendingBan) return;
  const btn = document.getElementById("confirmBanBtn");
  btn.disabled = true;
  try{
    const batch = writeBatch(db);
    batch.set(doc(db, BANNED_COLLECTION, pendingBan.ownerUid), {
      ownerUid: pendingBan.ownerUid,
      folderName: pendingBan.folderName || null,
      shareId: pendingBan.shareId,
      bannedAt: serverTimestamp()
    });
    batch.update(doc(db, REPORTS_COLLECTION, pendingBan.shareId), { status: REPORT_STATUS_BANNED });
    await batch.commit();
    showToast(t("bannedToast"));
    closeBanModal();
  }catch(err){
    console.error("Ban failed:", err.code || err.message);
    showToast(t("genericError"));
  }finally{
    btn.disabled = false;
  }
}

/* ---------------- Dismiss confirmation modal ---------------- */
let pendingDismissId = null;

function openDismissModal(shareId){
  pendingDismissId = shareId;
  document.getElementById("dismissModalBackdrop").classList.add("show");
}
function closeDismissModal(){
  document.getElementById("dismissModalBackdrop").classList.remove("show");
  pendingDismissId = null;
}

/**
 * Dismisses a report: deletes every reporter record and the report itself in
 * one batch, so the folder becomes visible again and can be reported anew.
 */
async function confirmDismiss(){
  if(!pendingDismissId) return;
  const btn = document.getElementById("confirmDismissBtn");
  btn.disabled = true;
  try{
    const reportRef = doc(db, REPORTS_COLLECTION, pendingDismissId);
    const reportersSnap = await getDocs(collection(db, REPORTS_COLLECTION, pendingDismissId, REPORTERS_SUBCOLLECTION));

    const batch = writeBatch(db);
    reportersSnap.docs.forEach(reporterDoc => batch.delete(reporterDoc.ref));
    batch.delete(reportRef);
    await batch.commit();

    showToast(t("dismissedToast"));
    closeDismissModal();
  }catch(err){
    console.error(err);
    showToast(t("genericError"));
  }finally{
    btn.disabled = false;
  }
}

/* ---------------- Expose functions for inline onclick handlers ---------------- */
Object.assign(window, { closeBanModal, confirmBan, closeDismissModal, confirmDismiss });
