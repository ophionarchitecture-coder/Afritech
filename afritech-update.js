/* AfriTech — lightweight, NON-BLOCKING online update check (no Supabase).
 *
 * Compares the Android APK's installed version (window.NativeMesh.appVersion())
 * against /version.json served on Render. FAILS SILENTLY when offline / the
 * host is unreachable / CORS blocks. Never blocks UI, never wipes app data.
 *
 * If an update is available it surfaces a small banner in Settings/More and
 * can open the latest APK download link (GitHub Releases stable URL).
 */
(function (global) {
  "use strict";

  // Repo whose GitHub Releases publish the APK.
  const DEFAULT_APK_URL =
    "https://github.com/ophionarchitecture-coder/Afritech/releases/latest/download/AfriTech.apk";
  // Published web app; serves /version.json. Override via meta or window var.
  const DEFAULT_UPDATE_URL = "https://afritech-rcno.onrender.com";

  const VERSION_PATH = "/version.json";

  function meta(name) {
    const el = global.document && global.document.querySelector('meta[name="' + name + '"]');
    return el ? el.content : null;
  }

  function updateBase() {
    if (global.AFRITECH_UPDATE_URL) return String(global.AFRITECH_UPDATE_URL).replace(/\/+$/, "");
    const m = meta("afritech-update-url");
    if (m) return m.replace(/\/+$/, "");
    const origin = global.location ? global.location.origin : "";
    // Inside the Android shell (appassets.androidplatform.net) or file:// the
    // web origin is NOT the Render host; use the published URL explicitly.
    if (origin.startsWith("https://appassets.") || (global.location && global.location.protocol === "file:")) {
      return DEFAULT_UPDATE_URL;
    }
    return origin || DEFAULT_UPDATE_URL;
  }

  function isNativeApp() { return !!(global.NativeMesh && typeof global.NativeMesh.appVersion === "function"); }

  function installedVersion() {
    const n = global.NativeMesh;
    try {
      if (n && typeof n.appVersion === "function") {
        const v = typeof n.appVersion === "function" ? JSON.parse(n.appVersion()) : null;
        if (v) return { versionCode: Number(v.versionCode), versionName: v.versionName || "" };
      }
      if (n && typeof n.appVersionCode === "function") {
        return { versionCode: Number(n.appVersionCode()), versionName: (n.appVersionName && n.appVersionName()) || "" };
      }
    } catch (e) { /* fall through */ }
    // Web-only fallbacks (not an APK update target).
    if (typeof global.AFRITECH_APP_VERSION_CODE === "number") {
      return { versionCode: global.AFRITECH_APP_VERSION_CODE, versionName: global.AFRITECH_APP_VERSION_NAME || "" };
    }
    return null;
  }

  function remoteCode(remote) {
    if (!remote) return 0;
    return Number(remote.versionCode != null ? remote.versionCode : (remote.version != null ? remote.version : remote.version_code || 0)) || 0;
  }

  /** Non-blocking. Resolves to null on ANY error (offline, CORS, bad JSON). */
  async function check(opts) {
    opts = opts || {};
    try {
      const base = (opts.updateUrl || updateBase()).replace(/\/+$/, "");
      const url = base + VERSION_PATH + "?ts=" + Date.now();
      const controller = (typeof AbortController !== "undefined") ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), Number(opts.timeoutMs || 5000)) : null;
      let res;
      try {
        res = await fetch(url, { cache: "no-store", redirect: "follow", signal: controller ? controller.signal : undefined });
      } finally { if (timer) clearTimeout(timer); }
      if (!res || !res.ok) return null;
      const remote = await res.json().catch(() => null);
      if (!remote) return null;

      const installed = installedVersion();
      const localCode = installed && isFinite(installed.versionCode) ? Number(installed.versionCode) : null;
      const rCode = remoteCode(remote);
      // Update offered only for the Android APK (has an installed versionCode)
      // when the published build is strictly newer. Web users are unaffected.
      const hasUpdate = localCode != null && localCode >= 0 && rCode > localCode;

      const apkUrl = remote.apkUrl || remote.apk_url || remote.downloadUrl || DEFAULT_APK_URL;

      const result = {
        hasUpdate,
        native: isNativeApp(),
        installed,
        remote,
        apkUrl,
        checkedAt: Date.now()
      };
      render(result);
      try { global.dispatchEvent(new CustomEvent("afritech:update", { detail: result })); } catch (e) { /* */ }
      return result;
    } catch (e) {
      return null; // offline / any error -> silently skip
    }
  }

  function render(result) {
    const nodes = global.document ? global.document.querySelectorAll(".afritech-update") : [];
    nodes.forEach((node) => {
      if (!result || !result.hasUpdate) {
        node.hidden = true;
        node.replaceChildren();
        return;
      }
      const remote = result.remote || {};
      const installed = result.installed || {};
      node.hidden = false;
      node.replaceChildren();

      const msg = global.document.createElement("p");
      msg.className = "afritech-update-msg";
      msg.textContent =
        "Update available: " +
        (remote.versionName || ("build " + remoteCode(remote))) +
        (installed.versionName ? " (you have " + installed.versionName + ")" : "") +
        ". Installing the newer APK keeps your AfriID, keys and chat history.";
      const btn = global.document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-primary afritech-update-btn";
      btn.textContent = "Download latest APK";
      btn.addEventListener("click", () => openUpdate(result.apkUrl));
      node.append(msg, btn);
    });
  }

  function openUpdate(url) {
    const target = url || DEFAULT_APK_URL;
    try { global.open(target, "_blank", "noopener"); } catch (e) { global.location.href = target; }
  }

  /** Fire-and-forget on startup; renders into every .afritech-update node. */
  function autoCheck() {
    if (!global.document) return;
    const run = () => { check().catch(() => null); };
    if (global.document.readyState === "loading") {
      global.document.addEventListener("DOMContentLoaded", run, { once: true });
    } else { run(); }
    // re-check when navigating, still non-blocking
    global.document.addEventListener("afritech:navigate", run);
    // manual triggers in Settings / More
    global.document.querySelectorAll("#afritechCheckUpdate, #afritechCheckUpdateMore").forEach((btn) => {
      btn.addEventListener("click", () => { run(); });
    });
  }

  const api = { check, autoCheck, render, openUpdate, updateBase, installedVersion, isNativeApp, DEFAULT_APK_URL };
  global.AfriTechUpdate = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
