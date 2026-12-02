/* ============================================================================
 * AfriChat Vault â€” persistent on-device storage (IndexedDB `africhat_vault_v1`)
 * ----------------------------------------------------------------------------
 * Fixes the "per-page-load identity" limitation: the ECDH P-256 keypair, paired
 * peer public keys, safety numbers and decrypted message history survive app
 * restarts on the same device. Local-first; no server; nothing leaves the
 * device. The private key is NON-EXTRACTABLE: it can be stored and used, but
 * never read back out of the vault. (No backup of the private key; backup the
 * rest with `exportBackup()`.)
 *
 * HONEST SCOPE: convenience persistence, not hardened storage. Anyone who can
 * read this browser profile can read the contacts + messages (keys are not
 * extractable, but history is plaintext on disk). Protect the device. NOT
 * audited. No guaranteed delivery. No multi-hop.
 *
 * Object stores (version 1):
 *   identity  keyPath "key"            -> { key:"self", afriId, privateKey:CryptoKey, publicKeyJwk, ... }
 *   contacts  keyPath "peerId"         -> { peerId, publicKeyJwk, safetyNumber, verified, ... }
 *   messages  keyPath "id"             -> decrypted message
 *             index "by_peer_ts"  ["peerId","ts"]
 *             index "by_status"   "status"
 *             index "by_conversation" "conversation_id"
 *
 * Also requests `navigator.storage.persist()` so the browser won't evict us.
 * ========================================================================== */
(function (global) {
  "use strict";

  const DB_NAME = "africhat_vault_v1";
  const DB_VERSION = 1;
  const STORE_IDENTITY = "identity";
  const STORE_CONTACTS = "contacts";
  const STORE_MESSAGES = "messages";
  const IDENTITY_KEY = "self";

  const OLD_MESSAGES_DB = "afritech-africhat-p2p"; // one-time migration source

  let dbPromise = null;
  let migrated = false;

  const subtle = () => {
    const c = global.crypto || global.webcrypto;
    if (!c || !c.subtle) throw new Error("Web Crypto unavailable; secure context required");
    return c.subtle;
  };

  /* --------------------------- small helpers --------------------------- */
  function canonical(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    const keys = Object.keys(value).sort();
    return "{" + keys.map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  }

  function randomId(prefix) {
    if (global.crypto && typeof global.crypto.randomUUID === "function") return global.crypto.randomUUID();
    return (prefix || "id") + "-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  function sha256Hex(text) {
    return subtle().digest("SHA-256", new TextEncoder().encode(String(text))).then(buf =>
      [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""));
  }

  function nowIso() { return new Date().toISOString(); }

  function reqPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
    });
  }

  function txPromise(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
    });
  }

  /* ------------------------------ database ----------------------------- */
  function openDB() {
    if (dbPromise) return dbPromise;
    if (typeof global.indexedDB === "undefined") {
      dbPromise = Promise.reject(new Error("IndexedDB unavailable"));
      return dbPromise;
    }
    dbPromise = new Promise((resolve, reject) => {
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_IDENTITY)) db.createObjectStore(STORE_IDENTITY, { keyPath: "key" });
        if (!db.objectStoreNames.contains(STORE_CONTACTS)) db.createObjectStore(STORE_CONTACTS, { keyPath: "peerId" });
        if (!db.objectStoreNames.contains(STORE_MESSAGES)) {
          const store = db.createObjectStore(STORE_MESSAGES, { keyPath: "id" });
          store.createIndex("by_peer_ts", ["peerId", "ts"], { unique: false });
          store.createIndex("by_status", "status", { unique: false });
          store.createIndex("by_conversation", "conversation_id", { unique: false });
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => req.result.close();
        resolve(req.result);
      };
      req.onerror = () => reject(req.error || new Error("Could not open " + DB_NAME));
    });
    return dbPromise;
  }


  async function dbOrNull() {
    try { return await openDB(); } catch (e) { return null; }
  }

  /* --------------------------- persistence ----------------------------- */
  async function requestPersistence() {
    try {
      if (global.navigator && global.navigator.storage && typeof global.navigator.storage.persist === "function") {
        return await global.navigator.storage.persist();
      }
    } catch (e) { /* unsupported */ }
    return false;
  }

  async function persistenceState() {
    try {
      if (global.navigator && global.navigator.storage && typeof global.navigator.storage.persisted === "function") {
        return await global.navigator.storage.persisted();
      }
    } catch (e) { /* unsupported */ }
    return null;
  }

  async function storageEstimate() {
    try {
      if (global.navigator && global.navigator.storage && typeof global.navigator.storage.estimate === "function") {
        return await global.navigator.storage.estimate();
      }
    } catch (e) { /* unsupported */ }
    return null;
  }

  /* ------------------------------ raw KV ------------------------------- */
  async function rawGet(store, key) {
    const db = await dbOrNull();
    if (!db) return null;
    return reqPromise(db.transaction(store, "readonly").objectStore(store).get(key));
  }

  async function rawPut(store, value) {
    const db = await dbOrNull();
    if (!db) return false;
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value);
    await txPromise(tx);
    return true;
  }

  async function rawDelete(store, key) {
    const db = await dbOrNull();
    if (!db) return false;
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).delete(key);
    await txPromise(tx);
    return true;
  }

  async function rawAll(store) {
    const db = await dbOrNull();
    if (!db) return [];
    return reqPromise(db.transaction(store, "readonly").objectStore(store).getAll()) || [];
  }

  /* ---------------------------- identity ------------------------------- */

  /** Deterministic, stable AfriID for a P-256 public key. Same key -> same id. */
  async function deriveAfriId(publicKeyJwk) {
    const hex = await sha256Hex(canonical(publicKeyJwk || {}));
    return "afri-" + hex.slice(0, 4) + "-" + hex.slice(4, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16);
  }

  async function loadIdentity() {
    return rawGet(STORE_IDENTITY, IDENTITY_KEY);
  }

  async function saveIdentity(record) {
    return rawPut(STORE_IDENTITY, record);
  }

  /**
   * Load the persisted ECDH P-256 identity, or create + persist a fresh one.
   * The returned `privateKey` is a NON-EXTRACTABLE CryptoKey; it can sign/derive
   * but never be exported. Only `publicKeyJwk` leaves the device.
   */
  async function ensureIdentity() {
    const existing = await loadIdentity();
    if (existing && existing.privateKey && existing.publicKeyJwk) {
      return existing; // CryptoKey round-trips through IndexedDB still non-extractable
    }
    const pair = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveKey", "deriveBits"]);
    const publicKeyJwk = await subtle().exportKey("jwk", pair.publicKey);
    const afriId = await deriveAfriId(publicKeyJwk);
    const record = {
      key: IDENTITY_KEY,
      afriId,
      privateKey: pair.privateKey,           // CryptoKey, extractable=false
      publicKeyJwk,                          // JWK, safe to share
      createdAt: nowIso(),
      version: 1
    };
    await saveIdentity(record);
    return record;
  }

  async function getAfriId() {
    const id = await loadIdentity();
    return id ? id.afriId : null;
  }

  /* ---------------------------- contacts ------------------------------- */

  /** Symmetric safety number (8 groups of 5 hex) via AfriChatP2P when present. */
  async function safetyNumberFor(peerPublicKeyJwk, ownPublicKeyJwk) {
    const own = ownPublicKeyJwk || ((await loadIdentity()) || {}).publicKeyJwk;
    if (!own || !peerPublicKeyJwk) return null;
    const p2p = global.AfriChatP2P;
    if (p2p && typeof p2p.safetyNumber === "function") return p2p.safetyNumber(own, peerPublicKeyJwk);
    const a = canonical(own), b = canonical(peerPublicKeyJwk);
    const hex = await sha256Hex([a, b].sort().join("|"));
    return hex.replace(/(.{5})/g, "$1 ").trim().toUpperCase();
  }

  const EMOJI = [
    "ðŸ¦", "ðŸŒ", "ðŸŒ»", "ðŸŒŠ", "ðŸ”¥", "âš¡", "ðŸŒ™", "â­",
    "ðŸŒµ", "ðŸŒ´", "ðŸ¦“", "ðŸ¦…", "ðŸ¢", "ðŸ¬", "ðŸŒ‹", "ðŸŽ‹"
  ];

  /** 4-emoji safety fingerprint; both peers compute the same one. */
  async function emojiFingerprint(peerPublicKeyJwk, ownPublicKeyJwk) {
    const own = ownPublicKeyJwk || ((await loadIdentity()) || {}).publicKeyJwk;
    const a = canonical(own || {}), b = canonical(peerPublicKeyJwk || {});
    const digest = await subtle().digest("SHA-256", new TextEncoder().encode([a, b].sort().join("|")));
    const bytes = new Uint8Array(digest);
    return [EMOJI[bytes[0] % EMOJI.length], EMOJI[bytes[1] % EMOJI.length],
      EMOJI[bytes[2] % EMOJI.length], EMOJI[bytes[3] % EMOJI.length]];
  }

  async function listContacts() {
    return rawAll(STORE_CONTACTS);
  }

  async function getContact(peerId) {
    return rawGet(STORE_CONTACTS, peerId);
  }

  /**
   * Insert or update a contact. If a KNOWN contact presents a DIFFERENT public
   * key, that is a key change: mark keyChanged, clear `verified`, keep the old
   * key, and report it. (Could be reinstall, key reset... or MITM. Warn loudly.)
   */
  async function upsertContact(input) {
    const peerId = String(input.peerId || "").trim();
    if (!peerId) throw new Error("contact requires peerId");
    const existing = await getContact(peerId) || {};
    const newPub = input.publicKeyJwk || null;
    const knownPub = existing.publicKeyJwk || null;
    const keyChanged = !!(knownPub && newPub && canonical(knownPub) !== canonical(newPub));

    const own = ((await loadIdentity()) || {}).publicKeyJwk || null;
    let safetyNumber = existing.safetyNumber || null;
    let emojiFingerprintList = existing.emojiFingerprint || null;
    if (newPub) {
      safetyNumber = await safetyNumberFor(newPub, own);
      emojiFingerprintList = await emojiFingerprint(newPub, own);
    }

    const contact = Object.assign({}, existing, {
      peerId,
      afriId: input.afriId || existing.afriId || (newPub ? await deriveAfriId(newPub) : null),
      publicKeyJwk: newPub || knownPub,
      name: input.name != null ? String(input.name) : (existing.name || ""),
      displayName: input.displayName != null ? String(input.displayName) : (existing.displayName || ""),
      transport: input.transport || existing.transport || null,
      safetyNumber,
      emojiFingerprint: emojiFingerprintList,
      lastSeenAt: nowIso(),
      firstSeenAt: existing.firstSeenAt || nowIso()
    });

    if (keyChanged) {
      contact.previousPublicKeyJwk = knownPub;
      contact.keyChanged = true;
      contact.keyChangedAt = nowIso();
      contact.verified = false; // must re-verify out-of-band
    } else if (existing.keyChanged && canonical(existing.publicKeyJwk || {}) === canonical(newPub || {})) {
      // key stabilized back / explicitly re-verified handled by setContactVerified
      contact.keyChanged = existing.keyChanged;
    } else if (keyChanged === false) {
      contact.keyChanged = existing.keyChanged || false;
      contact.verified = typeof input.verified === "boolean" ? input.verified : (existing.verified || false);
    }

    if (typeof input.verified === "boolean") contact.verified = input.verified;

    await rawPut(STORE_CONTACTS, contact);
    return { contact, keyChanged, previousPublicKeyJwk: keyChanged ? knownPub : null };
  }

  async function setContactVerified(peerId, verified) {
    const existing = await getContact(peerId);
    if (!existing) throw new Error("unknown contact " + peerId);
    const contact = Object.assign({}, existing, {
      verified: !!verified,
      keyChanged: !!verified ? false : (existing.keyChanged || false),
      verifiedAt: verified ? nowIso() : (existing.verifiedAt || null)
    });
    await rawPut(STORE_CONTACTS, contact);
    return contact;
  }

  async function deleteContact(peerId) { return rawDelete(STORE_CONTACTS, peerId); }

  /* ----------------------------- messages ------------------------------ */

  function messageTs(m, existing) {
    if (typeof m.ts === "number" && isFinite(m.ts)) return m.ts;
    if (typeof m.ts === "string" && m.ts.trim() && !isNaN(Number(m.ts))) return Number(m.ts);
    const parsed = Date.parse(m.created_at || m.createdAt || m.timestamp || "");
    if (!isNaN(parsed)) return parsed;
    if (existing && typeof existing.ts === "number") return existing.ts;
    return Date.now();
  }

  function messagePeerId(m, existing) {
    return m.peerId || m.peer_id ||
      (existing && existing.peerId) ||
      m.conversation_id || m.conversationId ||
      m.recipient || m.sender || null;
  }

  /** Upsert (merge) a DECRYPTED message. Idempotent by `id`. */
  async function putMessage(m) {
    if (!m) return null;
    const id = String(m.id || randomId("msg"));
    const db = await dbOrNull();

    let existing = null;
    if (db) {
      try { existing = await reqPromise(db.transaction(STORE_MESSAGES, "readonly").objectStore(STORE_MESSAGES).get(id)); } catch (e) { existing = null; }
    }

    const merged = Object.assign({}, existing || {}, m, {
      id,
      peerId: messagePeerId(m, existing) || (existing && existing.peerId) || null,
      ts: messageTs(m, existing),
      conversation_id: m.conversation_id || m.conversationId || (existing && existing.conversation_id) || null,
      created_at: m.created_at || (existing && existing.created_at) || new Date(messageTs(m, existing)).toISOString(),
      status: m.status || (existing && existing.status) || "received",
      direction: m.direction || (existing && existing.direction) || null,
      updated_at: nowIso()
    });

    if (!db) return merged; // volatile fallback
    const tx = db.transaction(STORE_MESSAGES, "readwrite");
    tx.objectStore(STORE_MESSAGES).put(merged);
    await txPromise(tx);
    return merged;
  }

  async function getMessage(id) {
    return rawGet(STORE_MESSAGES, id);
  }

  async function setMessageStatus(id, status) {
    const existing = await getMessage(id);
    if (!existing) return null;
    return putMessage(Object.assign({}, existing, { status }));
  }

  const messageCmp = (a, b) => (a.ts || 0) - (b.ts || 0);

  /** Messages for a native peer, ordered by ts (uses the [peerId, ts] index). */
  async function listMessagesByPeer(peerId) {
    const db = await dbOrNull();
    if (!db) return [];
    const store = db.transaction(STORE_MESSAGES, "readonly").objectStore(STORE_MESSAGES);
    let rows;
    try {
      rows = await reqPromise(store.index("by_peer_ts").getAll(IDBKeyRange.bound([peerId], [peerId, Infinity])));
    } catch (e) {
      const all = await reqPromise(store.getAll());
      rows = (all || []).filter(m => m.peerId === peerId);
    }
    return (rows || []).sort(messageCmp);
  }

  async function listMessagesByConversation(conversationId) {
    const db = await dbOrNull();
    if (!db) return [];
    const store = db.transaction(STORE_MESSAGES, "readonly").objectStore(STORE_MESSAGES);
    let rows;
    try {
      rows = await reqPromise(store.index("by_conversation").getAll(conversationId));
    } catch (e) {
      const all = await reqPromise(store.getAll());
      rows = (all || []).filter(m => m.conversation_id === conversationId);
    }
    return (rows || []).sort(messageCmp);
  }

  /** Compatibility with the previous message store API. */
  async function listMessages(filter) {
    const all = await rawAll(STORE_MESSAGES);
    if (!filter) return all.sort(messageCmp);
    return all.filter(m => m.conversation_id === filter || m.peerId === filter).sort(messageCmp);
  }

  async function listIds() {
    const all = await rawAll(STORE_MESSAGES);
    return all.map(m => m.id);
  }

  async function listMessagesByStatus(status) {
    const db = await dbOrNull();
    if (!db) return [];
    const store = db.transaction(STORE_MESSAGES, "readonly").objectStore(STORE_MESSAGES);
    let rows;
    try {
      rows = await reqPromise(store.index("by_status").getAll(status));
    } catch (e) {
      const all = await reqPromise(store.getAll());
      rows = (all || []).filter(m => m.status === status);
    }
    return (rows || []).sort(messageCmp);
  }

  async function merge(msgs) {
    for (const m of msgs || []) { if (m && m.id) await putMessage(m); }
  }

  /** Conversations, newest first, one per peer/conversation. */
  /** One thread per canonical key. Native peers always merge into
      `direct:native:<peerId>` regardless of any peer-sent conversation_id. */
  function canonicalThreadKey(m) {
    const cid = m.conversation_id || "";
    if (cid.startsWith("direct:native:") && m.peerId) return "direct:native:" + m.peerId;
    return cid || m.peerId;
  }

  async function listThreads() {
    const all = (await rawAll(STORE_MESSAGES)).sort(messageCmp);
    const map = new Map();
    for (const m of all) {
      const key = canonicalThreadKey(m);
      if (!key) continue;
      map.set(key, m); // newest wins (sorted ascending)
    }
    return [...map.entries()].map(([key, last]) => ({ key, conversation_id: key, last }))
      .sort((a, b) => (b.last.ts || 0) - (a.last.ts || 0));
  }

  async function clearMessages() {
    const db = await dbOrNull();
    if (!db) return false;
    const tx = db.transaction(STORE_MESSAGES, "readwrite");
    tx.objectStore(STORE_MESSAGES).clear();
    await txPromise(tx);
    return true;
  }

  /* --------------------- one-time migration ---------------------------- */
  async function migrateLegacyMessages() {
    if (migrated) return 0;
    migrated = true;
    if (typeof global.indexedDB === "undefined") return 0;
    let oldDb;
    try { oldDb = await reqPromise(global.indexedDB.open(OLD_MESSAGES_DB)); } catch (e) { return 0; }
    try {
      if (!oldDb.objectStoreNames.contains("messages")) return 0;
      const rows = await reqPromise(oldDb.transaction("messages", "readonly").objectStore("messages").getAll());
      let n = 0;
      for (const m of rows || []) { if (m && m.id) { await putMessage(m); n++; } }
      return n;
    } catch (e) { return 0; } finally { oldDb.close(); }
  }

  /* ------------------------------ backup ------------------------------- */
  /** Everything EXCEPT the non-extractable private key (it cannot be read out). */
  async function exportBackup() {
    const identity = await loadIdentity();
    return {
      format: "africhat-vault-backup",
      version: 1,
      exportedAt: nowIso(),
      identity: identity ? {
        afriId: identity.afriId,
        publicKeyJwk: identity.publicKeyJwk,
        createdAt: identity.createdAt
      } : null,
      note: "The ECDH P-256 private key is stored non-extractable on-device and is NOT included. " +
        "Restoring this backup cannot restore signing/derivation; contacts + history can.",
      contacts: await listContacts(),
      messages: await rawAll(STORE_MESSAGES)
    };
  }

  async function init() {
    const persisted = await requestPersistence();
    await migrateLegacyMessages();
    return { persisted, db: DB_NAME };
  }

  const api = {
    DB_NAME, STORE_IDENTITY, STORE_CONTACTS, STORE_MESSAGES,
    init, requestPersistence, persistenceState, storageEstimate,
    canonical, sha256Hex, deriveAfriId,
    // identity
    loadIdentity, saveIdentity, ensureIdentity, getAfriId,
    // contacts
    listContacts, getContact, upsertContact, setContactVerified, deleteContact,
    safetyNumberFor, emojiFingerprint,
    // messages
    putMessage, getMessage, setMessageStatus,
    listMessages, listMessagesByPeer, listMessagesByConversation, listMessagesByStatus,
    listIds, merge, listThreads, clearMessages,
    // backup
    exportBackup,
    has: async (id) => !!(await getMessage(id))
  };

  global.AfriChatVault = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
