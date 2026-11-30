/* AfriTech — local + service-worker notifications (web).
   HONEST: web LOCAL notifications, NOT server push. Requires secure context +
   permission (user gesture). Real push-to-closed-app needs Push API + a push
   server + VAPID (not implemented). Native Android uses POST_NOTIFICATIONS +
   a foreground service. Not tested. No Supabase. */
(function (global) {
  "use strict";

  function supported() { return typeof global.Notification === "function" && (global.isSecureContext !== false); }
  function permission() { return supported() ? global.Notification.permission : "unsupported"; }

  async function requestPermission() {
    if (!supported()) return "unsupported";
    try { return await global.Notification.requestPermission(); } catch (e) { return global.Notification.permission; }
  }

  async function send(title, options) {
    if (!supported()) return false;
    if (global.Notification.permission !== "granted") { const p = await requestPermission(); if (p !== "granted") return false; }
    const opts = Object.assign({ badge: "assets/icons/afritech-192.png", icon: "assets/icons/afritech-192.png", tag: "afritech" }, options || {});
    try {
      if ("serviceWorker" in global.navigator) {
        const reg = await global.navigator.serviceWorker.ready;
        await reg.showNotification(title, opts);   // works when app is open/focused; not server push
        return true;
      }
      new global.Notification(title, opts); return true;
    } catch (e) { try { new global.Notification(title, opts); return true; } catch (e2) { return false; } }
  }

  global.AfriTechNotify = { supported, permission, requestPermission, send };
  if (typeof module !== "undefined" && module.exports) module.exports = global.AfriTechNotify;
})(typeof globalThis !== "undefined" ? globalThis : this);
