/* =========================================================
   AFRITECH — APPLICATION CORE (local-first, NO Supabase)
   ========================================================= */
"use strict";

const $ = (sel, parent = document) => parent.querySelector(sel);
const $$ = (sel, parent = document) => [...parent.querySelectorAll(sel)];
const getElement = (id) => document.getElementById(id);

/* ---------------- safe storage ---------------- */
const safeStorage = {
  get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); return true; } catch (e) { return false; } },
  remove(key) { try { localStorage.removeItem(key); } catch (e) { /* */ } }
};

function setText(el, value) { if (el) el.textContent = value ?? ""; }
function setHidden(el, hidden) { if (el) el.hidden = Boolean(hidden); }
function setDisabled(el, disabled) { if (el) el.disabled = Boolean(disabled); }
function reportError(ctx, err) { console.error(`[AfriTech] ${ctx}:`, err); }
function prefersReducedMotion() { return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; }

/* ===================== MODULE DIRECTORY ===================== */
const modules = [
  { id: "afriid", name: "AfriID", icon: "◉", tone: "gold", desc: "Your local digital identity", status: "Local identity", ready: true },
  { id: "africhat", name: "AfriChat", icon: "◌", tone: "purple", desc: "Offline + peer-to-peer messaging", status: "Ready", ready: true },
  { id: "afrisocial", name: "AfriSocial", icon: "◎", tone: "violet", desc: "Social feed and communities", status: "Coming soon" },
  { id: "afri-ai", name: "AfriAI", icon: "✧", tone: "purple", desc: "AI assistant and ideas", status: "Coming soon" },
  { id: "afrilearn", name: "AfriLearn", icon: "▤", tone: "gold", desc: "Courses and practical learning", status: "Coming soon" },
  { id: "afrimail", name: "AfriMail", icon: "✉", tone: "violet", desc: "Email and organization", status: "Coming soon" },
  { id: "afripay", name: "AfriPay", icon: "₦", tone: "green", desc: "Payments and bills", status: "Coming soon" },
  { id: "afrimarket", name: "AfriMarket", icon: "◇", tone: "gold", desc: "Buy, sell, and discover", status: "Coming soon" },
  { id: "afrimaps", name: "AfriMaps", icon: "⌖", tone: "green", desc: "Maps and local places", status: "Coming soon" },
  { id: "afriwork", name: "AfriWork", icon: "▣", tone: "purple", desc: "Jobs, skills, and portfolios", status: "Coming soon" },
  { id: "afri-media", name: "AfriMedia & Games", icon: "▷", tone: "violet", desc: "Media and entertainment", status: "Coming soon" },
  { id: "communities", name: "Communities", icon: "♧", tone: "green", desc: "Groups and shared interests", status: "Coming soon" },
  { id: "afrinet", name: "AfriNet", icon: "⌁", tone: "purple", desc: "Connectivity and offline tools", status: "Coming soon" },
  { id: "notifications", name: "Notifications", icon: "♧", tone: "gold", desc: "Updates across AfriTech", status: "Coming soon" },
  { id: "security", name: "Security & Privacy", icon: "⬡", tone: "green", desc: "Protection and controls", status: "Plan preview", ready: true },
  { id: "africloud", name: "AfriCloud", icon: "☁", tone: "violet", desc: "Storage and backup", status: "Coming soon" },
  { id: "africonnect", name: "AfriConnect", icon: "⌕", tone: "gold", desc: "Search and discovery", status: "Coming soon" },
  { id: "afritrack", name: "Afritrack", icon: "⌖", tone: "green", desc: "Device and asset tracking", status: "Coming soon" }
];

const titles = { home: "Home", afriid: "AfriID", africhat: "AfriChat", security: "Security & Privacy", settings: "Settings", "all-modules": "All modules", notifications: "Notifications" };

const comingDescriptions = {
  afrisocial: "A place for stories, updates, and communities — designed with control and safety in mind.",
  "afri-ai": "An assistant to help you learn, explore ideas, and solve problems.",
  afrilearn: "Courses, tutoring, career exploration, and practical interactive learning.",
  afrimail: "Email tools to help you organize, find, and understand your messages.",
  afripay: "A planned payments experience. Financial services will require secure integrations and appropriate approvals.",
  afrimarket: "Discover products, services, local sellers, and businesses.",
  afrimaps: "Explore places, routes, and geographic information, with offline features planned.",
  afriwork: "Discover jobs, internships, gigs, and ways to showcase your skills.",
  "afri-media": "A future home for media, creators, and offline entertainment.",
  communities: "Groups for schools, workplaces, neighborhoods, and shared interests.",
  afrinet: "Connectivity tools and local communication capabilities are planned.",
  notifications: "Notifications will bring important updates from supported AfriTech services.",
  africloud: "Private storage, backup, and sync capabilities are planned.",
  africonnect: "Search and discovery to help people find useful services, people, and opportunities.",
  afritrack: "Tracking features will require compatible devices, permissions, and connectivity.",
  "all-modules": "Explore the services planned for the AfriTech ecosystem."
};

/* ===================== TOAST ===================== */
const toastEl = getElement("toast");
let toastTimer = null;
function showToast(message, duration = 2600) {
  if (!toastEl) { console.info("[AfriTech]", message); return; }
  toastEl.textContent = message; toastEl.classList.add("show"); toastEl.setAttribute("role", "status"); toastEl.setAttribute("aria-live", "polite");
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => toastEl.classList.remove("show"), duration);
}

/* ===================== BRAND INTRO ===================== */
function initializeBrandIntro() {
  const intro = getElement("brandIntro"); const skipButton = getElement("skipIntro");
  if (!intro || !skipButton) return;
  if (prefersReducedMotion()) { intro.hidden = true; document.documentElement.classList.add("intro-dismissed"); return; }
  let finishTimer, hideTimer;
  const finish = () => { if (intro.hidden || intro.classList.contains("intro-exit")) return; clearTimeout(finishTimer); intro.classList.add("intro-exit"); hideTimer = window.setTimeout(() => { intro.hidden = true; document.documentElement.classList.add("intro-dismissed"); }, intro.classList.contains("intro-quick") ? 250 : 500); };
  const play = (quick = false) => { clearTimeout(finishTimer); clearTimeout(hideTimer); document.documentElement.classList.remove("intro-dismissed"); intro.classList.remove("intro-exit", "intro-quick"); intro.hidden = true; if (quick) intro.classList.add("intro-quick"); void intro.offsetWidth; intro.hidden = false; finishTimer = window.setTimeout(finish, quick ? 900 : 3400); };
  skipButton.addEventListener("click", finish); window.playBrandIntro = play; play();
}
initializeBrandIntro();

/* ===================== MODULE CARDS ===================== */
function makeModuleCard(module) {
  const button = document.createElement("button");
  button.type = "button"; button.className = "module-card"; button.dataset.page = module.id;
  const status = module.id === "afriid" ? "Local identity" : module.id === "africhat" ? "Ready" : module.id === "security" ? "Plan preview" : "Coming soon";
  const statusClass = status === "Ready" ? "status-ready" : (status === "Local identity" || status === "Plan preview") ? "status-preview" : "status-soon";
  const icon = document.createElement("span"); icon.className = `tile-icon ${module.tone}`; icon.textContent = module.icon; icon.setAttribute("aria-hidden", "true");
  const copy = document.createElement("span"); copy.className = "module-copy";
  const name = document.createElement("strong"); name.textContent = module.name;
  const description = document.createElement("small"); description.textContent = module.desc;
  copy.append(name, description);
  const arrow = document.createElement("span"); arrow.className = "module-state"; arrow.textContent = "↗"; arrow.setAttribute("aria-hidden", "true");
  const statusEl = document.createElement("span"); statusEl.className = `module-status ${statusClass}`; statusEl.textContent = status;
  button.append(icon, copy, arrow, statusEl); button.setAttribute("aria-label", `${module.name}: ${module.desc}. ${status}`);
  return button;
}
function renderModules() {
  // Real-app: NOT a dump of every module / coming-soon. Home shows a small set of
  // working/featured modules only. (No "View all modules" list.)
  const homeGrid = getElement("moduleGrid");
  if (!homeGrid) return;
  const featured = modules.filter(m => m.ready).slice(0, 6);
  const frag = document.createDocumentFragment();
  featured.forEach(m => frag.appendChild(makeModuleCard(m)));
  homeGrid.replaceChildren(frag);
}
renderModules();

/* ===================== NAVIGATION ===================== */
let currentPage = "home";
function navigate(pageId) {
  if (!pageId) return;
  const availablePage = getElement(`page-${pageId}`); const comingPage = getElement("page-coming");
  const pages = $$(".page"); pages.forEach(p => { p.classList.remove("active"); p.setAttribute("aria-hidden", "true"); });
  let title = titles[pageId];
  if (availablePage) { availablePage.classList.add("active"); availablePage.setAttribute("aria-hidden", "false"); title = availablePage.dataset.title || title || pageId; }
  else if (comingPage) {
    comingPage.classList.add("active"); comingPage.setAttribute("aria-hidden", "false");
    const module = modules.find(item => item.id === pageId);
    title = module ? module.name : (titles[pageId] || pageId);
    setText(getElement("comingTitle"), `${title} is coming soon.`);
    setText(getElement("comingDescription"), comingDescriptions[pageId] || "We're building this carefully, one useful feature at a time.");
  } else { console.warn(`AfriTech page not found: ${pageId}`); return; }
  currentPage = pageId; setText(getElement("pageCrumb"), title);
  $$("[data-page]").forEach(item => { const isActive = item.dataset.page === pageId; if (item.classList.contains("nav-item")) { item.classList.toggle("active", isActive); item.setAttribute("aria-current", isActive ? "page" : "false"); } });
  getElement("sidebar")?.classList.remove("open");
  window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  document.dispatchEvent(new CustomEvent("afritech:navigate", { detail: { pageId, title } }));
  window.playBrandIntro?.(true);
}
document.addEventListener("click", event => { const target = event.target.closest("[data-page]"); if (!target) return; event.preventDefault(); navigate(target.dataset.page); });

/* module search */
const moduleSearch = getElement("moduleSearch");
if (moduleSearch) moduleSearch.addEventListener("input", () => { const q = moduleSearch.value.trim().toLowerCase(); let visible = 0; $$("#allModuleGrid .module-card").forEach(card => { const matches = card.textContent.toLowerCase().includes(q); card.hidden = !matches; if (matches) visible++; }); setHidden(getElement("searchEmpty"), visible !== 0); const rc = getElement("moduleSearchCount"); if (rc) rc.textContent = `${visible} module${visible === 1 ? "" : "s"} found`; });

/* mobile sidebar */
const menuToggle = getElement("menuToggle"); const sidebar = getElement("sidebar");
if (menuToggle && sidebar) {
  menuToggle.addEventListener("click", () => { const open = sidebar.classList.toggle("open"); menuToggle.setAttribute("aria-expanded", String(open)); menuToggle.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu"); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && sidebar.classList.contains("open")) { sidebar.classList.remove("open"); menuToggle.setAttribute("aria-expanded", "false"); menuToggle.focus(); } });
}

/* ===================== OFFLINE SHELL ===================== */
/* The Android WebView serves the app from appassets.androidplatform.net, where
   service workers cannot register. The assets already ship inside the APK, so
   the shell is offline anyway; skip the failing registration there. */
const nativeShell = location.hostname === "appassets.androidplatform.net" || location.protocol === "file:";
if ("serviceWorker" in navigator && window.isSecureContext && !nativeShell) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("./service-worker.js").then(r => console.info("[AfriTech] Offline app shell registered:", r.scope)).catch(e => reportError("Service worker registration failed", e)); });
}

/* ===================== AFRIID LOCAL-FIRST IDENTITY ===================== */
const AfriID = () => window.AfriIDLocal;
let afriIdentity = null; let afriProfile = null;

const registrationForm = getElement("demoIdForm");
const profileEditForm = getElement("profileEditForm");
const authMessage = getElement("authMessage");
const countrySelect = getElement("countryCode");
const languageSelect = getElement("preferredLanguage");

function setAuthMessage(message, isError = false) { if (!authMessage) return; authMessage.textContent = message; authMessage.dataset.state = isError ? "error" : "info"; authMessage.setAttribute("role", isError ? "alert" : "status"); authMessage.setAttribute("aria-live", "polite"); }
function setAccountServiceStatus(state, title, detail) { const el = getElement("accountServiceStatus"); if (!el) return; el.dataset.state = state; setText(getElement("accountServiceTitle"), title); setText(getElement("accountServiceDetail"), detail); }

function contactIdentityFrom(profile, idPub) {
  const id = profile?.id || afriIdentity?.id || null;
  const pub = idPub || afriIdentity?.publicKeyJwk || null;
  const identity = {
    id,
    username: profile?.username || "",
    displayName: (profile?.display_name || profile?.username || "AfriTech user").slice(0, 60),
    publicKeyJwk: pub
  };
  window.afritechContactIdentity = identity;
  document.dispatchEvent(new CustomEvent("afritech:contactidentity", { detail: identity }));
  // Backwards-compatible alias for any P2P consumer; NOT a server session.
  window.afritechP2PIdentity = identity;
  renderHomeUser();
  return identity;
}

function setSignedInDisplay(identity, profile) {
  const displayName = String(profile?.display_name || identity?.username || "AfriTech user").trim() || "AfriTech user";
  const first = displayName.split(/\s+/)[0] || "friend";
  setText($(".profile-name"), first);
  setText(getElement("topWelcomeName"), first);
  setText($(".topbar .avatar"), displayName.charAt(0).toUpperCase() || "A");
  setText(getElement("accountName"), displayName);
  setText(getElement("accountEmail"), profile?.username ? `@${profile.username}` : "");
  setText(getElement("accountRegion"), profile?.country_code || profile?.preferred_language ? [profile?.country_code, profile?.preferred_language].filter(Boolean).join(" · ") : "Local device identity · no server account");
  contactIdentityFrom(profile || { id: identity?.id, display_name: displayName }, identity?.publicKeyJwk);
  setHidden(registrationForm, true); setHidden(getElement("signedInPanel"), false); setHidden(profileEditForm, !profile);
  if (profile) { setTextInput("profileDisplayName", profile.display_name || ""); setTextInput("profileUsername", profile.username || ""); setTextInput("profileDateOfBirth", profile.date_of_birth || ""); }
  setAccountServiceStatus("ready", "AfriID active", "Local identity on this device · no server");
}

function setSignedOutDisplay() {
  window.afritechContactIdentity = null; document.dispatchEvent(new CustomEvent("afritech:contactidentity", { detail: null })); renderHomeUser();
  setText($(".profile-name"), "Guest user"); setText(getElement("topWelcomeName"), "Guest"); setText($(".topbar .avatar"), "A");
  setHidden(registrationForm, false); setHidden(getElement("signedInPanel"), true); setHidden(profileEditForm, true);
  setAccountServiceStatus("ready", "AfriID local", "No account service · works offline");
}

function setTextInput(id, value) { const el = getElement(id); if (el) el.value = value; }

/* local profile persistence (no server) */
async function loadLocalIdentity() {
  const api = AfriID(); if (!api) { setAccountServiceStatus("error", "AfriID unavailable", "afriid-local.js failed to load"); return; }
  // SECURE CONTEXT REQUIRED for Web Crypto + key storage + WebRTC + PWA. localhost is exempt; HTTPS needed on other devices.
  if (window.isSecureContext === false || !(window.crypto && window.crypto.subtle)) {
    setAccountServiceStatus("error", "Needs HTTPS (secure context)", "AfriID + end-to-end encryption + P2P require HTTPS or localhost. Serve over HTTPS on other devices.");
    setAuthMessage("This page isn't a secure context. On another device, serve AfriTech over HTTPS (or use localhost). Web Crypto + P2P + service worker are disabled otherwise.", true);
    return;
  }
  try {
    afriIdentity = await api.init();
    afriProfile = await api.getProfile();
    if (afriProfile) { setSignedInDisplay(afriIdentity, afriProfile); }
    else { setSignedOutDisplay(); setAuthMessage("Create your local AfriID. No email, no server, no password. It stays on this device."); }
    // prefill safety display
    renderSafetyNumber();
  } catch (e) { reportError("AfriID local init failed", e); setAccountServiceStatus("error", "AfriID error", e.message || "Could not start local identity"); }
}

async function renderSafetyNumber() {
  const out = getElement("afriIdSafety"); if (!out) return;
  // own key fingerprint; peer comparison happens in AfriChat with a connected peer
  try {
    const p2p = window.AfriChatP2P; const pub = afriIdentity?.publicKeyJwk;
    if (p2p && pub) { const h = await p2p.sha256Hex(p2p.canonical(pub)); out.textContent = "Your key fingerprint: " + h.slice(0, 32).replace(/(.{4})/g, "$1 ").trim(); }
  } catch (e) { /* */ }
}

/* ============ create / save local profile ============ */
registrationForm?.addEventListener("submit", async event => {
  event.preventDefault(); const api = AfriID(); if (!api) { setAuthMessage("AfriID local module failed to load.", true); return; }
  const fullName = getElement("fullName")?.value.trim() || "";
  const username = (getElement("username")?.value || "").trim().replace(/^@+/, "").toLowerCase();
  if (!fullName || fullName.length > 60) { setAuthMessage("Enter a display name between 1 and 60 characters.", true); return; }
  if (!/^[a-z0-9_]{3,24}$/.test(username)) { setAuthMessage("Username must be 3–24 characters using letters, numbers, or underscores.", true); return; }
  const btn = getElement("registerButton"); setDisabled(btn, true);
  try {
    await api.init();
    afriIdentity = api.getIdentity();
    afriProfile = await api.saveProfile({ display_name: fullName, username, country_code: countrySelect?.value || null, preferred_language: languageSelect?.value || null });
    setSignedInDisplay(afriIdentity, afriProfile); setAuthMessage("AfriID created on this device. No email, no server, no password.");
    showToast("Welcome to AfriTech!"); registrationForm.reset(); renderSafetyNumber();
  } catch (e) { reportError("AfriID create failed", e); setAuthMessage(e.message || "Could not create local AfriID.", true); }
  finally { setDisabled(btn, false); }
});

profileEditForm?.addEventListener("submit", async event => {
  event.preventDefault(); const api = AfriID(); if (!api) return;
  const displayName = getElement("profileDisplayName")?.value.trim() || "";
  const username = (getElement("profileUsername")?.value || "").trim().replace(/^@+/, "").toLowerCase();
  const dateOfBirth = getElement("profileDateOfBirth")?.value || null;
  const msg = getElement("profileEditMessage");
  if (!displayName || displayName.length > 60) { setText(msg, "Enter a display name between 1 and 60 characters."); return; }
  if (!/^[a-z0-9_]{3,24}$/.test(username)) { setText(msg, "Use a username with 3–24 letters, numbers, or underscores."); return; }
  if (dateOfBirth) { const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); if (dateOfBirth > today) { setText(msg, "Date of birth cannot be in the future."); return; } }
  const saveBtn = getElement("saveProfileButton"); setDisabled(saveBtn, true); setText(msg, "Saving…");
  try {
    afriProfile = await api.saveProfile({ display_name: displayName, username, date_of_birth: dateOfBirth });
    afriIdentity = api.getIdentity(); setSignedInDisplay(afriIdentity, afriProfile); setText(msg, "Profile saved on this device."); showToast("Profile saved."); renderSafetyNumber();
  } catch (e) { reportError("AfriID profile save failed", e); setText(msg, e.message || "Could not save profile."); }
  finally { setDisabled(saveBtn, false); }
});

/* sign out = hide; identity persists. Reset = irreversible forget. */
getElement("signOutButton")?.addEventListener("click", () => { AfriID()?.signOut(); setSignedOutDisplay(); setAuthMessage("Hidden on this device. Nothing was sent anywhere."); });
getElement("resetAfriId")?.addEventListener("click", async () => {
  const ok = window.confirm("Forget this AfriID on this device? This deletes your local key + profile. You cannot recover it. There is no server copy.");
  if (!ok) return;
  try { await AfriID()?.resetAndForget(); } catch (e) { /* */ }
  afriIdentity = null; afriProfile = null; safeStorage.remove("afritech-profile-cache");
  await loadLocalIdentity(); showToast("AfriID forgotten on this device.");
});

/* ===================== THEME ===================== */
const themeChoices = $$(".theme-choice");
function applyTheme(theme, persist = true) { const allowed = ["dark", "light", "soft"]; if (!allowed.includes(theme)) return; document.body.dataset.theme = theme; themeChoices.forEach(b => { const a = b.dataset.theme === theme; b.classList.toggle("active", a); b.setAttribute("aria-pressed", String(a)); }); if (persist) safeStorage.set("afritech-theme-preview", theme); document.dispatchEvent(new CustomEvent("afritech:themechange", { detail: { theme } })); }
themeChoices.forEach(b => b.addEventListener("click", () => applyTheme(b.dataset.theme)));
const savedTheme = safeStorage.get("afritech-theme-preview"); if (savedTheme && ["dark", "light", "soft"].includes(savedTheme)) applyTheme(savedTheme, false);

/* ===================== ONLINE / OFFLINE ===================== */
function updateConnectionStatus() {
  const online = navigator.onLine; document.documentElement.classList.toggle("is-online", online); document.documentElement.classList.toggle("is-offline", !online);
  const networkStatus = getElement("afcNetworkStatus"), networkDot = getElement("afcNetworkDot");
  if (networkStatus && !getElement("afcNetworkStatus").dataset.locked) networkStatus.textContent = online ? "Connected" : "You're offline";
  const offlineIndicator = getElement("offlineIndicator"); if (offlineIndicator) offlineIndicator.hidden = online;
  if (networkDot) { networkDot.classList.toggle("online", online); networkDot.classList.toggle("offline", !online); }
  document.dispatchEvent(new CustomEvent("afritech:connectionchange", { detail: { online } }));
}
window.addEventListener("online", updateConnectionStatus); window.addEventListener("offline", updateConnectionStatus); updateConnectionStatus();

/* ===================== ACCESSIBILITY ===================== */
$$("[data-page]").forEach(item => { if (item.tagName === "BUTTON" && !item.getAttribute("aria-label") && !item.textContent.trim()) item.setAttribute("aria-label", "Open section"); });
$$(".nav-item[data-page]").forEach(item => item.setAttribute("aria-current", item.dataset.page === currentPage ? "page" : "false"));

/* ===================== INIT ===================== */
loadLocalIdentity();
document.documentElement.classList.add("afritech-ready");
document.dispatchEvent(new CustomEvent("afritech:ready", { detail: { modules: modules.length, currentPage, localFirst: true } }));
console.info("%cAfriTech initialized (local-first, no Supabase)", "font-weight: bold; color: #d6a84b; font-size: 14px;");


/* ===================== NOTIFICATIONS ===================== */
(function () {
  const N = () => window.AfriTechNotify;
  function notifStatus() { const el = getElement('notifStatus'); if (!el) return; const s = N()?.permission?.() || 'unsupported'; el.textContent = N()?.supported?.() ? ('Notification permission: ' + s + '. Not server push.') : 'Notifications unsupported here (need secure context).'; }
  getElement('notifEnable')?.addEventListener('click', async () => { await N()?.requestPermission?.(); notifStatus(); });
  getElement('notifTest')?.addEventListener('click', async () => { const ok = await N()?.send?.('AfriTech', { body: 'Notifications are enabled on this device.' }); notifStatus(); if (!ok) showToast('Notification not shown.'); });
  document.addEventListener('afritech:navigate', e => { if (e.detail?.pageId === 'notifications') notifStatus(); });
})();



/* ===================== HOME: don't re-setup; show interesting user =====================
   If a local AfriID profile exists, hide 'Set up AfriID' + show what's yours. */
async function renderHomeUser() {
  const card = getElement('homeUserCard'); const cta = getElement('homeAfriIdCta');
  if (!afriProfile) {
    if (card) { card.hidden = true; card.replaceChildren(); }
    if (cta) { cta.innerHTML = 'Set up AfriID <span>?</span>'; }
    return;
  }
  const name = afriProfile.display_name || afriIdentity?.id || 'you';
  const username = afriProfile.username || '';
  if (cta) cta.innerHTML = 'Your AfriID <span>?</span>';   // NOT re-setup
  if (!card) return;

  // interesting, on-device facts (not authorization)
  let convos = 0, msgs = 0;
  try { const P = window.AfriChatP2P; if (P?.createLocalStore) { const s = P.createLocalStore(); const all = await s.listMessages(null); msgs = all.length; convos = new Set(all.map(m => m.conversation_id)).size; } } catch (e) { /* */ }
  let fingerprint = '';
  try { const P = window.AfriChatP2P; if (P && afriIdentity?.publicKeyJwk) fingerprint = (await P.sha256Hex(P.canonical(afriIdentity.publicKeyJwk))).slice(0, 16); } catch (e) { /* */ }

  const initials = (name.trim().charAt(0) || 'A').toUpperCase();
  card.replaceChildren();
  const av = document.createElement('span'); av.className = 'avatar'; av.textContent = initials;
  const body = document.createElement('div');
  const h = document.createElement('strong'); h.textContent = name;
  const sub = document.createElement('small'); sub.textContent = username ? '@' + username : 'Local AfriID · on this device';
  body.append(h, sub);
  const facts = document.createElement('div'); facts.className = 'home-user-facts';
  const f1 = document.createElement('span'); f1.textContent = msgs + ' message' + (msgs === 1 ? '' : 's');
  const f2 = document.createElement('span'); f2.textContent = convos + ' conversation' + (convos === 1 ? '' : 's');
  const f3 = document.createElement('span'); f3.textContent = fingerprint ? 'key ' + fingerprint : 'your key';
  facts.append(f1, f2, f3);
  card.append(av, body, facts); card.hidden = false;
}

