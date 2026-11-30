/* ============================================================================
   AfriChat — peer-to-peer + offline layer (local-first)
   ----------------------------------------------------------------------------
   HONEST SCOPE. This adds real building blocks; it is NOT a claim of a
   production-grade, censorship-resistant mesh. Read this before relying on it.

   WHAT THIS PROVIDES (pure browser, no required server for messaging):
     - Local-first message store (IndexedDB, in-memory fallback). Source of truth
       is on-device; sync is background + optional. Append-only by message id.
     - CRDT-style convergence WITHOUT a server: messages are immutable, uniquely
       identified, and MERGED (union by id, deterministic order). Two devices
       that sync in any order converge to the same state. No last-write-wins on
       message bodies. (Not a full CRDT framework; a simple grow-only set.)
     - Idempotent, reliable OUTBOX: stable client id, at-least-once delivery,
       receiver dedup, retry + exponential backoff, delivery states, crash
       recovery. Combined with receiver dedup this is effectively-once.
     - END-TO-END ENCRYPTION via the Web Crypto API: per-device ECDH P-256
       keypair; shared secret per peer; AES-GCM 256 message encryption with
       additional authenticated data. No third-party crypto, no network.
     - WEBRTC transport: RTCDataChannel direct peer-to-peer. Works same-device
       and same-LAN with NO internet; internet P2P uses STUN; symmetric NATs
       may need a TURN relay (TURN carries ciphertext, is NOT message storage,
       but needs internet infrastructure).
     - SIGNALING without a server: BroadcastChannel (same device) AND manual /
       QR copy-paste of offer/answer blobs. QR contact cards already exist for
       exchanging identity + public keys offline.
     - BASIC MESH / GOSSIP relay: connected peers forward ciphertext they have
       not seen (dedup + TTL), store-and-forward + re-sync on (re)connect.
       Relays cannot read contents. This is NOT proven multi-hop routing,
       NOT anonymity, NOT guaranteed delivery across partitions.
     - Graceful DEGRADATION: pure-P2P when peers are reachable; OPTIONAL
       fallback callback (e.g. your own optional sync) when no peer is; fully
       offline operation when neither is available.

   WHAT THIS DOES NOT PROVIDE (honest limits):
     - No guaranteed delivery across network partitions. Offline + no peer +
       no server = message waits in outbox until something becomes reachable.
       NOTHING works across distance with literally zero connectivity.
     - No forward secrecy / no key ratcheting; long-term device keys. No key
       rotation/revocation UX; no key backup; no safety-number verification UI.
       E2E protects against a passive relay/server, NOT against a compromised
       endpoint, and NOT against metadata analysis. No group encryption.
     - No native mobile layer. Web CANNOT do BLE advertising, Wi-Fi Direct,
       Android Nearby, or background P2P when the page is closed. True mesh on
       mobile needs a native Android/iOS app. (AfriNet / Android mesh = separate.)
     - No anonymity, no traffic padding, no protection from a global observer.
     - No production anti-spam / rate-limiting / abuse controls built in here;
       combine with authenticated rooms + participant authorization + limits.
   SECURITY STATUS: newly written; NOT independently audited; NOT proven by a
   live two-device test in this environment. See readme + tests. AfriID here is
   local-first per-device identity (afriid-local.js); don't claim more.

   Pure helpers + crypto are exported for Node tests (no browser APIs required
   for canonical/merge/outbox; crypto needs Web Crypto `crypto.subtle`).
   ========================================================================== */
(function (global) {
  "use strict";

  const VERSION = 1;

  const DELIVERY = Object.freeze({
    QUEUED: "queued",
    SENDING: "sending",
    SENT: "sent",
    DELIVERED: "delivered",
    FAILED: "failed"
  });

  const KIND = Object.freeze({ TEXT: "text", RECEIPT: "receipt", SYNC: "sync", CONTROL: "control" });

  /* ----------------------------- encoding ------------------------------ */

  function b64encode(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof Buffer !== "undefined") return Buffer.from(arr).toString("base64");
    let bin = "";
    for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin);
  }

  function b64decode(str) {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(str, "base64"));
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function utf8(s) { return new TextEncoder().encode(s); }
  function fromUtf8(b) { return new TextDecoder().decode(b); }

  /* -------------------- canonical form + merging ----------------------- */

  // Deterministic stringify (sorted keys, recursively). Stable across devices.
  function canonical(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    const keys = Object.keys(value).sort();
    return "{" + keys.map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  }

  function timeMs(v) { const t = +new Date(v); return Number.isFinite(t) ? t : 0; }

  function messageCmp(a, b) {
    const d = timeMs(a.created_at) - timeMs(b.created_at);
    if (d) return d;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  }

  // Union by stable id (first occurrence wins; identical id == identical msg),
  // deterministic order. Grow-only-set CRDT semantics.
  function mergeMessages(lists) {
    const byId = new Map();
    for (const list of lists || []) {
      for (const m of list || []) {
        if (m && typeof m.id === "string" && m.id && !byId.has(m.id)) byId.set(m.id, m);
      }
    }
    return [...byId.values()].sort(messageCmp);
  }

  // Fields covered by encryption AAD + any external signature. Bind context.
  function aadFor(m) {
    return canonical({
      v: m.v || VERSION,
      id: m.id,
      kind: m.kind || KIND.TEXT,
      conversation_id: m.conversation_id || null,
      sender: m.sender || null,
      recipient: m.recipient || null,
      created_at: m.created_at || null
    });
  }

  /* ------------------------------ outbox ------------------------------- */

  function defaultBackoff(attempts) { return Math.min(30000, 1000 * Math.pow(2, attempts - 1)); }

  function memoryAdapter() {
    const map = new Map();
    return {
      async all() { return [...map.values()]; },
      async put(m) { map.set(m.id, m); },
      async delete(id) { map.delete(id); }
    };
  }

  // adapter: { all(), put(record), delete(id) } ; records are plain JSON.
  function createOutbox(adapter, options) {
    const opts = options || {};
    const maxAttempts = opts.maxAttempts || 8;

    async function find(id) {
      const all = await adapter.all();
      return all.find(m => m.id === id) || null;
    }

    async function enqueue(msg) {
      if (!msg || typeof msg.id !== "string" || !msg.id) throw new Error("message.id (stable client id) required");
      const existing = await find(msg.id);
      if (existing) return existing; // idempotent: never enqueue duplicates
      const rec = Object.assign({}, msg, {
        v: msg.v || VERSION,
        kind: msg.kind || KIND.TEXT,
        created_at: msg.created_at || new Date().toISOString(),
        state: DELIVERY.QUEUED,
        attempts: 0,
        nextAttemptAt: 0,
        queuedAt: new Date().toISOString()
      });
      await adapter.put(rec);
      return rec;
    }

    async function flush(send, flushOpts) {
      flushOpts = flushOpts || {};
      const now = flushOpts.now || Date.now;
      const backoff = flushOpts.backoff || defaultBackoff;
      const rows = (await adapter.all())
        // include SENDING for crash recovery; retry QUEUED + FAILED; nothing terminal here
        .filter(m => m.state === DELIVERY.QUEUED || m.state === DELIVERY.SENDING || m.state === DELIVERY.FAILED)
        .filter(m => !m.nextAttemptAt || m.nextAttemptAt <= now())
        .sort(messageCmp);

      let sent = 0, failed = 0;
      for (const m of rows) {
        await adapter.put(Object.assign({}, m, { state: DELIVERY.SENDING }));
        try {
          const ack = await send(m); // resolve only when accepted (or relayed)
          await adapter.delete(m.id); // at-least-once + receiver dedup => effectively-once
          sent++;
          if (flushOpts.onSent) await flushOpts.onSent(m, ack);
        } catch (e) {
          const attempts = (m.attempts || 0) + 1;
          const dead = attempts >= maxAttempts;
          await adapter.put(Object.assign({}, m, {
            attempts,
            state: dead ? DELIVERY.FAILED : DELIVERY.QUEUED,
            nextAttemptAt: now() + backoff(attempts),
            lastError: String((e && e.message) || e)
          }));
          failed++;
          if (flushOpts.onError) flushOpts.onError(m, e);
        }
      }
      return { sent, failed, remaining: (await adapter.all()).length };
    }

    async function list() { return adapter.all(); }
    async function remove(id) { return adapter.delete(id); }
    return { enqueue, flush, list, remove, STATE: DELIVERY };
  }

  /* ------------------------------- crypto ------------------------------ */

  const EC = { name: "ECDH", namedCurve: "P-256" };

  function subtle() {
    const c = global.crypto || global.webcrypto;
    if (!c || !c.subtle) throw new Error("Web Crypto (crypto.subtle) unavailable; secure context required");
    return c.subtle;
  }

  function randomBytes(n) {
    const c = global.crypto || global.webcrypto;
    return c.getRandomValues(new Uint8Array(n));
  }

  // Per-device long-term ECDH P-256 keypair. Private key is NON-extractable by default.
  // Pass { extractable: true } only if you must persist/export it (e.g. device-local key backup);
  // store it securely on-device and re-import as non-extractable for use.
  async function generateIdentity(options) {
    const extractable = !!(options && options.extractable);
    const pair = await subtle().generateKey(EC, extractable, ["deriveKey", "deriveBits"]);
    let publicKeyJwk = null;
    try { publicKeyJwk = await subtle().exportKey("jwk", pair.publicKey); } catch (e) { /* */ }
    return { keyPair: pair, publicKeyJwk, publicKey: pair.publicKey, privateKey: pair.privateKey };
  }

  async function exportPrivateKeyJwk(pairOrPrivate) {
    const priv = pairOrPrivate.privateKey || pairOrPrivate;
    return subtle().exportKey("jwk", priv);
  }

  // Re-import a persisted private key as NON-extractable for use; public key stays shareable.
  async function rebuildIdentity(privateKeyJwk, publicKeyJwk) {
    const privateKey = await subtle().importKey("jwk", privateKeyJwk, EC, false, ["deriveKey", "deriveBits"]);
    let publicKey = null;
    try { publicKey = await subtle().importKey("jwk", publicKeyJwk, EC, true, []); } catch (e) { /* */ }
    return { privateKey, publicKey, publicKeyJwk, keyPair: { privateKey, publicKey } };
  }

  // Symmetric safety number for out-of-band verification. Both peers compute the SAME value
  // from both public keys. Comparing it out-of-band detects a machine-in-the-middle.
  // It is NOT a guarantee; verify through a trusted channel. (No UI built in here.)
  async function safetyNumber(pubA, pubB) {
    const a = canonical(pubA || {}), b = canonical(pubB || {});
    const sorted = [a, b].sort();
    const hex = await sha256Hex(sorted.join("|"));
    return hex.replace(/(.{5})/g, "$1 ").trim().toUpperCase(); // 8 groups of 5 hex
  }

  async function exportPublicKeyJwk(pairOrPublic) {
    const pub = pairOrPublic.publicKey || pairOrPublic;
    return subtle().exportKey("jwk", pub);
  }

  async function importPublicKeyJwk(jwk) {
    return subtle().importKey("jwk", jwk, EC, false, []);
  }

  // Derive the AES-GCM-256 shared key for a peer. `other` = public JWK or CryptoKey.
  async function deriveSharedKey(privateKey, other) {
    const pub = (typeof other === "object" && other.kty) ? await importPublicKeyJwk(other) : other;
    return subtle().deriveKey(
      { name: "ECDH", public: pub },
      privateKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  // Encrypt plaintext for a holder of the matching shared key. AES-GCM + AAD.
  async function encrypt(sharedKey, plaintext, aad) {
    const iv = randomBytes(12);
    const additionalData = aad ? utf8(typeof aad === "string" ? aad : canonical(aad)) : undefined;
    const ct = await subtle().encrypt(
      { name: "AES-GCM", iv, additionalData, tagLength: 128 },
      sharedKey,
      utf8(String(plaintext))
    );
    return { iv: b64encode(iv), ciphertext: b64encode(new Uint8Array(ct)) };
  }

  async function decrypt(sharedKey, ivB64, ciphertextB64, aad) {
    const iv = b64decode(ivB64);
    const additionalData = aad ? utf8(typeof aad === "string" ? aad : canonical(aad)) : undefined;
    const pt = await subtle().decrypt(
      { name: "AES-GCM", iv, additionalData, tagLength: 128 },
      sharedKey,
      b64decode(ciphertextB64)
    );
    return fromUtf8(new Uint8Array(pt));
  }

  // Build an encrypted message envelope. `recipient` set => only recipient can read.
  async function seal(sharedKey, message) {
    const aad = aadFor(message);
    const body = (message.body == null) ? "" : String(message.body);
    const enc = await encrypt(sharedKey, body, aad);
    return Object.assign({}, message, { body: undefined, enc: { alg: "AES-GCM-256", iv: enc.iv, ciphertext: enc.ciphertext } });
  }

  async function open(sharedKey, message) {
    if (!message.enc) return message; // already plaintext
    const aad = aadFor(message);
    const body = await decrypt(sharedKey, message.enc.iv, message.enc.ciphertext, aad);
    const copy = Object.assign({}, message, { body });
    delete copy.enc;
    return copy;
  }

  async function sha256Hex(text) {
    const digest = await subtle().digest("SHA-256", utf8(String(text)));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  }

  // Unambiguous short code for rendezvous (no ambiguous chars). Requires a reachable relay.
  function makeShortCode(len) { const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; const n = len || 6; const r = randomBytes(n); let s = ""; for (let i = 0; i < n; i++) s += alphabet[r[i] % alphabet.length]; return s; }

  /* ---------------- short-code signaling relay (optional) ----------------
     Needs a REACHABLE relay (e.g. this server's /signal WebSocket). The relay
     forwards OPAQUE signaling only; messages stay P2P + end-to-end encrypted;
     relay isn't message storage; not offline; not mesh; not Supabase; not TURN.
     Falls back to manual/QR when no relay. `iceServers: []` => host-only (LAN).
     -------------------------------------------------------------------- */
  async function connectShortCode(opts) {
    opts = opts || {};
    const wsUrl = opts.wsUrl, code = String(opts.code || "").toUpperCase();
    const initiator = !!opts.initiator;
    if (!wsUrl || !code) throw new Error("connectShortCode needs wsUrl + short code");
    if (typeof global.WebSocket !== "function") throw new Error("WebSocket not available");
    const peer = createPeer({ initiator: initiator, iceServers: opts.iceServers });
    const sep = wsUrl.indexOf("?") >= 0 ? "&" : "?";
    const ws = new global.WebSocket(wsUrl + sep + "code=" + encodeURIComponent(code));
    const opened = new Promise((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("signaling connection failed")); });
    // E2E KEY EXCHANGE over the relay (relay forwards opaque; can't read; key verified out-of-band via safety number).
    let resolvePeerPub; const peerPub = new Promise(r => { resolvePeerPub = r; });
    ws.onmessage = async (ev) => {
      let msg; try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch (e) { return; }
      if (!msg) return;
      if (msg.__p2p_pub) { resolvePeerPub(msg.__p2p_pub); return; }
      if (initiator) { if (msg.type === "answer") { try { await peer.acceptAnswer(msg); } catch (e) { /* */ } } }
      else if (msg.type === "offer") { try { const answer = await peer.acceptOffer(msg); ws.send(JSON.stringify(answer)); } catch (e) { /* */ } }
    };
    await opened;
    if (opts.pub) { try { ws.send(JSON.stringify({ __p2p_pub: opts.pub })); } catch (e) { /* */ } }
    if (initiator) { const offer = await peer.createOffer(); ws.send(JSON.stringify(offer)); }
    return { peer: peer, ws: ws, code: code, peerPub: peerPub };
  }

  /* ----------------------- manual / QR signaling ----------------------- */

  function manualSignalBlob(x) { return b64encode(utf8(JSON.stringify(x))); }
  function parseManualSignalBlob(blob) { return JSON.parse(fromUtf8(b64decode(String(blob).trim()))); }

  // Contact-card v2 (P2P). Keeps existing v1 fields + adds a public key.
  function contactCardV2(identity) {
    return {
      v: 2,
      kind: "afritech-contact",
      id: identity.id,                 // stable peer id (local AfriID UUID; or random peer id in pure-P2P)
      username: identity.username || "",
      display_name: identity.displayName || identity.display_name || "",
      publicKeyJwk: identity.publicKeyJwk || null, // ECDH P-256; safe to share publicly
      sigPublicKeyJwk: identity.sigPublicKeyJwk || null // optional ECDSA, reserved
    };
  }

  /* ---------------------- WebRTC peer + signaling ---------------------- */

  const hasRTC = typeof global.RTCPeerConnection === "function";

  function createPeer(opts) {
    opts = opts || {};
    if (!hasRTC) throw new Error("WebRTC RTCPeerConnection not available in this environment");
    const iceServers = opts.iceServers || [{ urls: "stun:stun.l.google.com:19302" }];
    const pc = new global.RTCPeerConnection({ iceServers });
    let dc = null;
    const listeners = { message: [], open: [], close: [], signal: [] };

    function emit(kind) {
      const args = [].slice.call(arguments, 1);
      (listeners[kind] || []).slice().forEach(fn => { try { fn.apply(null, args); } catch (e) { /* listener error */ } });
    }
    function on(kind, fn) { (listeners[kind] = listeners[kind] || []).push(fn); return function () { const i = listeners[kind].indexOf(fn); if (i >= 0) listeners[kind].splice(i, 1); }; }

    function wireChannel(channel) {
      dc = channel;
      try { channel.binaryType = "arraybuffer"; } catch (e) { /* */ }
      channel.onopen = () => emit("open");
      channel.onclose = () => emit("close");
      channel.onmessage = (ev) => {
        let data = ev.data;
        if (typeof data === "string") { try { data = JSON.parse(data); } catch (e) { /* raw string */ } }
        emit("message", data);
      };
    }

    if (opts.initiator !== false) { try { wireChannel(pc.createDataChannel("africhat", { ordered: true })); } catch (e) { /* */ } }
    pc.ondatachannel = (ev) => wireChannel(ev.channel);
    pc.onicecandidate = (ev) => { if (ev.candidate) emit("signal", { candidate: ev.candidate }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed" || pc.connectionState === "disconnected") emit("close");
    };

    function gathered() {
      if (pc.iceGatheringState === "complete") return Promise.resolve();
      return new Promise(resolve => {
        function check() { if (pc.iceGatheringState === "complete") { pc.removeEventListener("icegatheringstatechange", check); resolve(); } }
        pc.addEventListener("icegatheringstatechange", check);
        setTimeout(resolve, 2000); // don't hang on environments without ICE
      });
    }
    function desc(d) { return (d && typeof d.toJSON === "function") ? d.toJSON() : d; }

    async function createOffer() { const o = await pc.createOffer(); await pc.setLocalDescription(o); await gathered(); return desc(pc.localDescription); }
    async function acceptOffer(offer) { await pc.setRemoteDescription(offer); const a = await pc.createAnswer(); await pc.setLocalDescription(a); await gathered(); return desc(pc.localDescription); }
    async function acceptAnswer(answer) { await pc.setRemoteDescription(answer); }
    async function addSignal(sig) { if (sig && sig.candidate) { try { await pc.addIceCandidate(sig.candidate); } catch (e) { /* */ } } }

    function send(data) {
      if (!dc || dc.readyState !== "open") throw new Error("peer channel not open");
      dc.send(typeof data === "string" ? data : JSON.stringify(data));
    }
    function close() { try { if (dc) dc.close(); } catch (e) { /* */ } try { pc.close(); } catch (e) { /* */ } emit("close"); }

    return { pc, send, on, close, createOffer, acceptOffer, acceptAnswer, addSignal, get state() { return pc.connectionState; } };
  }

  function createBroadcastSignaler(name, onSignal) {
    name = name || "afritech-africhat-p2p-signal";
    if (typeof global.BroadcastChannel !== "function") return { send() {}, close() {} };
    const bc = new global.BroadcastChannel(name);
    bc.onmessage = (ev) => { if (onSignal) onSignal(ev.data); };
    return { send(data) { try { bc.postMessage(data); } catch (e) { /* */ } }, close() { try { bc.close(); } catch (e) { /* */ } } };
  }

  /* ----------------------- local-first message store ------------------- */

  function createMemoryStore() {
    const map = new Map();
    return {
      async putMessage(m) { map.set(m.id, m); },
      async getMessage(id) { return map.get(id) || null; },
      async listMessages(conversationId) { return [...map.values()].filter(m => !conversationId || m.conversation_id === conversationId).sort(messageCmp); },
      async listIds() { return [...map.keys()]; },
      async has(id) { return map.has(id); },
      async merge(msgs) { mergeMessages([[...map.values()], msgs]).forEach(m => map.set(m.id, m)); }
    };
  }

  // IndexedDB-backed store with in-memory fallback. DB: afritech-africhat-p2p.
  function createLocalStore() {
    if (typeof global.indexedDB === "undefined") return createMemoryStore();
    const DB = "afritech-africhat-p2p", STORE = "messages", VERSION_DB = 1;
    let dbp = null;
    function openDB() {
      if (dbp) return dbp;
      dbp = new Promise((resolve, reject) => {
        const req = global.indexedDB.open(DB, VERSION_DB);
        req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" }); };
        req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); resolve(req.result); };
        req.onerror = () => reject(req.error);
      });
      return dbp;
    }
    function tx(mode, fn) {
      return openDB().then(db => new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode); const s = t.objectStore(STORE); const r = fn(s);
        t.oncomplete = () => resolve(r && r.result !== undefined ? r.result : undefined);
        t.onerror = () => reject(t.error); t.onabort = () => reject(t.error || new Error("tx aborted"));
      }));
    }
    return {
      putMessage(m) { return tx("readwrite", s => s.put(m)); },
      getMessage(id) { return openDB().then(db => new Promise((res, rej) => { const r = db.transaction(STORE, "readonly").objectStore(STORE).get(id); r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error); })); },
      listMessages(conversationId) { return openDB().then(db => new Promise((res, rej) => { const r = db.transaction(STORE, "readonly").objectStore(STORE).getAll(); r.onsuccess = () => res((r.result || []).filter(m => !conversationId || m.conversation_id === conversationId).sort(messageCmp)); r.onerror = () => rej(r.error); })); },
      listIds() { return openDB().then(db => new Promise((res, rej) => { const r = db.transaction(STORE, "readonly").objectStore(STORE).getAllKeys(); r.onsuccess = () => res(r.result || []); r.onerror = () => rej(r.error); })); },
      has(id) { return this.getMessage(id).then(m => !!m); },
      async merge(msgs) { for (const m of msgs || []) { const ex = await this.getMessage(m.id); if (!ex) await this.putMessage(m); } }
    };
  }

  /* ------------------------------ mesh relay --------------------------- */

  const ENVELOPE = Object.freeze({ MSG: "msg", HAVE: "have", WANT: "want", BUNDLE: "bundle" });

  // `transport`: { send(peerId, obj), peers() -> [peerId], onMessage(fn) } supplied by caller,
  // OR use links added via addPeer(peerId, link) where link.send(obj).
  function createMesh(opts) {
    opts = opts || {};
    const self = opts.self || ("peer-" + b64encode(randomBytes(9)).replace(/[^A-Za-z0-9]/g, "").slice(0, 12));
    const store = opts.store || createMemoryStore();
    const onMessage = opts.onMessage || function () {};
    const onRelay = opts.onRelay || function () {};
    const ttl = (opts.ttl != null) ? opts.ttl : 8;
    const maxSeen = opts.maxSeen || 10000;
    const seen = new Set();
    const peers = new Map(); // peerId -> link { send(obj) }

    function markSeen(id) { if (seen.has(id)) return false; seen.add(id); if (seen.size > maxSeen) seen.delete(seen.values().next().value); return true; }

    function addPeer(peerId, link) { peers.set(peerId, link); syncWith(peerId); }
    function removePeer(peerId) { peers.delete(peerId); }
    function peerIds() { return [...peers.keys()]; }

    function rawSend(peerId, obj) { const l = peers.get(peerId); if (!l) return false; try { l.send(obj); return true; } catch (e) { return false; } }
    function rawBroadcast(obj, exceptPeerId) { let n = 0; for (const id of peers.keys()) { if (id === exceptPeerId) continue; if (rawSend(id, obj)) n++; } return n; }

    async function syncWith(peerId) { const ids = await store.listIds(); rawSend(peerId, { __p2p: ENVELOPE.HAVE, ids }); }

    // Publish a (possibly already-encrypted) message. Stored locally + gossiped.
    async function publish(message) {
      if (!message || !message.id) throw new Error("message.id required");
      message = Object.assign({}, message, { v: message.v || VERSION });
      const isNew = markSeen(message.id);
      if (isNew) { await store.putMessage(message); onMessage(message, self); }
      rawBroadcast({ __p2p: ENVELOPE.MSG, message, hops: ttl }, null);
      return message;
    }

    async function receive(fromPeerId, envelope) {
      if (!envelope || typeof envelope !== "object") return;
      const kind = envelope.__p2p;
      if (kind === ENVELOPE.MSG) {
        const m = envelope.message;
        if (!m || !m.id) return;
        if (!markSeen(m.id)) return; // dup
        const existing = await store.getMessage(m.id);
        if (!existing) await store.putMessage(m);
        onMessage(m, fromPeerId);
        // gossip relay: forward ciphertext to other peers (relay can't read it), respecting ttl
        const hops = (typeof envelope.hops === "number" ? envelope.hops : ttl) - 1;
        if (hops > 0) { rawBroadcast({ __p2p: ENVELOPE.MSG, message: m, hops }, fromPeerId); onRelay(m, fromPeerId); }
      } else if (kind === ENVELOPE.HAVE) {
        const have = new Set(envelope.ids || []);
        const ids = await store.listIds();
        const want = ids.filter(id => !have.has(id));
        rawSend(fromPeerId, { __p2p: ENVELOPE.WANT, ids: [...have].filter(id => !seen.has(id) && !ids.includes(id)) });
        if (want.length) rawSend(fromPeerId, { __p2p: ENVELOPE.BUNDLE, messages: await collect(want) });
      } else if (kind === ENVELOPE.WANT) {
        const bundle = await collect(envelope.ids || []);
        if (bundle.length) rawSend(fromPeerId, { __p2p: ENVELOPE.BUNDLE, messages: bundle });
      } else if (kind === ENVELOPE.BUNDLE) {
        for (const m of envelope.messages || []) await receive(fromPeerId, { __p2p: ENVELOPE.MSG, message: m, hops: 0 });
      }
    }

    async function collect(ids) { const out = []; for (const id of ids) { const m = await store.getMessage(id); if (m) out.push(m); } return out; }

    // Wire a raw transport that emits incoming envelopes.
    function attach(transport) {
      const off = transport.onMessage ? transport.onMessage((fromPeerId, env) => { receive(fromPeerId, env); }) : null;
      return () => { if (off) off(); };
    }

    return { self, publish, receive, addPeer, removePeer, peerIds, syncWith, attach, store, get seenCount() { return seen.size; } };
  }

  /* --------------------------------- API ------------------------------- */

  const api = {
    VERSION, DELIVERY, KIND, ENVELOPE,
    canonical, messageCmp, mergeMessages, aadFor, timeMs,
    createOutbox, memoryAdapter,
    generateIdentity, exportPublicKeyJwk, exportPrivateKeyJwk, rebuildIdentity, importPublicKeyJwk, deriveSharedKey, encrypt, decrypt, seal, open, sha256Hex, safetyNumber,
    b64encode, b64decode,
    manualSignalBlob, parseManualSignalBlob, contactCardV2, makeShortCode, connectShortCode,
    hasRTC, createPeer, createBroadcastSignaler,
    createMemoryStore, createLocalStore, createMesh
  };

  global.AfriChatP2P = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
