/* ============================================================================
   AfriID — local-first identity (NO Supabase, NO server, NO account service)
   ----------------------------------------------------------------------------
   HONEST SCOPE. AfriID here is a per-device, offline identity, not a verified
   networked account. Read before relying on it.

   - Identity = a per-device ECDH P-256 keypair (Web Crypto) + a stable random id.
   - NO email/password, NO server account, NO email confirmation, NO SMS/OAuth,
     NO password reset, NO global username registry, NO legal-identity check.
   - Private key persisted in THIS browser's IndexedDB so identity survives
     reloads. Stored key material can be read by anyone who can read this
     browser profile; protect the device. Private key is re-imported
     non-extractable for use. NO backup/recovery unless you export it yourself.
   - Profile (display name, username, optional country/language, optional private
     DOB) stored ONLY on this device. NOT used for authorization. Username
     uniqueness is local-only; it cannot be globally enforced without a server.
   - For peer-to-peer, share your PUBLIC key (e.g. QR contact card) and verify a
     SAFETY NUMBER out-of-band. Nothing here stops a machine-in-the-middle at
     setup unless you verify keys.
   - "Sign out" = lock/hide, NOT deletion. "Reset/forget" = DELETE local key +
     profile (irreversible; you lose this identity). No server copy to revoke.
   ========================================================================== */
(function (global) {
  "use strict";

  const DB_NAME = "afritech-afriid";
  const DB_VERSION = 1;
  const KEYS = "keys", PROFILE = "profile";
  const KEY_ID = "device";
  const PROFILE_ID = "self";
  const P2P = () => global.AfriChatP2P;

  /* --------------------------- pure helpers ---------------------------- */
  function normalizeUsername(v) { return String(v || "").trim().replace(/^@+/, "").toLowerCase(); }
  function isValidUsername(v) { return /^[a-z0-9_]{3,24}$/.test(normalizeUsername(v)); }
  function newId() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") return global.crypto.randomUUID();
    return "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  /* --------------------------- storage --------------------------------- */
  let dbp = null;
  let memoryDB = null;

  function openDB() {
    if (dbp) return dbp;
    if (typeof global.indexedDB === "undefined") { memoryDB = memoryDB || { keys: new Map(), profile: new Map() }; return Promise.resolve(memoryDB); }
    dbp = new Promise((resolve, reject) => {
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS); if (!db.objectStoreNames.contains(PROFILE)) db.createObjectStore(PROFILE); };
      req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); resolve(req.result); };
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  // Unified get/put/delete across IDB and memory fallback.
  async function kvGet(store, key) {
    const db = await openDB();
    if (memoryDB) return memoryDB[store].get(key);
    return new Promise((res, rej) => { const r = db.transaction(store, "readonly").objectStore(store).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  }
  async function kvPut(store, key, value) {
    const db = await openDB();
    if (memoryDB) { memoryDB[store].set(key, value); return; }
    return new Promise((res, rej) => { const t = db.transaction(store, "readwrite"); t.objectStore(store).put(value, key); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }
  async function kvDelete(store, key) {
    const db = await openDB();
    if (memoryDB) { memoryDB[store].delete(key); return; }
    return new Promise((res, rej) => { const t = db.transaction(store, "readwrite"); t.objectStore(store).delete(key); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }

  /* --------------------------- identity -------------------------------- */
  let identity = null; // { id, privateKey, publicKey, publicKeyJwk }

  async function init() {
    const p2p = P2P();
    if (!p2p) throw new Error("AfriID needs africhat-p2p.js (Web Crypto) loaded");
    const stored = await kvGet(KEYS, KEY_ID);
    if (stored && stored.privateKeyJwk && stored.publicKeyJwk) {
      const rebuilt = await p2p.rebuildIdentity(stored.privateKeyJwk, stored.publicKeyJwk);
      identity = { id: stored.id || newId(), privateKey: rebuilt.privateKey, publicKey: rebuilt.publicKey, publicKeyJwk: stored.publicKeyJwk };
    } else {
      const fresh = await p2p.generateIdentity({ extractable: true }); // extractable only to persist on-device
      const privateKeyJwk = await p2p.exportPrivateKeyJwk(fresh.privateKey);
      const id = newId();
      await kvPut(KEYS, KEY_ID, { id, privateKeyJwk, publicKeyJwk: fresh.publicKeyJwk });
      // rebuild non-extractable for use
      const rebuilt = await p2p.rebuildIdentity(privateKeyJwk, fresh.publicKeyJwk);
      identity = { id, privateKey: rebuilt.privateKey, publicKey: rebuilt.publicKey, publicKeyJwk: fresh.publicKeyJwk };
    }
    return getIdentity();
  }

  function getIdentity() {
    if (!identity) return null;
    return { id: identity.id, publicKeyJwk: identity.publicKeyJwk, privateKey: identity.privateKey };
  }

  async function exportPublicKeyJwk() { return identity ? identity.publicKeyJwk : null; }

  async function safetyNumberFor(peerPublicKeyJwk) {
    const p2p = P2P();
    if (!identity || !peerPublicKeyJwk) return null;
    return p2p.safetyNumber(identity.publicKeyJwk, peerPublicKeyJwk);
  }

  /* --------------------------- profile --------------------------------- */
  async function getProfile() { return (await kvGet(PROFILE, PROFILE_ID)) || null; }

  async function saveProfile(patch) {
    const existing = (await getProfile()) || {};
    const now = new Date().toISOString();
    const profile = {
      id: identity ? identity.id : existing.id,
      display_name: patch.display_name != null ? String(patch.display_name).trim().slice(0, 60) : (existing.display_name || ""),
      username: patch.username != null ? normalizeUsername(patch.username) : (existing.username || ""),
      country_code: patch.country_code != null ? (patch.country_code || null) : (existing.country_code ?? null),
      preferred_language: patch.preferred_language != null ? (patch.preferred_language || null) : (existing.preferred_language ?? null),
      date_of_birth: patch.date_of_birth != null ? (patch.date_of_birth || null) : (existing.date_of_birth ?? null),
      created_at: existing.created_at || now,
      updated_at: now
    };
    if (profile.display_name.length < 1) throw new Error("Enter a display name.");
    if (!isValidUsername(profile.username)) throw new Error("Username must be 3–24 letters, numbers, or underscores.");
    await kvPut(PROFILE, PROFILE_ID, profile);
    return profile;
  }

  // "Sign out" = hide; identity persists. There is no server session to end.
  let locked = false;
  function signOut() { locked = true; }
  function signIn() { locked = false; }
  function isLocked() { return locked; }

  // Irreversible local reset: delete device key + profile. You lose this identity.
  async function resetAndForget() {
    await kvDelete(KEYS, KEY_ID); await kvDelete(PROFILE, PROFILE_ID);
    identity = null; dbp = null; memoryDB = null; locked = false;
  }

  const api = { init, getIdentity, exportPublicKeyJwk, safetyNumberFor, getProfile, saveProfile, signOut, signIn, isLocked, resetAndForget, normalizeUsername, isValidUsername, newId };
  global.AfriIDLocal = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
