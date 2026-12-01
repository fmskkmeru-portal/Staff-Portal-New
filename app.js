/* ============================================================================
   KLINIK KESIHATAN MERU — STAFF PORTAL (PWA)
   ----------------------------------------------------------------------------
   Hosting : GitHub Pages (this folder)
   Sign-in : Firebase Authentication (email + password)
   Data    : Google Sheet, reached through an Apps Script web app

   The page never decides who may see or change anything. It sends the
   Firebase ID token with every request and Apps Script checks it, checks
   the email against the Users sheet, and refuses writes from non-admins.
   Hiding or showing buttons here is convenience only.
   ========================================================================== */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword,
  sendPasswordResetEmail, sendEmailVerification, setPersistence,
  browserLocalPersistence, browserSessionPersistence,
  reauthenticateWithCredential, EmailAuthProvider, updatePassword
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

/* Refuse to run inside someone else's frame (clickjacking). */
if (window.top !== window.self) {
  document.documentElement.style.display = "none";
  try { window.top.location = window.location.href; } catch (e) {}
}

window.__portalStarted = true;
const CFG = window.PORTAL_CONFIG || {};
const looksUnset = v => !v || /PASTE_/.test(String(v));
const CONFIGURED = !looksUnset(CFG.apiUrl) && CFG.firebase && !looksUnset(CFG.firebase.apiKey);

const state = {
  user: null,          // {email, name, role}
  data: null,          // all content collections
  version: null,
  loadedAt: 0,
  users: [],
  pendingCount: 0,
  pendingReg: null,
  pushReady: false,    // server has FCM_SERVICE_ACCOUNT
  loginNotice: null
};

let auth = null;
let fbApp = null;
if (CONFIGURED) { fbApp = initializeApp(CFG.firebase); auth = getAuth(fbApp); }

/* ---------- helpers ---------- */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => "x" + Math.random().toString(36).slice(2, 10);
const isHttpUrl = u => /^https?:\/\//i.test(String(u || "").trim());
const initials = n => String(n).replace(/^(Dr\.|Pn\.|En\.|Tn\.|Cik)\s*/i, "")
  .split(/\s+/).slice(0, 2).map(w => w[0] || "").join("").toUpperCase();

function toast(msg, ms = 2800) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), ms);
}
function setMsg(el, text, kind) {
  el.textContent = text || "";
  el.className = "msg" + (text ? " " + kind : "");
}

/* ---------- server calls ---------- */
async function api(action, payload = {}) {
  const u = auth.currentUser;
  if (!u) throw Object.assign(new Error("Your session has ended. Please sign in again."), { status: 401 });
  const idToken = await u.getIdToken();
  let res;
  try {
    // text/plain keeps this a "simple" request, which Apps Script can answer cross-origin
    res = await fetch(CFG.apiUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({}, payload, { action, idToken }))
    });
  } catch (e) {
    throw new Error("Cannot reach the portal server. Check your internet connection.");
  }
  let body;
  try { body = await res.json(); }
  catch (e) { throw new Error("Unexpected reply from the server. Check that the Apps Script web app is deployed with access set to “Anyone”."); }
  if (!body.ok) {
    const err = Object.assign(new Error(body.error || "Request failed."),
      { status: body.status, code: body.code, emailVerified: body.emailVerified });
    if (body.status === 401 && state.user) {        // token revoked or expired on the server side
      state.loginNotice = body.error;
      signOut(auth);
    }
    throw err;
  }
  return body;
}

/* ============================================================================
   SIGN-IN SCREEN
   ========================================================================== */
function showPanel(id) {
  ["panelLoading", "panelLogin", "panelRegister", "panelRequest", "panelPending", "panelVerify", "panelSetup"]
    .forEach(p => $("#" + p).hidden = p !== id);
  $("#loginScreen").hidden = false;
  $("#app").hidden = true;
}
function showLoading(text) {
  $("#loadingText").textContent = text || "Loading…";
  showPanel("panelLoading");
}
function showLogin() {
  closeAllDialogs();
  showPanel("panelLogin");
  $("#loginFoot").textContent = "For clinic staff only. Sign-ins and changes are logged.";
  setMsg($("#loginMsg"), state.loginNotice, "err");
  state.loginNotice = null;
  showInstallHint();
  setTimeout(() => ($("#email").value ? $("#password") : $("#email")).focus(), 50);
}

const AUTH_ERRORS = {
  "auth/invalid-credential": "Incorrect email or password.",
  "auth/invalid-login-credentials": "Incorrect email or password.",
  "auth/wrong-password": "Incorrect email or password.",
  "auth/user-not-found": "Incorrect email or password.",
  "auth/invalid-email": "Please enter a valid email address.",
  "auth/user-disabled": "This account has been disabled.",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
  "auth/network-request-failed": "No internet connection. Check your network and try again."
};
const authMsg = e => AUTH_ERRORS[e && e.code] || (e && e.message) || "Something went wrong.";

$("#panelLogin").addEventListener("submit", async ev => {
  ev.preventDefault();
  const btn = $("#loginBtn"), msg = $("#loginMsg");
  const email = $("#email").value.trim(), password = $("#password").value;
  if (!email || !password) { setMsg(msg, "Enter your email and password.", "err"); return; }
  setMsg(msg, "");
  btn.disabled = true; btn.textContent = "Signing in…";
  try {
    // On a shared clinic PC leave the box unticked: closing the browser signs you out.
    await setPersistence(auth, $("#remember").checked ? browserLocalPersistence : browserSessionPersistence);
    await signInWithEmailAndPassword(auth, email, password);
    $("#password").value = "";
    // onAuthStateChanged takes it from here
  } catch (e) {
    setMsg(msg, authMsg(e), "err");
  } finally {
    btn.disabled = false; btn.textContent = "Log in";
  }
});

$("#forgotBtn").addEventListener("click", async () => {
  const email = $("#email").value.trim(), msg = $("#loginMsg");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setMsg(msg, "Type your email address above first, then click “Forgot password?” again.", "info");
    $("#email").focus();
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
  } catch (e) {
    if (e.code === "auth/too-many-requests" || e.code === "auth/network-request-failed") { setMsg(msg, authMsg(e), "err"); return; }
  }
  // Same message whether or not the email exists, so this cannot be used to probe for accounts.
  setMsg(msg, "If that email is registered, a password-reset link is on its way. Check your inbox and spam folder.", "ok");
});

/* ============================================================================
   STAFF PROFILE FIELDS
   Used by the registration form, "request access", My Account and the
   administrators' add / edit dialogs. The server re-checks every value.
   ========================================================================== */
const POSITIONS = Array.isArray(CFG.positions) && CFG.positions.length ? CFG.positions : [
  "Pakar Perubatan Keluarga", "Pegawai Perubatan", "Pegawai Pergigian", "Pegawai Farmasi",
  "Penolong Pegawai Perubatan", "Ketua Jururawat / Sister", "Jururawat", "Jururawat Masyarakat",
  "Juruteknologi Makmal Perubatan", "Juru X-Ray", "Juruterapi Pergigian", "Pembantu Pembedahan Pergigian",
  "Pegawai Pemulihan Perubatan", "Pegawai Dietetik", "Penolong Pegawai Kesihatan Persekitaran",
  "Pegawai Tadbir", "Pembantu Tadbir", "Pembantu Perawatan Kesihatan", "Pemandu"];
const UNITS = Array.isArray(CFG.units) && CFG.units.length ? CFG.units : [
  "Outpatient (OPD)", "Emergency & Treatment Room", "Nursing", "Maternal & Child Health", "Pharmacy",
  "Laboratory", "Radiology", "Dental", "Rehabilitation", "Public Health", "Administration"];
const OTHER = "__other";
const PROFILE_FIELDS = ["name", "jawatan", "gred", "unit", "phone", "ext"];
const PROFILE_RULES = {
  name:    { label: "Full name", min: 3 },
  jawatan: { label: "Position", min: 2 },
  gred:    { label: "Grade", re: /^[A-Za-z0-9 ()\/\-]{1,20}$/ },
  unit:    { label: "Unit", min: 2 },
  phone:   { label: "Mobile number", re: /^\+?[0-9][0-9 \-]{7,18}$/ },
  ext:     { label: "Extension", re: /^[0-9]{1,6}$/ }
};

/**
 * p: id prefix · v: current values · opt.required: fields marked *
 * opt.locked: fields shown read-only (staff cannot change their own position, grade, unit)
 */
function profileFieldsHtml(p, v = {}, opt = {}) {
  const req = opt.required || ["name", "jawatan", "unit", "phone"];
  const locked = opt.locked || [];
  const star = k => req.includes(k) ? ' <span class="req">*</span>' : "";
  const ro = (k, label) => `<div class="field"><label>${label}</label><input type="text" value="${esc(v[k] || "—")}" disabled></div>`;
  const text = (k, label, attrs) => locked.includes(k) ? ro(k, label)
    : `<div class="field"><label for="${p}_${k}">${label}${star(k)}</label><input type="text" id="${p}_${k}" value="${esc(v[k] || "")}" ${attrs}></div>`;
  const choose = (k, list, label, ph) => {
    if (locked.includes(k)) return ro(k, label);
    const val = v[k] || "", other = !!val && !list.includes(val);
    return `<div class="field"><label for="${p}_${k}">${label}${star(k)}</label>
      <select id="${p}_${k}" data-other-for="${p}_${k}_other">
        <option value="">— Select —</option>
        ${list.map(o => `<option value="${esc(o)}" ${o === val ? "selected" : ""}>${esc(o)}</option>`).join("")}
        <option value="${OTHER}" ${other ? "selected" : ""}>Other — type it in</option>
      </select>
      <input type="text" id="${p}_${k}_other" maxlength="100" placeholder="${ph}" value="${other ? esc(val) : ""}" ${other ? "" : "hidden"} aria-label="${label}">
    </div>`;
  };
  return `${text("name", "Full name (as in official records)", 'maxlength="120" autocomplete="name" placeholder="e.g. Siti Aminah binti Ahmad"')}
    ${choose("jawatan", POSITIONS, "Position (jawatan)", "Type your position")}
    <div class="field-row">
      ${text("gred", "Grade (gred)", 'maxlength="20" placeholder="e.g. U29" autocapitalize="characters"')}
      ${text("ext", "Extension", 'maxlength="6" inputmode="numeric" placeholder="e.g. 205"')}
    </div>
    ${choose("unit", UNITS, "Unit", "Type your unit")}
    ${text("phone", "Mobile number", 'maxlength="20" inputmode="tel" autocomplete="tel" placeholder="e.g. 012-345 6789"')}`;
}

/* Returns {profile} or {error, el}. Only fields that are on screen and editable are read. */
function readProfile(p, required) {
  const out = {};
  for (const k of PROFILE_FIELDS) {
    const el = document.getElementById(`${p}_${k}`);
    if (!el || el.disabled) continue;
    const viaOther = el.tagName === "SELECT" && el.value === OTHER;
    const src = viaOther ? document.getElementById(`${p}_${k}_other`) : el;
    let v = src.value.trim().replace(/\s+/g, " ");
    if (k === "gred") v = v.toUpperCase();
    const r = PROFILE_RULES[k];
    if (!v) {
      if (required.includes(k) || r.min) return { error: r.label + " is required.", el: src };
      out[k] = "";
      continue;
    }
    if ((r.min && v.length < r.min) || (r.re && !r.re.test(v))) return { error: "Please enter a valid " + r.label.toLowerCase() + ".", el: src };
    out[k] = v;
  }
  return { profile: out };
}
function profileError(res, msgEl) {
  if (msgEl) setMsg(msgEl, res.error, "err"); else toast(res.error);
  if (res.el) { res.el.style.borderColor = "var(--red)"; res.el.focus(); setTimeout(() => res.el.style.borderColor = "", 2500); }
}
document.addEventListener("change", e => {
  const sel = e.target.closest && e.target.closest("select[data-other-for]");
  if (!sel) return;
  const other = document.getElementById(sel.dataset.otherFor);
  other.hidden = sel.value !== OTHER;
  if (!other.hidden) other.focus();
});
const posText = u => (u.jawatan || "—") + (u.gred ? ` (${u.gred})` : "");

/* ----- self-registration ----- */
$("#regProfile").innerHTML = profileFieldsHtml("reg");
$("#showRegister").addEventListener("click", () => {
  showPanel("panelRegister");
  setMsg($("#regMsg"), "");
  if ($("#email").value) $("#regEmail").value = $("#email").value;
  setTimeout(() => $("#reg_name").focus(), 50);
});
$("#showLogin").addEventListener("click", () => showLogin());
$$("[data-signout]").forEach(b => b.addEventListener("click", () => signOut(auth)));

function regChecks() {
  const next = $("#regPw").value, low = next.toLowerCase(), letters = low.replace(/[^a-z]/g, "");
  const parts = ($("#reg_name").value + " " + $("#regEmail").value.split("@")[0])
    .toLowerCase().split(/[\s._\-]+/).filter(w => w.length >= 4 && !/^(binti|bin)$/.test(w));
  return {
    len: next.length >= 10,
    letter: /[A-Za-z]/.test(next),
    numsym: /[^A-Za-z]/.test(next),
    notname: next.length > 0 && !parts.some(w => low.includes(w)) && !BANNED.some(b => low === b || letters === b),
    match: next.length > 0 && next === $("#regPw2").value
  };
}
function updateRegUi() {
  const c = regChecks();
  $$("#regRules li").forEach(li => {
    const ok = !!c[li.dataset.rule];
    li.classList.toggle("met", ok);
    li.querySelector(".mark").textContent = ok ? "✓" : "○";
  });
  $("#regBtn").disabled = !Object.values(c).every(Boolean);
}
["#reg_name", "#regEmail", "#regPw", "#regPw2"].forEach(sel => $(sel).addEventListener("input", updateRegUi));

const REG_ERRORS = {
  "auth/email-already-in-use": "This email already has a login. Go back and log in — or use “Forgot password?”.",
  "auth/operation-not-allowed": "Self-registration is switched off. Ask a portal administrator to add you.",
  "auth/admin-restricted-operation": "Self-registration is switched off. Ask a portal administrator to add you.",
  "auth/weak-password": "That password is too weak."
};

$("#panelRegister").addEventListener("submit", async ev => {
  ev.preventDefault();
  const msg = $("#regMsg"), btn = $("#regBtn");
  const res = readProfile("reg", ["name", "jawatan", "unit", "phone"]);
  if (res.error) { profileError(res, msg); return; }
  const email = $("#regEmail").value.trim().toLowerCase(), pw = $("#regPw").value;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setMsg(msg, "Please enter a valid email address.", "err"); return; }
  if (!Object.values(regChecks()).every(Boolean)) return;
  setMsg(msg, "");
  btn.disabled = true; btn.textContent = "Registering…";
  try {
    await setPersistence(auth, browserSessionPersistence);
    state.pendingReg = res.profile;
    const cred = await createUserWithEmailAndPassword(auth, email, pw);
    try { await sendEmailVerification(cred.user); } catch (e) { /* can be resent from the next screen */ }
    $("#regPw").value = ""; $("#regPw2").value = "";
    // onAuthStateChanged → startSession → sends the access request
  } catch (e) {
    state.pendingReg = null;
    setMsg(msg, REG_ERRORS[e.code] || authMsg(e), "err");
  } finally {
    btn.textContent = "Register";
    updateRegUi();
  }
});

/* signed in to Firebase but no request on the Users sheet yet */
function showRequest(user, error, values) {
  showPanel("panelRequest");
  $("#reqEmail").textContent = user.email;
  $("#reqProfile").innerHTML = profileFieldsHtml("req", values || {});
  setMsg($("#reqMsg"), error || "", "err");
  setTimeout(() => $("#req_name").focus(), 50);
}
$("#panelRequest").addEventListener("submit", async ev => {
  ev.preventDefault();
  const res = readProfile("req", ["name", "jawatan", "unit", "phone"]);
  if (res.error) { profileError(res, $("#reqMsg")); return; }
  $("#reqBtn").disabled = true;
  try {
    await api("register", res.profile);
    showPending(auth.currentUser.emailVerified);
  } catch (e) { setMsg($("#reqMsg"), e.message, "err"); }
  finally { $("#reqBtn").disabled = false; }
});

function showPending(verified) {
  showPanel("panelPending");
  setMsg($("#pendMsg"), "");
  $("#pendEmail").textContent = auth.currentUser ? auth.currentUser.email : "";
  $("#pendVerify").hidden = !!verified;
  $("#pendResend").hidden = !!verified;
}
$("#pendCheck").addEventListener("click", async () => {
  try { await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); } catch (e) {}
  startSession();
});
$("#pendResend").addEventListener("click", async () => {
  try {
    await sendEmailVerification(auth.currentUser);
    setMsg($("#pendMsg"), "Verification email sent to " + auth.currentUser.email + ".", "ok");
  } catch (e) { setMsg($("#pendMsg"), authMsg(e), "err"); }
});

/* ----- email verification ----- */
function showVerify() {
  showPanel("panelVerify");
  setMsg($("#verifyMsg"), "");
}
$("#verifySend").addEventListener("click", async () => {
  try {
    await sendEmailVerification(auth.currentUser);
    setMsg($("#verifyMsg"), "Verification email sent to " + auth.currentUser.email + ". Check spam too.", "ok");
  } catch (e) { setMsg($("#verifyMsg"), authMsg(e), "err"); }
});
$("#verifyContinue").addEventListener("click", async () => {
  try {
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);   // fresh token carries email_verified
    startSession();
  } catch (e) { setMsg($("#verifyMsg"), authMsg(e), "err"); }
});
$("#verifyLogout").addEventListener("click", () => signOut(auth));

/* ============================================================================
   STARTUP
   ========================================================================== */
function boot() {
  if (!CONFIGURED) {
    // config.js still has its placeholders: there is nothing to sign in to
    showPanel("panelSetup");
    $("#loginFoot").textContent = "Portal KK Meru";
    return;
  }
  showLoading("Checking sign-in…");
  onAuthStateChanged(auth, user => {
    if (!user) {
      state.user = null; state.data = null;
      showLogin();
      return;
    }
    if (!state.user) startSession();
  });
}

async function startSession() {
  showLoading("Loading the portal…");
  try {
    const s = await api("session");
    state.user = s.user;
    state.pendingCount = s.pendingCount || 0;
    state.pushReady = !!s.pushReady;
    await loadData();
    enterApp();
  } catch (e) {
    if (e.code === "unverified") { showVerify(); return; }
    if (e.code === "pending") { showPending(e.emailVerified); return; }
    if (e.code === "not_registered") {
      const reg = state.pendingReg;
      state.pendingReg = null;
      if (!reg) { showRequest(auth.currentUser); return; }
      try {
        const r = await api("register", reg);
        if (r.status === "pending") { showPending(auth.currentUser.emailVerified); return; }
        return startSession();                          // already approved earlier
      } catch (e2) {
        showRequest(auth.currentUser, e2.message, reg);
        return;
      }
    }
    state.user = null;
    state.loginNotice = e.message;
    await signOut(auth);           // → onAuthStateChanged(null) → showLogin() with the notice
  }
}

async function loadData() {
  const d = await api("getData");
  state.data = d.data;
  state.version = d.version;
  state.loadedAt = Date.now();
}

const isAdmin = () => !!(state.user && state.user.role === "admin");

function enterApp() {
  $("#loginScreen").hidden = true;
  $("#app").hidden = false;
  const admin = isAdmin();
  $$("[data-admin]").forEach(el => el.hidden = !admin);
  $("#navAccounts").hidden = !admin;
  $("#menuAccounts").hidden = !admin;
  updateWho();
  updatePendingIndicators();
  renderQuickLinks();
  renderAll();
  showTab(tabFromUrl() || "home", false);
  refreshPushSilently();
  updatePushPrompt();
}

function updateWho() {
  const u = state.user;
  $("#whoName").textContent = u.name;
  $("#whoRole").textContent = (u.jawatan ? u.jawatan + ", " : "") + (isAdmin() ? "administrator" : "staff");
  $("#meInitials").textContent = initials(u.name) || "–";
}

function updatePendingIndicators() {
  const n = isAdmin() ? state.pendingCount : 0;
  $("#pendBadge").hidden = !n;
  $("#pendBadge").textContent = n;
  $("#pendingNotice").hidden = !n;
  $("#pendingNoticeText").textContent = n === 1 ? "1 person is waiting for you to approve their registration."
                                                : n + " people are waiting for you to approve their registration.";
}

async function doLogout() {
  // so the next person on a shared computer does not receive this account's notifications
  if (ls.get(PUSH_KEY)) await disablePush().catch(() => {});
  await signOut(auth);            // onAuthStateChanged shows the sign-in screen
}
$("#logoutBtn").addEventListener("click", doLogout);

/* account menu */
const menu = $("#userMenu"), menuBtn = $("#menuBtn");
function closeMenu() { menu.hidden = true; menuBtn.setAttribute("aria-expanded", "false"); }
menuBtn.addEventListener("click", e => {
  e.stopPropagation();
  const open = menu.hidden;
  menu.hidden = !open;
  menuBtn.setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", e => {
  if (!menu.hidden && (!e.target.closest(".menu-wrap") || e.target.closest(".menu button"))) closeMenu();
});

/* Refresh quietly when the app comes back to the foreground after a while,
   so a phone left open overnight shows today's roster, not yesterday's. */
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !state.user || modalOpen()) return;
  if (Date.now() - state.loadedAt < 5 * 60 * 1000) { renderAll(); return; }
  try { await loadData(); renderAll(); } catch (e) { /* api() handles expired sessions */ }
});


/* ============================================================================
   INSTALL TO HOME SCREEN
   ========================================================================== */
const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

let installPrompt = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; showInstallHint(); });
window.addEventListener("appinstalled", () => { installPrompt = null; $("#installFoot").hidden = true; });
$("#installBtn").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  try { await installPrompt.userChoice; } catch (e) {}
  installPrompt = null;
  $("#installFoot").hidden = true;
});

function showInstallHint() {
  if (isStandalone()) return;
  const ua = navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (installPrompt) {
    $("#installText").textContent = "Add the portal to your home screen for quicker access.";
    $("#installBtn").hidden = false;
    $("#installFoot").hidden = false;
  } else if (isIOS) {
    $("#installText").innerHTML = 'To add this to your home screen: tap <strong>Share</strong> in Safari, then <strong>Add to Home Screen</strong>.';
    $("#installBtn").hidden = true;
    $("#installFoot").hidden = false;
  }
}

function tabFromUrl() {
  const t = new URLSearchParams(location.search).get("tab");
  return ["home", "announce", "roster", "forms", "dir", "accounts"].includes(t) ? t : null;
}

/* ============================================================================
   GENERIC DIALOG
   ========================================================================== */
let modalOnSave = null;
function openModal(title, html, onSave, saveLabel = "Save") {
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = html;
  $("#modalSave").textContent = saveLabel;
  $("#modalSave").disabled = false;
  modalOnSave = onSave;
  $("#modal").classList.add("open");
  const first = $("#modalBody input, #modalBody select, #modalBody textarea");
  if (first) setTimeout(() => first.focus(), 50);
}
function closeModal() { $("#modal").classList.remove("open"); modalOnSave = null; }
const modalOpen = () => $("#modal").classList.contains("open") || $("#pwModal").classList.contains("open");
function closeAllDialogs() { closeModal(); $("#pwModal").classList.remove("open"); }

$("#modalCancel").addEventListener("click", closeModal);
$("#modal").addEventListener("mousedown", e => { if (e.target.id === "modal") closeModal(); });
$("#modalSave").addEventListener("click", async () => {
  if (!modalOnSave) return;
  const btn = $("#modalSave"), label = btn.textContent;
  btn.disabled = true; btn.textContent = "Saving…";
  try {
    const keepOpen = await modalOnSave();
    if (!keepOpen) closeModal();
  } catch (e) {
    toast(e.message || "Could not save.", 4500);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
});
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if ($("#pwModal").classList.contains("open")) $("#pwModal").classList.remove("open");
  else closeModal();
});

/* ============================================================================
   MY ACCOUNT
   ========================================================================== */
$("#accountBtn").addEventListener("click", () => {
  const isAdmin = state.user.role === "admin";
  openModal("My account", `
    ${isAdmin ? "" : '<p class="ro-note">You can update your name, mobile number and extension. Your position, grade and unit can only be changed by a portal administrator.</p>'}
    ${profileFieldsHtml("me", state.user, { required: ["name"], locked: isAdmin ? [] : ["jawatan", "gred", "unit"] })}
    <div class="field"><label>Email (sign-in)</label><input type="text" value="${esc(state.user.email)}" disabled></div>
    <div class="field"><label>Access level</label><input type="text" value="${isAdmin ? "Administrator" : "Staff (view only)"}" disabled></div>`,
  async () => {
    const res = readProfile("me", ["name"]);
    if (res.error) { profileError(res); return true; }
    const r = await api("updateMyProfile", res.profile);
    state.user = r.user;
    updateWho();
    toast("Your details have been saved.");
    loadData().then(renderAll).catch(() => {});   // the directory picks up the change
  }, "Save my details");
});

/* ============================================================================
   CHANGE PASSWORD
   ----------------------------------------------------------------------------
   Firebase re-checks the current password, stores the new one, and revokes
   the account's other sessions. Apps Script rejects tokens issued before the
   change, so another device is cut off at its next request.
   ========================================================================== */
const BANNED = ["password","passw0rd","katalaluan","12345678","123456789","1234567890","qwerty","qwertyuiop",
  "abc123","admin","admin123","letmein","welcome","klinik","kesihatan","klinikkesihatan","kkmeru","kkm",
  "meru","malaysia","selangor","klang","hospital","jururawat","doktor","iloveyou"];

function pwChecks(cur, next, confirmPw) {
  const low = next.toLowerCase();
  const parts = (String(state.user ? state.user.name : "") + " " + String(state.user ? state.user.email.split("@")[0] : ""))
    .toLowerCase().split(/[\s._\-]+/).filter(w => w.length >= 4);
  const letters = low.replace(/[^a-z]/g, "");
  return {
    len: next.length >= 10,
    letter: /[A-Za-z]/.test(next),
    numsym: /[^A-Za-z]/.test(next),
    notname: next.length > 0 && !parts.some(w => low.includes(w)) && !BANNED.some(b => low === b || letters === b),
    diff: next.length > 0 && next !== cur,
    match: next.length > 0 && next === confirmPw
  };
}
function pwStrength(pw) {
  if (!pw) return 0;
  let s = 0;
  if (pw.length >= 10) s++;
  if (pw.length >= 14) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/[0-9]/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
  return Math.min(4, Math.max(1, s));
}
function updatePwUi() {
  const c = pwChecks($("#pwCurrent").value, $("#pwNew").value, $("#pwConfirm").value);
  $$("#pwRules li").forEach(li => {
    const ok = !!c[li.dataset.rule];
    li.classList.toggle("met", ok);
    li.querySelector(".mark").textContent = ok ? "✓" : "○";
  });
  $("#pwMeter").className = "meter s" + pwStrength($("#pwNew").value);
  $("#pwSave").disabled = !Object.values(c).every(Boolean) || !$("#pwCurrent").value;
}
["#pwCurrent", "#pwNew", "#pwConfirm"].forEach(s => $(s).addEventListener("input", updatePwUi));
$$("[data-reveal]").forEach(b => b.addEventListener("click", () => {
  const inp = $("#" + b.dataset.reveal), showing = inp.type === "text";
  inp.type = showing ? "password" : "text";
  b.textContent = showing ? "Show" : "Hide";
}));
$("#pwBtn").addEventListener("click", () => {
  ["#pwCurrent", "#pwNew", "#pwConfirm"].forEach(s => { $(s).value = ""; $(s).type = "password"; });
  $$("[data-reveal]").forEach(b => b.textContent = "Show");
  setMsg($("#pwMsg"), "");
  updatePwUi();
  $("#pwModal").classList.add("open");
  setTimeout(() => $("#pwCurrent").focus(), 50);
});
$("#pwCancel").addEventListener("click", () => $("#pwModal").classList.remove("open"));
$("#pwModal").addEventListener("mousedown", e => { if (e.target.id === "pwModal") $("#pwModal").classList.remove("open"); });

$("#pwForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  const msg = $("#pwMsg"), btn = $("#pwSave");
  const cur = $("#pwCurrent").value, next = $("#pwNew").value;
  if (!Object.values(pwChecks(cur, next, $("#pwConfirm").value)).every(Boolean)) return;
  btn.disabled = true; btn.textContent = "Updating…";
  try {
    const u = auth.currentUser;
    await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, cur));
    await updatePassword(u, next);
    setMsg(msg, "Password updated. Other devices have been signed out.", "ok");
    setTimeout(() => { $("#pwModal").classList.remove("open"); toast("Password updated."); }, 1300);
  } catch (e) {
    const m = (e.code === "auth/invalid-credential" || e.code === "auth/wrong-password" || e.code === "auth/invalid-login-credentials")
      ? "Your current password is not correct."
      : e.code === "auth/weak-password" ? "That password is too weak."
      : authMsg(e);
    setMsg(msg, m, "err");
  } finally {
    btn.textContent = "Update password";
    updatePwUi();
  }
});

/* ============================================================================
   CONTENT
   ----------------------------------------------------------------------------
   Every change is saved the moment its dialog is saved — there is no separate
   edit mode. Administrators can change everything; staff can add, change and
   delete only their own leave. The server enforces the same rules.
   ========================================================================== */
const SHIFTS = [["pagi", "Pagi"], ["petang", "Petang"], ["malam", "Malam"], ["cuti", "Cuti"]];
const SHIFT_LABEL = { pagi: "Pagi", petang: "Petang", malam: "Malam", cuti: "Cuti" };
const SHIFT_TIME = { pagi: "8 am to 5 pm", petang: "2 pm to 10 pm", malam: "10 pm to 8 am" };
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const TAGS = [["urgent", "Urgent"], ["circular", "Circular"], ["notice", "Notice"], ["event", "Event"]];
const TAG_LABEL = Object.fromEntries(TAGS);
const LEAVE_TYPES = ["Cuti Tahunan", "Cuti Sakit", "Cuti Kecemasan", "Cuti Bersalin", "Cuti Ganti", "Kursus / Tugas Luar"];
const DOC_CATS = ["Administrative Forms", "Clinical SOP", "MOH Guidelines", "Infection Control", "Pharmacy & Stores"];
const ICON_EDIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
const ICON_DEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

/* ---------- dates (ISO "2026-12-01" in the sheet; older free-text dates still show) ---------- */
const pad = n => String(n).padStart(2, "0");
const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoOf(new Date());
const isISO = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const parseISO = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return isoOf(d); };
const fmtDate = (s, o = { day: "numeric", month: "short", year: "numeric" }) =>
  isISO(s) ? parseISO(s).toLocaleDateString("en-GB", o) : String(s || "");
const fmtRange = l => {
  if (!isISO(l.start)) return l.dates || "";
  const end = l.end || l.start;
  if (end === l.start) return fmtDate(l.start, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  return fmtDate(l.start, { day: "numeric", month: "short" }) + " to " + fmtDate(end);
};
const onLeave = (l, iso) => isISO(l.start) && l.start <= iso && iso <= (l.end || l.start);
const todayIdx = () => (new Date().getDay() + 6) % 7;   // Monday = 0
const whenBox = iso => isISO(iso)
  ? `<div class="when"><strong>${parseISO(iso).getDate()}</strong><span>${parseISO(iso).toLocaleDateString("en-GB", { month: "short" })}</span></div>`
  : "";
const firstName = n => String(n || "").replace(/^(Dr\.?|Prof\.?|Pn\.?|En\.?|Tn\.?|Cik)\s+/i, "")
  .split(/\s+(?:bin|binti|bt\.?|b\.|a\/l|a\/p)\s+/i)[0];

/* ---------- who may change what (the server checks this again) ---------- */
const linkedRow = (coll, rec) => coll === "staff" && String(rec.id).startsWith("acc-");
function canChange(coll, rec) {
  if (isAdmin()) return !linkedRow(coll, rec);
  return coll === "leave" && !!rec.owner && rec.owner === state.user.email;
}
function acts(coll, rec) {
  if (!canChange(coll, rec)) return "";
  return `<span class="icon-act">
    <button type="button" data-coll="${coll}" data-edit="${esc(rec.id)}" aria-label="Edit" title="Edit">${ICON_EDIT}</button>
    <button type="button" class="del" data-coll="${coll}" data-del="${esc(rec.id)}" aria-label="Delete" title="Delete">${ICON_DEL}</button>
  </span>`;
}

/* ---------- filters ---------- */
const ui = { annTag: "", rosterUnit: "", docCat: "", dirUnit: "" };
function renderChips(el, values, key, allLabel, labels = {}) {
  const cur = values.includes(ui[key]) ? ui[key] : "";
  ui[key] = cur;
  el.innerHTML = [["", allLabel], ...values.map(v => [v, labels[v] || v])]
    .map(([v, l]) => `<button type="button" data-chip="${key}" data-val="${esc(v)}" aria-pressed="${v === cur}">${esc(l)}</button>`).join("");
}
const uniq = list => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));

/* ============================================================================
   RENDERING
   ========================================================================== */
function renderAll() {
  if (!state.data || !state.user) return;
  renderBoard(); renderUrgent(); renderHomeAnn(); renderHomeLeave();
  renderAnn(); renderRoster(); renderOncall(); renderLeave(); renderDocs(); renderDir(); renderUnitExt();
  $("#addLeaveBtn").textContent = isAdmin() ? "Add leave" : "Add my leave";
}

/* ---------- the duty board ---------- */
function renderBoard() {
  const now = new Date(), t = todayIdx(), today = todayISO();
  $("#bdWeekday").textContent = now.toLocaleDateString("en-GB", { weekday: "long" });
  $("#bdDate").textContent = now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const h = now.getHours();
  $("#bdHello").textContent = (h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening") + ", " + firstName(state.user.name) + ".";

  $("#lanes").innerHTML = ["pagi", "petang", "malam"].map(sh => {
    const people = state.data.roster.filter(r => r.d[t] === sh);
    return `<div class="lane ${sh}">
      <div class="lane-head"><strong>${SHIFT_LABEL[sh]}</strong><span>${SHIFT_TIME[sh]}</span></div>
      ${people.length ? `<div class="tags">${people.map(p =>
        `<span class="tag-person" title="${esc(p.unit)}${p.ext ? ", ext " + esc(p.ext) : ""}"><i>${esc(initials(p.name))}</i>${esc(p.name)}</span>`).join("")}</div>`
        : '<p class="lane-empty">No one rostered</p>'}
    </div>`;
  }).join("");

  const oc = state.data.oncall.filter(o => isISO(o.date)).sort((a, b) => a.date.localeCompare(b.date));
  const tOc = oc.find(o => o.date === today), next = oc.find(o => o.date > today);
  $("#bfOncall").textContent = tOc ? tOc.officer + (tOc.contact ? ", " + tOc.contact : "")
    : next ? "Next: " + next.officer + " on " + fmtDate(next.date, { weekday: "short", day: "numeric", month: "short" })
    : "Not listed";
  const away = state.data.leave.filter(l => onLeave(l, today)).map(l => l.name);
  $("#bfAway").textContent = away.length ? away.join(", ") : "No one";
}

/* ---------- notices ---------- */
const annSorted = () => state.data.announcements.slice().sort((a, b) =>
  ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || (isISO(a.date) && isISO(b.date) ? b.date.localeCompare(a.date) : 0));

function noticeHTML(a, short) {
  const text = short && a.text && a.text.length > 170 ? a.text.slice(0, 165).trim() + "…" : a.text;
  return `<div class="item notice ${esc(a.tag)}">
    <div class="main">
      <div class="n-meta"><span class="n-type">${esc(TAG_LABEL[a.tag] || a.tag)}</span>
        ${a.date ? `<span>${esc(fmtDate(a.date))}</span>` : ""}${a.pinned ? '<span class="pin">Pinned</span>' : ""}</div>
      <p class="title">${esc(a.title)}</p>
      ${text ? `<p class="body">${esc(text)}</p>` : ""}
    </div>${short ? "" : acts("announcements", a)}
  </div>`;
}

function renderUrgent() {
  const u = annSorted().find(a => a.tag === "urgent" && a.pinned);
  $("#urgentBanner").innerHTML = u ? `<div class="banner urgent" data-tab="announce" role="link" tabindex="0">
      <strong>${esc(u.title)}</strong>${esc((u.text || "").split("\n")[0].slice(0, 200))}</div>` : "";
}

function renderHomeAnn() {
  const sorted = annSorted(), shown = sorted.find(a => a.tag === "urgent" && a.pinned);   // already in the banner
  const list = sorted.filter(a => a !== shown);
  $("#homeAnn").innerHTML = list.slice(0, 4).map(a => noticeHTML(a, true)).join("")
    || '<div class="empty">No notices yet.</div>';
}

function renderAnn() {
  renderChips($("#annChips"), TAGS.map(t => t[0]).filter(t => state.data.announcements.some(a => a.tag === t)), "annTag", "All", TAG_LABEL);
  const q = $("#annSearch").value.trim().toLowerCase();
  const rows = annSorted().filter(a => !ui.annTag || a.tag === ui.annTag)
    .filter(a => !q || (a.title + " " + a.text).toLowerCase().includes(q));
  $("#annList").innerHTML = rows.map(a => noticeHTML(a, false)).join("")
    || `<div class="empty">${q || ui.annTag ? "No notices match." : "No notices yet."}</div>`;
}
$("#annSearch").addEventListener("input", renderAnn);

/* ---------- leave ---------- */
function leaveItem(l, short) {
  const today = onLeave(l, todayISO());
  return `<div class="item${today ? " today" : ""}">
    ${whenBox(l.start)}
    <div class="main"><p class="title">${esc(l.name)}${today ? '<span class="pill">Away today</span>' : ""}</p>
      <p class="sub">${esc(l.type)}, ${esc(fmtRange(l))}</p></div>
    ${short ? "" : acts("leave", l)}
  </div>`;
}
function renderHomeLeave() {
  const t = todayISO(), until = addDays(t, 14);
  const rows = state.data.leave.filter(l => isISO(l.start) && (l.end || l.start) >= t && l.start <= until)
    .sort((a, b) => a.start.localeCompare(b.start));
  $("#homeLeave").innerHTML = rows.map(l => leaveItem(l, true)).join("") || '<div class="empty">No leave recorded for the next two weeks.</div>';
}
function renderLeave() {
  const t = todayISO();
  const dated = state.data.leave.filter(l => isISO(l.start) && (l.end || l.start) >= t).sort((a, b) => a.start.localeCompare(b.start));
  const older = state.data.leave.filter(l => !isISO(l.start));
  $("#leaveList").innerHTML = [...dated, ...older].map(l => leaveItem(l)).join("")
    || '<div class="empty">No current or upcoming leave. Record yours with “Add my leave”.</div>';
}

/* ---------- roster & on call ---------- */
function renderRoster() {
  const t = todayIdx();
  renderChips($("#rosterChips"), uniq(state.data.roster.map(r => r.unit)), "rosterUnit", "All units");
  $("#rosterHead").innerHTML = "<th>Staff</th>" + DAY_NAMES.map((d, i) => `<th class="${i === t ? "today" : ""}">${d}${i === t ? " (today)" : ""}</th>`).join("")
    + (isAdmin() ? "<th></th>" : "");
  const rows = state.data.roster.filter(r => !ui.rosterUnit || r.unit === ui.rosterUnit);
  $("#rosterBody").innerHTML = rows.map(r => `<tr>
      <td><strong>${esc(r.name)}</strong><span>${esc(r.unit)}${r.ext ? ", ext " + esc(r.ext) : ""}</span></td>
      ${r.d.map((v, i) => `<td class="${i === t ? "today" : ""}"><span class="shift ${esc(v)}">${esc(SHIFT_LABEL[v] || v)}</span></td>`).join("")}
      ${isAdmin() ? `<td>${acts("roster", r)}</td>` : ""}
    </tr>`).join("") || `<tr><td colspan="9" class="empty">No one on the roster yet.</td></tr>`;
}

function renderOncall() {
  const t = todayISO();
  const dated = state.data.oncall.filter(o => isISO(o.date) && o.date >= t).sort((a, b) => a.date.localeCompare(b.date));
  const older = state.data.oncall.filter(o => !isISO(o.date));
  $("#oncallList").innerHTML = [...dated, ...older].map(o => `<div class="item${o.date === t ? " today" : ""}">
      ${whenBox(o.date)}
      <div class="main"><p class="title">${esc(o.officer)}${o.date === t ? '<span class="pill">Today</span>' : ""}</p>
        <p class="sub">${isISO(o.date) ? esc(fmtDate(o.date, { weekday: "long" })) : esc(o.date)}${o.contact ? ", " + esc(o.contact) : ""}</p></div>
      ${acts("oncall", o)}
    </div>`).join("") || '<div class="empty">No upcoming on-call dates.</div>';
}
$("#printBtn").addEventListener("click", () => window.print());

/* ---------- documents ---------- */
function renderDocs() {
  renderChips($("#docChips"), uniq(state.data.docs.map(d => d.cat)), "docCat", "All");
  const q = $("#docSearch").value.trim().toLowerCase();
  const rows = state.data.docs.filter(d => !ui.docCat || d.cat === ui.docCat)
    .filter(d => !q || (d.name + " " + d.cat).toLowerCase().includes(q));
  const ext = e => ["pdf", "docx", "xlsx"].includes(e) ? e : "other";
  $("#docList").innerHTML = rows.map(d => `<div class="item">
      <div class="ftype ${ext(d.ext)}">${esc(ext(d.ext) === "other" ? "FILE" : d.ext.toUpperCase())}</div>
      <div class="main"><p class="title">${esc(d.name)}</p>
        <p class="sub">${esc(d.cat)}${d.upd ? ", updated " + esc(fmtDate(d.upd)) : ""}${d.size ? ", " + esc(d.size) : ""}</p></div>
      <div class="end">${isHttpUrl(d.url)
        ? `<a class="btn sm ghost" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">Open</a>`
        : '<span class="meta">No link yet</span>'}${acts("docs", d)}</div>
    </div>`).join("") || `<div class="empty">${q || ui.docCat ? "No documents match." : "No documents yet."}</div>`;
}
$("#docSearch").addEventListener("input", renderDocs);

/* ---------- directory ---------- */
function renderDir() {
  renderChips($("#dirChips"), uniq(state.data.staff.map(s => s.unit)), "dirUnit", "All units");
  const q = $("#dirSearch").value.trim().toLowerCase();
  const rows = state.data.staff.filter(s => !ui.dirUnit || s.unit === ui.dirUnit)
    .filter(s => !q || [s.name, s.role, s.unit, s.ext].join(" ").toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  $("#dirList").innerHTML = rows.map(s => `<div class="person">
      <span class="avatar">${esc(initials(s.name))}</span>
      <div class="who"><div class="n">${esc(s.name)}</div><div class="r">${esc(s.role)}</div>
        <div class="x">${s.ext ? "Ext " + esc(s.ext) : ""}<span>${s.ext && s.unit ? ", " : ""}${esc(s.unit)}</span></div></div>
      ${linkedRow("staff", s) ? (isAdmin() ? '<button type="button" class="link" data-tab="accounts" title="Change in Staff accounts">Manage</button>' : "") : acts("staff", s)}
    </div>`).join("") || `<div class="empty">${q || ui.dirUnit ? "No one matches." : "No staff listed yet."}</div>`;
}
$("#dirSearch").addEventListener("input", renderDir);

function renderUnitExt() {
  $("#unitExt").innerHTML = state.data.unitExt.map(u => `<div class="item">
      <div class="main"><p class="title">${esc(u.unit)}</p></div>
      <div class="end"><strong>${esc(u.ext)}</strong>${acts("unitExt", u)}</div>
    </div>`).join("") || '<div class="empty">No unit extensions listed.</div>';
}

function renderQuickLinks() {
  const links = (Array.isArray(CFG.quickLinks) ? CFG.quickLinks : []).filter(l => isHttpUrl(l.url));
  $("#qlinksWrap").hidden = !links.length;
  $("#qlinks").innerHTML = links.map(l =>
    `<a class="qlink" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${l.icon ? `<span aria-hidden="true">${esc(l.icon)}</span>` : ""}${esc(l.label)}</a>`).join("");
}

/* ============================================================================
   EDIT DIALOGS (one schema per section)
   ========================================================================== */
const SCHEMAS = {
  announcements: { label: "notice", fields: [
    { key: "title", label: "Title", type: "text", required: true },
    { key: "tag", label: "Type", type: "select", options: TAGS },
    { key: "date", label: "Date", type: "date", def: () => todayISO() },
    { key: "text", label: "Details", type: "textarea" },
    { key: "pinned", label: "Pin to the top of the notices", type: "checkbox" },
    { key: "notify", label: "Send a notification to staff phones and laptops", type: "checkbox", transient: true, defNew: true }
  ]},
  roster: { label: "roster entry", fields: [
    { key: "name", label: "Staff name", type: "text", required: true },
    { key: "unit", label: "Unit", type: "text", required: true },
    { key: "ext", label: "Extension", type: "text" },
    { key: "d", label: "Shifts", type: "shifts" },
    { key: "notify", label: "Tell staff the roster has changed", type: "checkbox", transient: true }
  ]},
  oncall: { label: "on-call date", fields: [
    { key: "date", label: "Date", type: "date", required: true },
    { key: "officer", label: "Medical officer", type: "text", required: true },
    { key: "contact", label: "Contact", type: "text" },
    { key: "notify", label: "Tell staff the on-call list has changed", type: "checkbox", transient: true }
  ]},
  leave: { label: "leave", fields: [
    { key: "name", label: "Staff name", type: "text", required: true, adminOnly: true },
    { key: "type", label: "Type of leave", type: "select", options: LEAVE_TYPES.map(x => [x, x]) },
    { key: "start", label: "First day", type: "date", required: true, def: () => todayISO() },
    { key: "end", label: "Last day", type: "date", hint: "Leave empty for a single day" }
  ]},
  docs: { label: "document", fields: [
    { key: "name", label: "Document name", type: "text", required: true },
    { key: "cat", label: "Category", type: "select", options: DOC_CATS.map(x => [x, x]) },
    { key: "ext", label: "File type", type: "select", options: [["pdf", "PDF"], ["docx", "Word"], ["xlsx", "Excel"], ["other", "Other"]] },
    { key: "url", label: "Link (Google Drive share link or similar)", type: "text", url: true, placeholder: "https://" },
    { key: "upd", label: "Last updated", type: "date", def: () => todayISO() },
    { key: "size", label: "File size", type: "text", placeholder: "e.g. 1.2 MB" }
  ]},
  staff: { label: "person", fields: [
    { key: "name", label: "Full name", type: "text", required: true },
    { key: "role", label: "Position", type: "text", required: true },
    { key: "unit", label: "Unit", type: "text", required: true },
    { key: "ext", label: "Extension", type: "text" }
  ]},
  unitExt: { label: "unit extension", fields: [
    { key: "unit", label: "Unit or counter", type: "text", required: true },
    { key: "ext", label: "Extension", type: "text", required: true }
  ]}
};

function fieldHtml(f, v) {
  const star = f.required ? ' <span class="req">*</span>' : "";
  if (f.type === "checkbox")
    return `<div class="field"><label class="chk"><input type="checkbox" data-k="${f.key}" ${v ? "checked" : ""}> ${esc(f.label)}</label></div>`;
  if (f.type === "textarea")
    return `<div class="field"><label>${esc(f.label)}${star}</label><textarea data-k="${f.key}" maxlength="4000">${esc(v)}</textarea></div>`;
  if (f.type === "select") {
    const opts = f.options.some(o => o[0] === v) || !v ? f.options : [...f.options, [v, v]];
    return `<div class="field"><label>${esc(f.label)}${star}</label><select data-k="${f.key}">${
      opts.map(o => `<option value="${esc(o[0])}" ${String(v) === o[0] ? "selected" : ""}>${esc(o[1])}</option>`).join("")}</select></div>`;
  }
  if (f.type === "date")
    return `<div class="field"><label>${esc(f.label)}${star}</label><input type="date" data-k="${f.key}" value="${isISO(v) ? v : ""}">${
      f.hint ? `<span class="cell-sub">${esc(f.hint)}</span>` : ""}${v && !isISO(v) ? `<span class="cell-sub">Previously: ${esc(v)}</span>` : ""}</div>`;
  if (f.type === "shifts")
    return `<div class="field"><label>${esc(f.label)}</label>
      <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px;">${
        DAY_NAMES.map((d, i) => `<div><div class="small" style="text-align:center;margin-bottom:3px;">${d}</div>
          <select data-shift="${i}" style="padding:7px 2px;font-size:12.5px;" aria-label="${d}">${
            SHIFTS.map(s => `<option value="${s[0]}" ${(v && v[i]) === s[0] ? "selected" : ""}>${s[1]}</option>`).join("")
          }</select></div>`).join("")}</div></div>`;
  return `<div class="field"><label>${esc(f.label)}${star}</label>
    <input type="text" data-k="${f.key}" maxlength="${f.url ? 2000 : 300}" value="${esc(v)}" placeholder="${esc(f.placeholder || "")}"></div>`;
}

function openEditor(coll, id) {
  const schema = SCHEMAS[coll];
  const rec = id ? state.data[coll].find(r => r.id === id) : null;
  if (id && !rec) { toast("That entry no longer exists."); return; }
  const fields = schema.fields.filter(f => !f.adminOnly || isAdmin());
  const html = fields.map(f => {
    let v = rec ? rec[f.key] : "";
    if (f.transient) v = rec ? false : !!f.defNew;
    else if (!rec && f.type === "shifts") v = ["pagi", "pagi", "pagi", "pagi", "pagi", "cuti", "cuti"];
    else if (!rec && f.def) v = f.def();
    else if (!rec && f.type === "select") v = f.options[0][0];
    return fieldHtml(f, v);
  }).join("");
  const title = rec ? "Edit " + schema.label : coll === "leave" && !isAdmin() ? "Add my leave" : "New " + schema.label;

  openModal(title.charAt(0).toUpperCase() + title.slice(1), html, async () => {
    const out = {};
    let notify = false;
    for (const f of fields) {
      if (f.type === "shifts") { out.d = $$("#modalBody [data-shift]").map(s => s.value); continue; }
      const el = $(`#modalBody [data-k="${f.key}"]`);
      const v = f.type === "checkbox" ? el.checked : el.value.trim();
      if (f.transient) { notify = v; continue; }
      if (f.required && !v) { el.focus(); toast(f.label + " is required."); return true; }
      if (f.url && v && !isHttpUrl(v)) { el.focus(); toast("The link must start with https://"); return true; }
      out[f.key] = v;
    }
    if (coll === "leave" && out.end && out.end < out.start) { toast("The last day must be on or after the first day."); return true; }
    const item = Object.assign({}, rec || {}, out);
    const n = coll === "announcements" ? { announce: notify } : (coll === "roster" || coll === "oncall") ? { roster: notify } : undefined;
    const r = await api("saveItem", { collection: coll, item, notify: n });
    state.data = r.data; state.version = r.version; state.loadedAt = Date.now();
    renderAll();
    const sent = notify ? (r.pushed ? ` Notification sent to ${r.pushed} device${r.pushed === 1 ? "" : "s"}.`
      : r.pushReady ? " No devices have notifications turned on yet." : " Notifications are not set up yet.") : "";
    toast((rec ? "Saved." : "Added.") + sent, sent ? 5000 : 2500);
  }, rec ? "Save" : coll === "leave" ? "Add leave" : "Add");
}

async function delRec(coll, id) {
  const rec = state.data[coll].find(r => r.id === id);
  const what = rec ? (rec.title || rec.name || rec.officer || rec.unit) : "this entry";
  if (!confirm(`Delete “${what}”? This cannot be undone.`)) return;
  try {
    const r = await api("deleteItem", { collection: coll, id });
    state.data = r.data; state.version = r.version; state.loadedAt = Date.now();
    renderAll();
    toast("Deleted.");
  } catch (e) { toast(e.message, 5000); }
}

/* ============================================================================
   NAVIGATION, CLICKS
   ========================================================================== */
function showTab(id, scroll = true) {
  if (id === "accounts" && !isAdmin()) id = "home";
  if (!$("#" + id) || !$("#" + id).classList.contains("page")) id = "home";
  $$(".page").forEach(p => p.hidden = p.id !== id);
  $$(".topnav [data-tab], .bottomnav [data-tab]").forEach(b =>
    b.dataset.tab === id ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  if (id === "accounts") loadAccounts();
  try { history.replaceState(null, "", id === "home" ? location.pathname : location.pathname + "?tab=" + id); } catch (e) {}
  if (scroll) window.scrollTo({ top: 0, behavior: "auto" });
}

document.addEventListener("click", e => {
  const add = e.target.closest("[data-add]");
  if (add) return openEditor(add.dataset.add, null);
  const ed = e.target.closest("[data-edit]");
  if (ed) return openEditor(ed.dataset.coll, ed.dataset.edit);
  const dl = e.target.closest("[data-del]");
  if (dl) return delRec(dl.dataset.coll, dl.dataset.del);
  const chip = e.target.closest("[data-chip]");
  if (chip) { ui[chip.dataset.chip] = chip.dataset.val; return renderAll(); }
  const acc = e.target.closest("[data-acc]");
  if (acc) return accountAction(acc.dataset.acc, acc.dataset.email);
  const go = e.target.closest("[data-tab]");
  if (go && state.user) return showTab(go.dataset.tab);
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") closeMenu();
  if (e.key === "Enter" && e.target.matches && e.target.matches(".banner[data-tab]")) showTab(e.target.dataset.tab);
});

/* "Today" stays today: redraw when the date changes while the portal is open. */
let shownDay = todayISO();
setInterval(() => { if (todayISO() !== shownDay) { shownDay = todayISO(); renderAll(); } }, 60000);


/* ============================================================================
   STAFF ACCOUNTS (administrators)
   ========================================================================== */
async function loadAccounts() {
  $("#accBody").innerHTML = '<tr><td colspan="7" class="empty">Loading…</td></tr>';
  try { state.users = (await api("listUsers")).users; }
  catch (e) { $("#accBody").innerHTML = `<tr><td colspan="7" class="empty">${esc(e.message)}</td></tr>`; return; }
  renderAccounts();
}
$("#reloadAccountsBtn").addEventListener("click", loadAccounts);
$("#accSearch").addEventListener("input", renderAccounts);
$("#accUnit").addEventListener("change", renderAccounts);

function renderAccounts() {
  const pend = state.users.filter(u => u.status === "pending");
  state.pendingCount = pend.length;
  updatePendingIndicators();
  $("#pendCount").textContent = pend.length ? pend.length + " waiting" : "";
  $("#pendBody").innerHTML = pend.length ? pend.map(u => `<tr>
      <td><strong>${esc(u.name)}</strong><span class="cell-sub">${esc(u.email)}${u.verified ? "" : " · email not verified yet"}</span></td>
      <td>${esc(posText(u))}</td><td>${esc(u.unit || "—")}</td>
      <td style="white-space:nowrap;">${esc(u.phone || "—")}${u.ext ? `<span class="cell-sub">Ext ${esc(u.ext)}</span>` : ""}</td>
      <td class="small" style="white-space:nowrap;">${esc(u.added || "")}</td>
      <td><span class="row-actions">
        <button class="btn sm" data-acc="approve-staff" data-email="${esc(u.email)}">Approve</button>
        <button class="btn sm ghost" data-acc="approve-admin" data-email="${esc(u.email)}">Approve as admin</button>
        <button class="btn sm danger" data-acc="reject" data-email="${esc(u.email)}">Reject</button>
      </span></td></tr>`).join("")
    : '<tr><td colspan="6" class="empty">No one is waiting for approval.</td></tr>';

  const units = [...new Set(state.users.map(u => u.unit).filter(Boolean))].sort();
  const curUnit = $("#accUnit").value;
  $("#accUnit").innerHTML = '<option value="">All units</option>' + units.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join("");
  if (units.includes(curUnit)) $("#accUnit").value = curUnit;
  const q = $("#accSearch").value.trim().toLowerCase(), fu = $("#accUnit").value;
  const rows = state.users.filter(u => u.status !== "pending")
    .filter(u => !fu || u.unit === fu)
    .filter(u => !q || [u.name, u.email, u.jawatan, u.gred, u.unit, u.phone, u.ext].join(" ").toLowerCase().includes(q))
    .sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  $("#accCount").textContent = state.users.filter(u => u.active && u.status !== "pending" && u.status !== "rejected").length + " active";
  $("#accBody").innerHTML = rows.length ? rows.map(u => {
    const me = u.email === state.user.email;
    const who = `<td><strong>${esc(u.name)}</strong>${me ? ' <span class="small">(you)</span>' : ""}<span class="cell-sub">${esc(u.email)}</span></td>
      <td>${esc(posText(u))}</td><td>${esc(u.unit || "—")}</td>
      <td style="white-space:nowrap;">${esc(u.phone || "—")}${u.ext ? `<span class="cell-sub">Ext ${esc(u.ext)}</span>` : ""}</td>`;
    if (u.status === "rejected") {
      return `<tr>${who}<td>—</td>
        <td><span class="status rej">Rejected</span></td><td><span class="row-actions">
        <button class="btn sm ghost" data-acc="approve-staff" data-email="${esc(u.email)}">Approve after all</button></span></td></tr>`;
    }
    const status = !u.active ? '<span class="status off">Disabled</span>'
      : u.lastSeen ? `<span class="status on">Active</span><div class="small">Last seen ${esc(u.lastSeen)}</div>`
      : '<span class="status wait">Awaiting first sign-in</span>';
    const btns = [`<button class="btn sm" data-acc="edit" data-email="${esc(u.email)}">Edit details</button>`];
    if (u.active) btns.push(`<button class="btn sm ghost" data-acc="reset" data-email="${esc(u.email)}">Send password email</button>`);
    if (!me) {
      btns.push(u.active
        ? `<button class="btn sm danger" data-acc="disable" data-email="${esc(u.email)}">Disable</button>`
        : `<button class="btn sm" data-acc="enable" data-email="${esc(u.email)}">Enable</button>`);
    }
    return `<tr>${who}<td>${u.role === "admin" ? "Administrator" : "Staff"}${u.jawatan ? "" : '<span class="cell-sub">No position yet — not in directory</span>'}</td><td>${status}</td>
      <td><span class="row-actions">${btns.join("")}</span></td></tr>`;
  }).join("") : '<tr><td colspan="7" class="empty">No accounts found.</td></tr>';
}

$("#addAccountBtn").addEventListener("click", () => {
  openModal("Add staff account", `
    <div class="field"><label for="naEmail">Email address (used to sign in) <span class="req">*</span></label><input type="email" id="naEmail" maxlength="200" placeholder="name@moh.gov.my"></div>
    ${profileFieldsHtml("na", {}, { required: ["name", "jawatan", "unit"] })}
    <div class="field"><label for="naRole">Access level</label>
      <select id="naRole"><option value="staff">Staff — view only (right for almost everyone)</option>
      <option value="admin">Administrator — can edit content and manage accounts</option></select></div>
    <p class="small" style="margin:0;">They will receive an email with a link to choose their own password.
      Ask them to check their spam folder if it does not arrive within a few minutes.</p>`,
  async () => {
    const email = $("#naEmail").value.trim().toLowerCase(), role = $("#naRole").value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast("Please enter a valid email address."); $("#naEmail").focus(); return true; }
    const res = readProfile("na", ["name", "jawatan", "unit"]);
    if (res.error) { profileError(res); return true; }
    if (role === "admin" && !confirm(`Give ${res.profile.name} ADMINISTRATOR access? They will be able to edit all content and every staff record.`)) return true;
    const r = await api("addUser", Object.assign({ email, role }, res.profile));
    state.users = r.users;
    renderAccounts();
    toast(r.note, 7000);
  }, "Add account");
});

async function accountAction(kind, email) {
  const u = state.users.find(x => x.email === email);
  if (!u) return;
  if (kind === "edit") {
    const me = email === state.user.email;
    openModal("Edit staff details", `
      <div class="field"><label>Email (sign-in)</label><input type="text" value="${esc(u.email)}" disabled></div>
      ${profileFieldsHtml("ed", u, { required: ["name", "jawatan", "unit"] })}
      <div class="field"><label for="edRole">Access level</label>
        <select id="edRole" ${me ? "disabled" : ""}>
          <option value="staff" ${u.role !== "admin" ? "selected" : ""}>Staff — view only</option>
          <option value="admin" ${u.role === "admin" ? "selected" : ""}>Administrator — can edit content and every staff record</option>
        </select>${me ? '<p class="small" style="margin:5px 0 0;">You cannot change your own access level.</p>' : ""}</div>`,
    async () => {
      const res = readProfile("ed", ["name", "jawatan", "unit"]);
      if (res.error) { profileError(res); return true; }
      const patch = Object.assign({ email }, res.profile);
      if (!me) {
        patch.role = $("#edRole").value;
        if (patch.role === "admin" && u.role !== "admin" &&
            !confirm(`Give ${res.profile.name} ADMINISTRATOR access? They will be able to edit all content and every staff record.`)) return true;
      }
      state.users = (await api("updateUser", patch)).users;
      if (me) { Object.assign(state.user, res.profile); updateWho(); }
      renderAccounts();
      toast("Staff details updated.");
      loadData().then(renderAll).catch(() => {});
    }, "Save details");
    return;
  }
  if (kind === "approve-staff" || kind === "approve-admin" || kind === "reject") {
    const role = kind === "approve-admin" ? "admin" : "staff";
    const q = kind === "reject"
      ? `Reject ${u.name} (${u.email})? They will not be able to use the portal.`
      : `Approve ${u.name} (${u.email}) as ${role === "admin" ? "an ADMINISTRATOR — full editing and account rights" : "staff (view only)"}?\n\nOnly approve people you recognise as clinic staff.`;
    if (!confirm(q)) return;
    try {
      state.users = (await api(kind === "reject" ? "rejectUser" : "approveUser", { email, role })).users;
      renderAccounts();
      toast(kind === "reject" ? "Request rejected." : u.name + " approved — they have been emailed.");
    } catch (e) { toast(e.message, 5000); }
    return;
  }
  const confirmText = {
    reset: `Send ${u.email} an email with a link to set a new password?\n\nTheir current password keeps working until they use the link.`,
    admin: `Give ${u.name} administrator access? They will be able to edit all content and manage accounts.`,
    staff: `Change ${u.name} to staff (view only)?`,
    disable: `Disable ${u.name}? They will be blocked from the portal immediately.`,
    enable: `Re-enable ${u.name}?`
  }[kind];
  if (!confirm(confirmText)) return;
  try {
    if (kind === "reset") {
      toast((await api("resetPassword", { email })).note, 6000);
      return;
    }
    const patch = kind === "admin" || kind === "staff" ? { role: kind } : { active: kind === "enable" };
    state.users = (await api("updateUser", Object.assign({ email }, patch))).users;
    renderAccounts();
    toast("Account updated.");
  } catch (e) { toast(e.message, 5000); }
}

/* Staff database → CSV that opens cleanly in Excel / Google Sheets. */
$("#exportStaffBtn").addEventListener("click", () => {
  const cell = (v, isPhone) => {
    let t = String(v == null ? "" : v);
    // text starting with = + - @ would run as a formula in Excel; a phone number like +6012… is left alone
    if (/^[=+\-@\t\r]/.test(t) && !(isPhone && /^\+?[0-9][0-9 \-]*$/.test(t))) t = "'" + t;
    return '"' + t.replace(/"/g, '""') + '"';
  };
  const head = ["Name", "Email", "Position", "Grade", "Unit", "Mobile", "Extension", "Access", "Status", "Registered", "Last sign-in"];
  const rows = state.users.slice().sort((a, b) => (a.unit || "").localeCompare(b.unit || "") || a.name.localeCompare(b.name))
    .map(u => [u.name, u.email, u.jawatan, u.gred, u.unit, u.phone, u.ext,
      u.role === "admin" ? "Administrator" : "Staff",
      u.status === "pending" ? "Pending" : u.status === "rejected" ? "Rejected" : u.active ? "Active" : "Disabled",
      u.added, u.lastSeen].map((v, i) => cell(v, i === 5)).join(","));
  const csv = "\ufeff" + [head.map(h => cell(h)).join(","), ...rows].join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = "kk-meru-staff-" + new Date().toISOString().slice(0, 10) + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast("Staff list exported — " + state.users.length + " records.");
});

$("#loadAuditBtn").addEventListener("click", async () => {
  $("#auditBody").innerHTML = '<tr><td colspan="4" class="empty">Loading…</td></tr>';
  try {
    const { entries } = await api("getAudit");
    $("#auditBody").innerHTML = entries.length ? entries.map(e =>
      `<tr><td style="white-space:nowrap;">${esc(e.time)}</td><td>${esc(e.email)}</td><td>${esc(e.action)}</td><td class="small">${esc(e.detail)}</td></tr>`
    ).join("") : '<tr><td colspan="4" class="empty">No activity yet.</td></tr>';
  } catch (e) {
    $("#auditBody").innerHTML = `<tr><td colspan="4" class="empty">${esc(e.message)}</td></tr>`;
  }
});


/* ============================================================================
   PUSH NOTIFICATIONS (Firebase Cloud Messaging)
   ----------------------------------------------------------------------------
   Each device that switches notifications on sends its FCM token to Apps
   Script ("Devices" sheet). Apps Script pushes to those tokens when an admin
   saves a new announcement or a roster change, or someone registers.
   sw.js draws the notification when the portal is closed or in the
   background; onForegroundMessage() handles it while the portal is on screen.
   ========================================================================== */
const PUSH_KEY = "kk_push_token", PREF_KEY = "kk_push_prefs", PROMPT_KEY = "kk_push_later";
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const pushPrefs = () => { try { return Object.assign({ ann: "all", roster: true }, JSON.parse(ls.get(PREF_KEY) || "{}")); } catch (e) { return { ann: "all", roster: true }; } };
const pushConfigured = () => CONFIGURED && !looksUnset(CFG.firebase.messagingSenderId) && !looksUnset(CFG.vapidKey);
const onIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

let fcm = null, messaging = null;
async function loadMessaging() {
  if (messaging) return messaging;
  fcm = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js");
  if (!(await fcm.isSupported())) throw Object.assign(new Error("unsupported"), { code: "unsupported" });
  messaging = fcm.getMessaging(fbApp);
  fcm.onMessage(messaging, onForegroundMessage);
  return messaging;
}

/** "ok" | "unconfigured" | "ios-install" | "unsupported" | "denied" */
async function pushSupport() {
  if (!pushConfigured()) return "unconfigured";
  if (onIOS() && !isStandalone()) return "ios-install";
  if (!("serviceWorker" in navigator) || !("Notification" in window) || !("PushManager" in window)) return "unsupported";
  try { await loadMessaging(); } catch (e) { return "unsupported"; }
  if (Notification.permission === "denied") return "denied";
  return "ok";
}

function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (onIOS() && /Macintosh/.test(ua)) ? "iPad"
    : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android phone" : "Android tablet")
    : /Windows/.test(ua) ? "Windows PC" : /Macintosh/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "Chromebook"
    : /Linux/.test(ua) ? "Linux PC" : "Device";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
  return os + " · " + br + (isStandalone() ? " (app)" : "");
}

async function deviceToken() {
  await loadMessaging();
  const reg = await navigator.serviceWorker.register("sw.js");
  await navigator.serviceWorker.ready;
  return fcm.getToken(messaging, { vapidKey: CFG.vapidKey, serviceWorkerRegistration: reg });
}

async function enablePush(prefs) {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    throw new Error(perm === "denied"
      ? "Notifications were blocked. Allow them in the browser's site settings, then try again."
      : "Notification permission was not given.");
  }
  const token = await deviceToken();
  if (!token) throw new Error("This browser did not give a notification token. Try again, or use Chrome / Edge / Safari.");
  const old = ls.get(PUSH_KEY);
  if (old && old !== token) await api("unregisterDevice", { token: old }).catch(() => {});
  const r = await api("registerDevice", Object.assign({ token, label: deviceLabel() }, prefs));
  ls.set(PUSH_KEY, token);
  ls.set(PREF_KEY, JSON.stringify(prefs));
  state.pushReady = !!r.pushReady;
  updatePushPrompt();
}

async function disablePush() {
  const token = ls.get(PUSH_KEY);
  ls.del(PUSH_KEY);
  if (token) await api("unregisterDevice", { token }).catch(() => {});
  try { await loadMessaging(); await fcm.deleteToken(messaging); } catch (e) {}
  updatePushPrompt();
}

/* Tokens can change; re-register quietly each time someone signs in on a device that has notifications on. */
async function refreshPushSilently() {
  if (!ls.get(PUSH_KEY) || !("Notification" in window) || Notification.permission !== "granted") return;
  try {
    if ((await pushSupport()) !== "ok") return;
    const token = await deviceToken();
    const old = ls.get(PUSH_KEY);
    if (old && old !== token) await api("unregisterDevice", { token: old }).catch(() => {});
    await api("registerDevice", Object.assign({ token, label: deviceLabel() }, pushPrefs()));
    ls.set(PUSH_KEY, token);
  } catch (e) { /* not worth bothering anyone about */ }
}

async function updatePushPrompt() {
  const el = $("#pushPrompt");
  el.hidden = true;
  if (!state.user || ls.get(PUSH_KEY) || ls.get(PROMPT_KEY)) return;
  if (!pushConfigured() || !("Notification" in window && "serviceWorker" in navigator) && !onIOS()) return;
  if ("Notification" in window && Notification.permission === "denied") return;
  el.hidden = false;
}
$("#pushPromptOn").addEventListener("click", () => openNotifDialog());
$("#pushPromptLater").addEventListener("click", () => { ls.set(PROMPT_KEY, "1"); $("#pushPrompt").hidden = true; });

function onForegroundMessage(payload) {
  const d = (payload && payload.data) || {};
  toast((d.title || "Portal KK Meru") + (d.body ? " — " + d.body : ""), 7000);
  if (d.tag === "registration" && state.user && state.user.role === "admin") {
    state.pendingCount++; updatePendingIndicators();
  }
  if (state.user && !modalOpen()) {
    loadData().then(renderAll).catch(() => {});
  }
}

/* A tapped notification asks an open portal window to show the right tab. */
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", e => {
    if (!e.data || e.data.type !== "open-tab" || !state.user) return;
    const t = new URL(e.data.url, location.href).searchParams.get("tab");
    if (t) showTab(t);
  });
}

$("#notifBtn").addEventListener("click", () => openNotifDialog());

async function openNotifDialog() {
  const st = await pushSupport();
  const isAdmin = state.user && state.user.role === "admin";
  const on = !!ls.get(PUSH_KEY) && st === "ok" && Notification.permission === "granted";
  const prefs = pushPrefs();
  const close = () => {};
  const messages = {
    "unconfigured": `<p>Notifications have not been set up for this portal yet.</p>${isAdmin
        ? '<p class="small">Administrator: fill in <code>messagingSenderId</code> and <code>vapidKey</code> in <code>config.js</code> and set the <code>FCM_SERVICE_ACCOUNT</code> script property — see the README.</p>' : ""}`,
    "ios-install": `<p>On iPhone and iPad, notifications only work when the portal is installed as an app (iOS 16.4 or newer):</p>
      <ol class="steps"><li>Open the portal in <strong>Safari</strong></li><li>Tap <strong>Share</strong> → <strong>Add to Home Screen</strong> → <strong>Add</strong></li>
      <li>Open the portal from the new <strong>KK Meru</strong> icon</li><li>Sign in and tap <strong>🔔 Notifications</strong> again</li></ol>`,
    "unsupported": `<p>This browser cannot receive notifications.</p>
      <p class="small">Use <strong>Chrome</strong> or <strong>Edge</strong> on Android, Windows or Mac, or <strong>Safari</strong> on Mac.
      On iPhone, install the portal to the home screen first.</p>`,
    "denied": `<p>Notifications are <strong>blocked</strong> for this site in your browser.</p>
      <ol class="steps"><li>Click the icon to the left of the address bar (or open the browser's site settings)</li>
      <li>Set <strong>Notifications</strong> to <strong>Allow</strong></li><li>Reload the portal and open 🔔 Notifications again</li></ol>`
  };
  if (st !== "ok") { openModal("Notifications", messages[st], close, "Close"); return; }

  const html = `
    <div class="push-status ${on ? "on" : ""}"><span class="dot"></span>
      ${on ? "Notifications are ON for this device" : "Notifications are off for this device"}</div>
    <div class="field"><label for="npAnn">Announcements</label>
      <select id="npAnn">
        <option value="all" ${prefs.ann === "all" ? "selected" : ""}>All new announcements</option>
        <option value="urgent" ${prefs.ann === "urgent" ? "selected" : ""}>Urgent announcements only</option>
        <option value="none" ${prefs.ann === "none" ? "selected" : ""}>None</option>
      </select></div>
    <div class="field"><label class="chk"><input type="checkbox" id="npRoster" ${prefs.roster ? "checked" : ""}> Duty roster and on-call changes</label></div>
    ${isAdmin ? '<p class="small">As an administrator you are also notified when someone registers for access.</p>' : ""}
    ${!state.pushReady && isAdmin ? '<div class="msg info">The server part is not set up yet (FCM_SERVICE_ACCOUNT script property), so nothing will be sent until it is.</div>' : ""}
    <p class="small">Notifications arrive even when the portal is closed. On a computer, the browser needs to be running.
      Tapping one opens the portal — on your own phone, tick <em>Keep me signed in</em> so you go straight in.</p>
    ${on ? `<div class="row-actions" style="margin-top:12px;">
        <button type="button" class="btn sm ghost" id="npTest">Send test notification</button>
        <button type="button" class="btn sm danger" id="npOff">Turn off for this device</button></div>` : ""}`;

  openModal("Notifications", html, async () => {
    const p = { ann: $("#npAnn").value, roster: $("#npRoster").checked };
    await enablePush(p);
    toast(on ? "Notification settings saved." : "Notifications are on for this device.");
  }, on ? "Save settings" : "Turn on notifications");

  if (on) {
    $("#npTest").addEventListener("click", async () => {
      try {
        const r = await api("testPush");
        toast(r.sent ? "Test sent — it should appear in a few seconds." : "No device received it. Turn notifications off and on again.", 5000);
      } catch (e) { toast(e.message, 5000); }
    });
    $("#npOff").addEventListener("click", async () => {
      await disablePush();
      closeModal();
      toast("Notifications turned off for this device.");
    });
  }
}

/* Start only after every declaration above has run. */
boot();
