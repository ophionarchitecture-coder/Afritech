/* AfriChat â€” runtime bridge between the NATIVE Android mesh and the E2E web core.
 *
 * Native (Kotlin NativeMesh, injected as window.NativeMesh) is a DUMB pipe of
 * OPAQUE bytes. ALL crypto stays here in window.AfriChatP2P (WebCrypto):
 *   ECDH P-256 handshake -> AES-GCM-256 seal/open -> grow-only-set merge.
 *
 * Wire format (native frame payload = UTF-8 JSON):
 *   kind "hello"     { v, pub: <ECDH public JWK>, name }
 *   kind "hello-ack" { v, pub: <ECDH public JWK>, name }
 *   kind "msg"       { __p2p: "msg", message: <sealed>, hops: 8 }
 *
 * The native layer only sees these bytes. It never derives keys or decrypts.
 * NOT audited. No guaranteed delivery. Multi-hop relay is not implemented.
 */
(function (global) {
  "use strict";

  const P = () => global.AfriChatP2P;
  const Vault = () => global.AfriChatVault || null;

  /* ------------------------------ encoding ------------------------------ */
  function b64encode(bytes) {
    const a = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof Buffer !== "undefined") return Buffer.from(a).toString("base64");
    let s = "";
    for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
    return btoa(s);
  }

  function b64decode(str) {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(str, "base64"));
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const enc = (s) => new TextEncoder().encode(s);
  const dec = (b) => new TextDecoder().decode(b);

  /* ------------------------------ state -------------------------------- */
  let identity = null;
  let ready = false;
  let selfName = "AfriChat";
  const sharedKeys = new Map();   // peerId -> CryptoKey
  const transportOf = new Map();  // peerId -> "ble" | "wifi" | "tcp"
  const pending = new Map();      // peerId -> [envelope]
  const acked = new Set();        // peerId we already sent hello-ack to
  const earlyEvents = [];         // events that arrived before identity was ready

  function nativeApi() { return global.NativeMesh || null; }
  function available() { return !!nativeApi(); }

  function safeJson(text) {
    try { return typeof text === "string" ? JSON.parse(text) : text; } catch (e) { return null; }
  }

  function transportLabel(t) {
    if (t === "ble") return "Direct BLE";
    if (t === "wifi") return "Wi-Fi Direct";
    if (t === "tcp") return "TCP link";
    return "Native";
  }

  /* --------------------------- status events --------------------------- */
  function peersSnapshot() {
    const api = nativeApi();
    if (!api || !api.status) return { connected: 0, transport: "none", peers: [] };
    const s = safeJson(api.status());
    if (!s) return { connected: 0, transport: "none", peers: [] };
    const peers = Array.isArray(s.peers) ? s.peers : [];
    for (const p of peers) {
      if (p && p.peerId && p.transport) transportOf.set(p.peerId, p.transport);
    }
    return {
      connected: peers.length,
      transport: s.transport || (peers[0] && peers[0].transport) || "none",
      peers: peers.map(p => ({
        peerId: p.peerId,
        transport: p.transport || "unknown",
        label: transportLabel(p.transport),
        verified: sharedKeys.has(p.peerId)
      }))
    };
  }

  function emitStatus(extra) {
    const snap = peersSnapshot();
    const detail = Object.assign({
      available: available(),
      connected: snap.connected,
      transport: snap.transport,
      transportLabel: transportLabel(snap.transport),
      peers: snap.peers,
      verified: snap.peers.filter(p => p.verified).length
    }, extra || {});
    document.dispatchEvent(new CustomEvent("africhat:native-status", { detail }));
    return detail;
  }

  function emitError(where, message) {
    document.dispatchEvent(new CustomEvent("africhat:native-error", {
      detail: { where: where || "native", message: String(message || "unknown error") }
    }));
  }

  /* --------------------------- native -> JS ---------------------------- */
  function sendHello(peerId, kind) {
    const api = nativeApi();
    if (!api || !identity || !peerId) return false;
    const payload = JSON.stringify({
      v: 1,
      pub: identity.publicKeyJwk,
      name: selfName,
      afriId: identity.afriId || null
    });
    try {
      return api.send(peerId, kind || "hello", b64encode(enc(payload)));
    } catch (e) {
      emitError("hello", e && e.message);
      return false;
    }
  }

  /** Persist the peer in the vault + warn if a known contact's key changes. */
  async function rememberContact(peerId, body, transport) {
    const vault = Vault();
    if (!vault || !body || !body.pub) return;
    try {
      const result = await vault.upsertContact({
        peerId,
        publicKeyJwk: body.pub,
        afriId: body.afriId || null,
        name: body.name || "",
        transport: transport || null
      });
      if (result && result.keyChanged) {
        const detail = {
          peerId,
          previousPublicKeyJwk: result.previousPublicKeyJwk,
          publicKeyJwk: body.pub,
          safetyNumber: result.contact ? result.contact.safetyNumber : null,
          emojiFingerprint: result.contact ? result.contact.emojiFingerprint : null,
          message: "Known contact presented a DIFFERENT ECDH P-256 key. " +
            "Could be reinstall/key reset or a machine-in-the-middle. Verify the safety number out-of-band."
        };
        document.dispatchEvent(new CustomEvent("africhat:contact-key-changed", { detail }));
        emitError("contact-key-changed", detail.message);
      }
    } catch (e) { /* vault is best-effort */ }
  }

  async function onHello(peerId, body, kind) {
    const p = P();
    if (!p || !identity) return;
    if (!body || !body.pub) return;
    try {
      const key = await p.deriveSharedKey(identity.privateKey, body.pub);
      sharedKeys.set(peerId, key);
      if (kind === "hello" && !acked.has(peerId)) {
        acked.add(peerId);
        sendHello(peerId, "hello-ack");
      }
      await rememberContact(peerId, body, transportOf.get(peerId));
      emitStatus({ lastPeer: peerId });
      await flushPending(peerId);
    } catch (e) {
      emitError("hello", e && e.message);
    }
  }

  async function flushPending(peerId) {
    const queued = pending.get(peerId);
    if (!queued || !queued.length) return;
    pending.delete(peerId);
    for (const message of queued) {
      await sendToPeer(peerId, message);
    }
  }

  async function onEnvelope(peerId, envelope) {
    const p = P();
    if (!p) return;
    const msg = (envelope && envelope.message) ? envelope.message : envelope;
    if (!msg || !msg.id) return;

    let plain = msg;
    let e2e = false;
    if (msg.enc) {
      const key = sharedKeys.get(peerId);
      if (!key) {
        // Key exchange not finished yet: hold the ciphertext, never the plaintext.
        const q = pending.get(peerId) || [];
        q.push({ __p2p: "msg", message: msg, hops: 8 });
        pending.set(peerId, q);
        return;
      }
      try {
        plain = await p.open(key, msg);
        e2e = true;
      } catch (e) {
        emitError("open", "decrypt failed: " + (e && e.message));
        return;
      }
    }

    const transport = transportOf.get(peerId) || "native";

    // Persist the DECRYPTED message in the vault before notifying the UI.
    const vault = Vault();
    if (vault) {
      try {
        await vault.putMessage(Object.assign({}, plain, {
          peerId,
          conversation_id: plain.conversation_id || ("direct:native:" + peerId),
          direction: "in",
          status: "received",
          transport,
          e2e
        }));
      } catch (e) { /* best-effort */ }
    }

    document.dispatchEvent(new CustomEvent("africhat:native-message", {
      detail: { peerId, message: plain, transport, e2e }
    }));
  }

  async function handleEvent(raw) {
    const ev = safeJson(raw);
    if (!ev) return;
    if (!ready && ev.type !== "status" && ev.type !== "peers") {
      earlyEvents.push(ev);
      return;
    }
    switch (ev.type) {
      case "message":
        return onWire(ev.peerId, ev.kind || "msg", ev.data);
      case "connected":
        if (ev.transport) transportOf.set(ev.peerId, ev.transport);
        sendHello(ev.peerId);
        emitStatus();
        return;
      case "disconnected":
        sharedKeys.delete(ev.peerId);
        acked.delete(ev.peerId);
        transportOf.delete(ev.peerId);
        emitStatus();
        return;
      case "peerFound":
        emitStatus({ discovered: ev });
        return;
      case "status":
      case "peers":
        emitStatus({ message: ev.message });
        return;
      case "error":
        emitError(ev.where, ev.error);
        return;
      default:
        return;
    }
  }

  async function onWire(peerId, kind, dataB64) {
    let text;
    try { text = dec(b64decode(dataB64)); } catch (e) { return; }
    let body;
    try { body = JSON.parse(text); } catch (e) {
      emitError("frame", "invalid JSON frame");
      return;
    }
    if (kind === "hello" || kind === "hello-ack") return onHello(peerId, body, kind);
    return onEnvelope(peerId, body);
  }

  /* --------------------------- JS -> native ---------------------------- */
  function wireMessage(message) {
    const out = {
      v: message.v || 1,
      id: message.id,
      kind: message.kind || "text",
      conversation_id: message.conversation_id || null,
      sender: message.sender || null,
      recipient: message.recipient || null,
      created_at: message.created_at || new Date().toISOString(),
      body: message.body == null ? "" : String(message.body)
    };
    return out;
  }

  async function sealFor(peerId, message) {
    const p = P();
    const key = sharedKeys.get(peerId);
    if (!p || !key) return null;
    return p.seal(key, wireMessage(message));
  }

  async function sendToPeer(peerId, message) {
    const api = nativeApi();
    if (!api || !peerId) return { queued: true, e2e: false, transport: "none" };
    const sealed = await sealFor(peerId, message);
    if (!sealed) {
      const q = pending.get(peerId) || [];
      q.push({ __p2p: "msg", message: wireMessage(message), hops: 8 });
      pending.set(peerId, q);
      sendHello(peerId);
      return { queued: true, e2e: false, transport: transportOf.get(peerId) || "none" };
    }
    const envelope = { __p2p: "msg", message: sealed, hops: 8 };
    const ok = api.send(peerId, "msg", b64encode(enc(JSON.stringify(envelope))));
    const result = {
      queued: !ok,
      e2e: !!ok,
      transport: transportOf.get(peerId) || "unknown"
    };

    // Persist the outgoing DECRYPTED message in the vault.
    const vault = Vault();
    if (vault) {
      try {
        const wire = wireMessage(message);
        await vault.putMessage(Object.assign({}, wire, {
          peerId,
          conversation_id: wire.conversation_id || message.conversation_id || ("direct:native:" + peerId),
          direction: "out",
          status: result.queued ? "queued" : "sent",
          transport: result.transport,
          e2e: result.e2e
        }));
      } catch (e) { /* best-effort */ }
    }
    return result;
  }

  async function sendBroadcast(message) {
    const snap = peersSnapshot();
    if (!snap.peers.length) {
      return { queued: true, e2e: false, transport: "queued", peers: 0 };
    }
    let anySent = false;
    let anyE2e = false;
    for (const peer of snap.peers) {
      const r = await sendToPeer(peer.peerId, message);
      anySent = anySent || !r.queued;
      anyE2e = anyE2e || r.e2e;
    }
    return {
      queued: !anySent,
      e2e: anyE2e,
      transport: snap.transport,
      peers: snap.peers.length
    };
  }

  /* ------------------------------ init --------------------------------- */
  async function init(options) {
    options = options || {};
    selfName = options.name || selfName;
    const p = P();
    if (!p) {
      emitError("init", "AfriChatP2P not loaded");
      return false;
    }
    if (!identity) {
      try {
        const vault = Vault();
        if (vault) {
          try { await vault.init(); } catch (e) { /* fall through */ }
          // Persistent, NON-EXTRACTABLE ECDH P-256 keypair + stable afriId.
          identity = await vault.ensureIdentity();
        }
        if (!identity) identity = await p.generateIdentity();
      } catch (e) {
        emitError("identity", e && e.message);
        return false;
      }
    }
    ready = true;
    global.NativeMeshDispatch = handleEvent;

    if (available()) {
      // Greet peers that connected before the WebView finished loading.
      const snap = peersSnapshot();
      for (const peer of snap.peers) sendHello(peer.peerId);
      emitStatus();
    }

    while (earlyEvents.length) {
      const ev = earlyEvents.shift();
      handleEvent(ev);
    }
    return true;
  }

  function diagnostics() {
    const api = nativeApi();
    if (api && typeof api.openDiagnostics === "function") {
      api.openDiagnostics();
      return true;
    }
    return false;
  }

  function connectTcp(host, port) {
    const api = nativeApi();
    if (!api || typeof api.connectTcp !== "function") return false;
    return api.connectTcp(host, Number(port) || 8988);
  }

  global.AfriChatNativeMesh = {
    init,
    available,
    diagnostics,
    connectTcp,
    handleEvent,
    sendToPeer,
    sendBroadcast,
    peersSnapshot,
    transportLabel,
    b64encode,
    b64decode,
    get identity() { return identity; },
    get verifiedCount() { return sharedKeys.size; },
    get afriId() { return identity ? identity.afriId : null; },
    get publicKeyJwk() { return identity ? identity.publicKeyJwk : null; }
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
