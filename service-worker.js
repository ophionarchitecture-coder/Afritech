"use strict";

const CACHE_NAME = "afritech-shell-v9";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./style.css",
  "./afritech-ui.css",
  "./app.js",
  "./afriid-local.js",
  "./afritech-notifications.js",
  "./africhat/africhat-messaging.css",
  "./africhat/africhat-messaging.js",
  "./africhat/africhat-p2p.js",
  "./africhat/africhat-p2p-chat.html",
  "./africhat/africhat-p2p-chat.js",
  "./africhat/africhat-contacts.js",
  "./africhat/vendor/qrcode-generator-1.4.4.js",
  "./africhat/vendor/qrcode-generator-utf8-1.4.4.js",
  "./africhat/vendor/jsqr-1.4.0.js",
  "./assets/afritech-logo.png",
  "./assets/Gemini_Generated_Image_h67cylh67cylh67c.jpg",
  "./assets/icons/afritech-192.png",
  "./assets/icons/afritech-512.png"
];
const SHELL_PATHS = new Set(
  SHELL_ASSETS.map(asset => new URL(asset, self.registration.scope).pathname)
);
const ENTRY_PATHS = new Set([
  new URL("./", self.registration.scope).pathname,
  new URL("./index.html", self.registration.scope).pathname
]);

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(cacheNames => Promise.all(
        cacheNames
          .filter(name =>
            name !== CACHE_NAME &&
            /^(afritech-shell-v\d+|afritech-v\d+)$/.test(name)
          )
          .map(name => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);

  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  if (request.mode === "navigate" && ENTRY_PATHS.has(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      let response;
      try {
        response = await fetch(request);
      } catch (error) {
        const cached = await cache.match("./index.html");
        if (cached) return cached;
        console.warn("[AfriTech] Offline app shell is not cached.", error);
        return Response.error();
      }

      if (response.ok && response.type === "basic") {
        try {
          await cache.put("./index.html", response.clone());
        } catch (error) {
          console.warn("[AfriTech] Could not refresh the cached app shell.", error);
        }
      }
      return response;
    })());
    return;
  }

  if (!SHELL_PATHS.has(url.pathname)) return;

  // NETWORK-FIRST for app-shell assets + cache fallback: pick up redeploys when
  // online, still work offline. (navigate handler already does this for pages.)
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        try { await cache.put(request, response.clone()); } catch (e) { /* */ }
      }
      return response;
    } catch (error) {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      throw error;
    }
  })());
});
