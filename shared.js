/* ============================================================
   SHARED MODULE
   ------------------------------------------------------------
   Loaded by BOTH index.html (landing + auth) and app.html
   (dashboard). Holds everything both pages need so it lives in
   exactly one place:
     - Firebase app / auth / Firestore instances
     - The i18n dictionary + language switcher
     - The toast helper
     - Small string-escaping utilities
   Page-specific logic (auth forms, folders/links/videos) lives
   in auth.js and dashboard.js instead.
   ============================================================ */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { initializeAppCheck, ReCaptchaV3Provider } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js";
import { firebaseConfig, RECAPTCHA_V3_SITE_KEY } from "./firebase-config.js";

const fbApp = initializeApp(firebaseConfig);

/* App Check (reCAPTCHA v3) — يحمي Auth/Firestore من طلبات البوتات
   والسكريبتات الآلية. يعمل فقط لو حطيت مفتاح حقيقي في
   firebase-config.js وفعّلت Enforce من الـ Console (راجع التعليق
   هناك). لو المفتاح لسه القيمة الافتراضية، بنتجاهل التفعيل بدل ما
   نكسر الموقع بخطأ في الـ console. */
if (RECAPTCHA_V3_SITE_KEY && !RECAPTCHA_V3_SITE_KEY.startsWith("PASTE_")) {
  try {
    initializeAppCheck(fbApp, {
      provider: new ReCaptchaV3Provider(RECAPTCHA_V3_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.error("App Check init failed:", err);
  }
}

export const auth = getAuth(fbApp);
export const db = getFirestore(fbApp);
export const googleProvider = new GoogleAuthProvider();

/* علامة خفيفة ومتزامنة في localStorage تخلّي index.html يحوّل المستخدم
   المسجّل فوراً قبل رسم الصفحة الرئيسية. مجرد تلميح UX — الحماية
   الحقيقية في Firebase Auth و firestore.rules. */
export const SESSION_FLAG_KEY = 'moswada-has-session';
onAuthStateChanged(auth, (user) => {
  try {
    if (user) localStorage.setItem(SESSION_FLAG_KEY, '1');
    else localStorage.removeItem(SESSION_FLAG_KEY);
  } catch (err) {
    console.error('Could not update session hint:', err);
  }
});

/* ============================================================
   THEME — light / dark / system, persisted across every page
   ============================================================ */
const THEME_KEY = 'theme-preference';

export function getStoredTheme(){
  return localStorage.getItem(THEME_KEY) || 'system';
}

function resolveTheme(pref){
  if(pref === 'system'){
    return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  return pref;
}

export function applyTheme(pref){
  document.body.setAttribute('data-theme', resolveTheme(pref));
}

export function setTheme(pref){
  localStorage.setItem(THEME_KEY, pref);
  applyTheme(pref);
}

if(window.matchMedia){
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if(getStoredTheme() === 'system') applyTheme('system');
  });
}

/* ============================================================
   i18n — DYNAMIC TEXT DICTIONARY
   (Static markup text lives in the HTML via data-en/data-ar
   attributes; anything generated in JS is translated from here.)
   ============================================================ */
/* ---------- Language defaults ---------- */
const DEFAULT_LANGUAGE = 'ar';
const SUPPORTED_LANGUAGES = ['ar', 'en'];
const LANGUAGE_STORAGE_KEY = 'preferred-language';

/**
 * Returns the saved language, falling back to Arabic when nothing
 * (or an invalid value) is stored.
 * @returns {string}
 */
function getStoredLanguage(){
  const storedLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  return SUPPORTED_LANGUAGES.includes(storedLanguage) ? storedLanguage : DEFAULT_LANGUAGE;
}

// Read at module load so t() is correct even before DOMContentLoaded.
export let currentLang = getStoredLanguage();

const I18N = {
  en: {
    welcomeToast: name => `Welcome back, ${name}`,
    allLinks: 'All Links',
    videosTitle: 'Videos',
    resultCount: n => `${n} saved link${n===1?'':'s'}`,
    playsInApp: 'Plays in-app',
    article: 'Article',
    noNotesYet: 'No notes yet.',
    noNotesYetClick: 'No notes yet — click Remove to edit later from Add link.',
    previewUnavailable: 'Preview unavailable for this source',
    addALink: 'Add a link',
    editLink: 'Edit link',
    untitledFrom: host => `Untitled link from ${host}`,
    previewLoading: 'Fetching page details…',
    addUrlToast: 'Add a URL to save this link',
    linkSavedToast: 'Link saved',
    giveFolderNameToast: 'Give the folder a name',
    folderCreatedToast: name => `Folder "${name}" created`,
    linkRemovedToast: 'Link removed',
    notesSavedToast: 'Notes saved',
    welcomeBackTitle: 'Welcome back',
    createAccountTitle: 'Create your account',
    signInSub: 'Sign in to pick up where you left off.',
    signUpSub: 'Start saving links, notes, and videos in one focused place.',
    signIn: 'Sign In',
    signUpFree: 'Sign Up for Free',
    noAccount: "Don't have an account? ",
    signUpLink: 'Sign up',
    haveAccount: 'Already have an account? ',
    signInLink: 'Sign in',
    validEmail: 'Enter a valid email address.',
    passwordLen: 'Password must be between 8 and 25 characters.',
    enterName: 'Enter your name to create an account.',
    tooManyAttemptsLockout: seconds => `Too many incorrect attempts. Try again in ${seconds} second${seconds===1?'':'s'}.`,
     
    authAccountExists: 'An account already exists with this email using a different sign-in method.',
    authPopupBlocked: 'Your browser blocked the sign-in popup. Please allow popups and try again.',
    enterFullscreen: 'Fullscreen',
    exitFullscreen: 'Exit fullscreen',
    noTimeNotesYet: 'No timestamped notes yet — add one at your favorite moment.',
    invalidTimeToast: 'Enter a valid time, like 1:23',
    emptyTimeNoteToast: 'Write a note to pin at this timestamp',
    timeNoteAddedToast: 'Note pinned to video',
    timeNoteRemovedToast: 'Timestamped note removed',
    currentTimeUnavailable: "Can't read the current time for this video yet",
    deleteTimeNoteTitle: 'Remove note',
    authEmailInUse: 'An account with this email already exists.',
    authBadCreds: 'Incorrect email or password.',
    authTooMany: 'Too many attempts. Try again in a bit.',
    authWeakPassword: 'Choose a stronger password.',
    authGeneric: 'Something went wrong. Please try again.',
    // Settings page
    profileUpdatedToast: 'Profile updated',
    nameRequiredToast: 'Enter a name first',
    requiresRecentLoginToast: 'For your security, sign out and sign back in, then try deleting your account again.',
    accountDeletedToast: 'Account deleted',
    forgotPassword: 'Forgot password?',
    resetEmailPrompt: 'Enter your email above first, then tap "Forgot password?" again.',
    resetEmailSent: "If an account exists for that email, we've sent a reset link.",
    resetEmailSending: 'Sending…', 
    lockControls: 'Lock controls',
    unlockControls: 'Unlock controls',
      
    shareFolder: 'Share folder',
    shareHintActive: 'Anyone with this link can view and add these videos to their own account.',
    shareHintInactive: 'Create a public link so anyone can view this folder\'s videos and add them to their own account if signed in.',
    shareLinkLabel: 'Share link',
    copyLink: 'Copy link',
    stopSharing: 'Stop sharing',
    createShareLink: 'Create share link',
    linkCopiedToast: 'Link copied',
    shareCreatedToast: 'Share link created',
    shareStoppedToast: 'Sharing stopped',
    addToMyList: 'Add to my videos',
    addedToListToast: 'Added to your videos',
    alreadyInListToast: 'Already in your videos',
    addAllToMyList: 'Add all to my videos',
    addingAllToast: 'Adding videos…',
    allAddedToast: n => `${n} video${n===1?'':'s'} added to your videos`,
    allAlreadyInListToast: 'All of these are already in your videos',
    verificationSentToast: 'Verification email sent',
    stillNotVerifiedToast: "Not verified yet — check your inbox (and spam folder).",
    showMoreTags: 'Show more',
    showLessTags: 'Show less',
  // ...existing keys...
    icon: "Icon", color: "Color",
    editTitle: "Edit", saveChanges: "Save changes", cancel: "Cancel",
    updated: "Download updated", editHeading: "Edit a download",
    linkLimitReachedToast: "You've reached the 200 saved links limit. Remove some links to add new ones.",
    playlistImporting: "Importing playlist…",
    playlistImportedToast: (added, skipped) => `Imported ${added} video${added === 1 ? '' : 's'}` + (skipped ? ` (${skipped} already saved)` : ''),
    playlistPartialToast: (added) => `Imported ${added} — stopped at the 200 saved links limit.`,
    playlistTruncatedNote: " Only the first 200 videos were read.",
    playlistNotFoundToast: "Playlist not found. Make sure it is public or unlisted.",
    playlistQuotaToast: "Playlist import is unavailable right now. Please try again later.",
    playlistFailedToast: "Could not import the playlist. Please try again.",
    playlistEmptyToast: "No playable videos found in this playlist.",
    accountBannedError: 'This account has been suspended. Contact support if you believe this is a mistake.',
    reportSubmittedToast: 'Report submitted — this link is now disabled',
    reportAlreadySubmittedToast: 'This folder has already been reported and is under review', 
    deleteFolderBody: (name, count) => count
      ? `"${name}" and its ${count} link${count===1?'':'s'} will be permanently deleted. This cannot be undone.`
      : `"${name}" will be permanently deleted. This cannot be undone.`,
    folderDeletedToast: 'Folder deleted',
    folderMenuLabel: 'Folder options',

  },
  ar: {
    welcomeToast: name => `أهلاً بعودتك يا ${name}`,
    allLinks: 'كل الروابط',
    videosTitle: 'الفيديوهات',
    resultCount: n => `${n} رابط محفوظ`,
    playsInApp: 'يُشغَّل داخل التطبيق',
    article: 'مقالة',
    noNotesYet: 'لا توجد ملاحظات بعد.',
    noNotesYetClick: 'لا توجد ملاحظات بعد — اضغط إزالة لتعديلها لاحقاً من إضافة رابط.',
    previewUnavailable: 'المعاينة غير متاحة لهذا المصدر',
    addALink: 'إضافة رابط',
    editLink: 'تعديل الرابط',
    untitledFrom: host => `رابط بلا عنوان من ${host}`,
    previewLoading: 'جارٍ جلب بيانات الموقع…',
    addUrlToast: 'أضف رابطاً لحفظه',
    linkSavedToast: 'تم حفظ الرابط',
    giveFolderNameToast: 'أعطِ المجلد اسماً',
    folderCreatedToast: name => `تم إنشاء مجلد "${name}"`,
    linkRemovedToast: 'تمت إزالة الرابط',
    notesSavedToast: 'تم حفظ الملاحظات',
    welcomeBackTitle: 'أهلاً بعودتك',
    createAccountTitle: 'أنشئ حسابك',
    signInSub: 'سجّل الدخول لتكمل من حيث توقفت.',
    signUpSub: 'ابدأ بحفظ الروابط والملاحظات والفيديوهات في مكان واحد هادئ.',
    signIn: 'تسجيل الدخول',
    signUpFree: 'إنشاء حساب مجاني',
    noAccount: 'ليس لديك حساب؟ ',
    signUpLink: 'إنشاء حساب',
    haveAccount: 'لديك حساب بالفعل؟ ',
    signInLink: 'تسجيل الدخول',
    validEmail: 'أدخل بريداً إلكترونياً صحيحاً.',
    passwordLen: 'يجب أن تتكوّن كلمة المرور من 8 إلى 25 حرفًا.',
    enterName: 'أدخل اسمك لإنشاء حساب.',
    tooManyAttemptsLockout: seconds => `عدد كبير من المحاولات الخاطئة. حاول مرة أخرى بعد ${seconds} ثانية.`,
     
    authAccountExists: 'يوجد حساب بهذا البريد الإلكتروني بالفعل عبر طريقة تسجيل دخول مختلفة.',
    authPopupBlocked: 'قام المتصفح بحظر نافذة تسجيل الدخول. يرجى السماح بالنوافذ المنبثقة والمحاولة مرة أخرى.',
    enterFullscreen: 'ملء الشاشة',
    exitFullscreen: 'إنهاء ملء الشاشة',
    noTimeNotesYet: 'لا توجد ملاحظات موقوتة بعد — أضف ملاحظة عند لحظتك المفضلة.',
    invalidTimeToast: 'أدخل وقتاً صحيحاً، مثل 1:23',
    emptyTimeNoteToast: 'اكتب ملاحظة لتثبيتها عند هذا الوقت',
    timeNoteAddedToast: 'تم تثبيت الملاحظة على الفيديو',
    timeNoteRemovedToast: 'تمت إزالة الملاحظة الموقوتة',
    currentTimeUnavailable: 'تعذّرت قراءة الوقت الحالي لهذا الفيديو',
    deleteTimeNoteTitle: 'إزالة الملاحظة',
    authEmailInUse: 'يوجد حساب بهذا البريد الإلكتروني بالفعل.',
    authBadCreds: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
    authTooMany: 'محاولات كثيرة جداً. حاول بعد قليل.',
    authWeakPassword: 'اختر كلمة مرور أقوى.',
    authGeneric: 'حدث خطأ ما. حاول مرة أخرى.',
    // Settings page
    profileUpdatedToast: 'تم تحديث الملف الشخصي',
    nameRequiredToast: 'أدخل اسماً أولاً',
    requiresRecentLoginToast: 'لحماية حسابك، سجّل الخروج ثم أعد تسجيل الدخول، وحاول حذف حسابك مرة أخرى.',
    accountDeletedToast: 'تم حذف الحساب',
    forgotPassword: 'نسيت كلمة المرور؟',
    resetEmailPrompt: 'أدخل بريدك الإلكتروني أعلاه أولاً، ثم اضغط "نسيت كلمة المرور؟" مرة أخرى.',
    resetEmailSent: 'إذا كان هناك حساب مرتبط بهذا البريد، فقد أرسلنا رابط إعادة التعيين إليه.',
    resetEmailSending: 'جارٍ الإرسال…',
    lockControls: 'قفل أزرار التحكم',
    unlockControls: 'فتح القفل',
   
    shareFolder: 'مشاركة المجلد',
    shareHintActive: 'أي شخص معه هذا الرابط يقدر يشاهد الفيديوهات ويضيفها إلى حسابه.',
    shareHintInactive: 'أنشئ رابطاً عاماً يقدر أي زائر يفتحه ويشاهد فيديوهات هذا المجلد، ويضيفها لحسابه لو كان مسجل دخول.',
    shareLinkLabel: 'رابط المشاركة',
    copyLink: 'نسخ الرابط',
    stopSharing: 'إيقاف المشاركة',
    createShareLink: 'إنشاء رابط مشاركة',
    linkCopiedToast: 'تم نسخ الرابط',
    shareCreatedToast: 'تم إنشاء رابط المشاركة',
    shareStoppedToast: 'تم إيقاف المشاركة', 
    addToMyList: 'أضف إلى فيديوهاتي',
    addedToListToast: 'تمت إضافته إلى فيديوهاتك',
    alreadyInListToast: 'موجود بالفعل في فيديوهاتك',
    addAllToMyList: 'أضف الكل إلى فيديوهاتي',
    addingAllToast: 'جارٍ إضافة الفيديوهات…',
    allAddedToast: n => `تمت إضافة ${n} فيديو إلى فيديوهاتك`,
    allAlreadyInListToast: 'كل هذه الفيديوهات موجودة بالفعل في فيديوهاتك',
    verificationSentToast: 'تم إرسال رسالة التحقق',
    stillNotVerifiedToast: 'لم يتم التحقق بعد — راجع بريدك الوارد (ومجلد الرسائل غير المرغوب فيها).',
    showMoreTags: 'عرض المزيد',
    showLessTags: 'عرض أقل',
     // ...existing keys...
    icon: "الأيقونة", color: "اللون",
    editTitle: "تعديل", saveChanges: "حفظ التعديلات", cancel: "إلغاء",
    updated: "تم تحديث التنزيل", editHeading: "تعديل تنزيل",
    linkLimitReachedToast: 'لقد وصلت إلى الحد الأقصى (٢٠٠ رابط محفوظ). احذف بعض الروابط لإضافة روابط جديدة.',
    playlistImporting: 'جارٍ استيراد القائمة…',
    playlistImportedToast: (added, skipped) => `تم استيراد ${added} فيديو` + (skipped ? ` (${skipped} محفوظ مسبقاً)` : ''),
    playlistPartialToast: (added) => `تم استيراد ${added} — وتوقف الاستيراد عند حد ٢٠٠ رابط.`,
    playlistTruncatedNote: ' تمت قراءة أول ٢٠٠ فيديو فقط.',
    playlistNotFoundToast: 'لم يتم العثور على القائمة. تأكد أنها عامة أو غير مدرجة.',
    playlistQuotaToast: 'استيراد القوائم غير متاح حالياً. حاول لاحقاً.',
    playlistFailedToast: 'تعذّر استيراد القائمة. حاول مرة أخرى.',
    playlistEmptyToast: 'لا توجد فيديوهات قابلة للتشغيل في هذه القائمة.',
    accountBannedError: 'تم تعليق هذا الحساب. راسل الدعم إذا كنت تعتقد أن هذا خطأ.',
    reportSubmittedToast: 'تم إرسال البلاغ — تم تعطيل هذا الرابط',
    reportAlreadySubmittedToast: 'تم الإبلاغ عن هذا المجلد بالفعل وهو قيد المراجعة',
    deleteFolderBody: (name, count) => count
      ? `سيتم حذف "${name}" و${count} رابط بداخله نهائياً. لا يمكن التراجع عن هذا الإجراء.`
      : `سيتم حذف "${name}" نهائياً. لا يمكن التراجع عن هذا الإجراء.`,
    folderDeletedToast: 'تم حذف المجلد',
    folderMenuLabel: 'خيارات المجلد',
  }
};
export function t(key){ return I18N[currentLang][key]; }

/* ============================================================
   LANGUAGE SWITCHING
   Each page registers its own "dynamic refresh" callback (things
   that need to be redrawn in JS, like the topbar title or link
   grid on the dashboard, or the auth form copy on the auth page)
   via setDynamicTranslationHook(), since the two pages don't
   share the same dynamic content.
   ============================================================ */
let dynamicTranslationHook = null;
export function setDynamicTranslationHook(fn){ dynamicTranslationHook = fn; }

function applyStaticTranslations(lang){
  document.querySelectorAll('[data-en]').forEach(el => {
    const val = el.getAttribute(`data-${lang}`);
    if(val !== null) el.textContent = val;
  });
  document.querySelectorAll('[data-en-placeholder]').forEach(el => {
    const val = el.getAttribute(`data-${lang}-placeholder`);
    if(val !== null) el.placeholder = val;
  });
  document.querySelectorAll('[data-en-title]').forEach(el => {
    const val = el.getAttribute(`data-${lang}-title`);
    if(val !== null) el.title = val;
  });
}

export function setLanguage(lang){
  currentLang = lang;

  const langBtn = document.getElementById('lang-btn');
  const langLabel = langBtn ? langBtn.querySelector('.lang-btn-label') : null;
  if(lang === 'ar'){
    document.documentElement.dir = 'rtl';
    document.documentElement.lang = 'ar';
    if(langLabel) langLabel.textContent = 'English';
  } else {
    document.documentElement.dir = 'ltr';
    document.documentElement.lang = 'en';
    if(langLabel) langLabel.textContent = 'العربية';
  }

  applyStaticTranslations(lang);
  if(dynamicTranslationHook) dynamicTranslationHook();

  localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
}

// Applies the saved theme immediately, wires up the language button
// (present on every page) and applies whichever language the person
// last chose as soon as the DOM is ready.
applyTheme(getStoredTheme());
document.addEventListener('DOMContentLoaded', () => {
  applyTheme(getStoredTheme());
  const langBtn = document.getElementById('lang-btn');
  if(langBtn){
    langBtn.addEventListener('click', () => {
      setLanguage(currentLang === 'en' ? 'ar' : 'en');
    });
  }
  setLanguage(getStoredLanguage());
});

/* ============================================================
   TOAST — small bottom-of-screen confirmation message
   ============================================================ */
let toastTimer;
export function showToast(msg){
  const tt = document.getElementById('toast');
  if(!tt) return;
  tt.textContent = msg;
  tt.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => tt.classList.remove('show'), 2400);
}

/* ============================================================
   STRING ESCAPING — every place we build HTML from user-entered
   text (link titles, tags, notes...) runs it through these first
   to prevent markup/script injection.
   ============================================================ */
export function escapeHtml(str){
  return String(str).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
export function escapeAttr(str){ return escapeHtml(str).replace(/`/g,'&#96;'); }
