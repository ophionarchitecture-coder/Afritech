/* Standalone offline peer-to-peer chat UI on top of window.AfriChatP2P.
   Manual / QR signaling (no server). End-to-end encrypted 1:1. Local-first. */
(function () {
  "use strict";
  const P = window.AfriChatP2P;
  const $ = id => document.getElementById(id);

  if (!P) { $("status").textContent = "P2P layer (africhat-p2p.js) failed to load."; return; }
  if (!P.hasRTC) { $("status").textContent = "This browser has no WebRTC RTCPeerConnection. P2P unavailable; app still works offline via local storage."; }

  const store = P.createLocalStore();
  const outboxAdapter = { async all() { return outbox; }, async put(m) { const i = outbox.findIndex(x => x.id === m.id); if (i >= 0) outbox[i] = m; else outbox.push(m); }, async delete(id) { const i = outbox.findIndex(x => x.id === id); if (i >= 0) outbox.splice(i, 1); } };
  let outbox = []; // device-local pending; persisted best-effort below
  const OUTBOX_KEY = "africhat-p2p-outbox";

  function saveOutbox() { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox)); } catch (e) { /* */ } }
  function loadOutbox() { try { outbox = JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]"); } catch (e) { outbox = []; } }
  const origPut = outboxAdapter.put, origDelete = outboxAdapter.delete;
  outboxAdapter.put = async m => { await origPut(m); saveOutbox(); };
  outboxAdapter.delete = async id => { await origDelete(id); saveOutbox(); };

  const queue = P.createOutbox(outboxAdapter);

  let identity = null;     // { keyPair, publicKeyJwk, ... }
  let peer = null;         // WebRTC peer
  let sharedKey = null;    // AES-GCM shared key with connected peer
  let peerPublicJwk = null;
  let myPeerId = "peer-" + Math.random().toString(36).slice(2, 12);
  let conversationId = "direct";
  let iAmInviter = false;
  const CONVERSATION_KEY = "africhat-p2p-conversation";
  try { conversationId = localStorage.getItem(CONVERSATION_KEY) || "direct"; } catch (e) { /* */ }

  function setStatus(s) { $("status").textContent = s; }
  function myId() { return myPeerId; }

  /* ---------- local identity (per session; key not persisted to a server) ---------- */
  async function initIdentity() {
    identity = await P.generateIdentity();
    $("peerId").textContent = myPeerId;
    $("myPub").value = JSON.stringify(identity.publicKeyJwk || {});
  }

  /* ---------- signaling ---------- */
  async function signalOut(obj) { $("outSignal").value = P.manualSignalBlob(obj); }

  async function createInvite() {
    if (!P.hasRTC) return;
    iAmInviter = true;
    peer = P.createPeer({ initiator: true });
    wirePeer(peer);
    const offer = await peer.createOffer();
    await signalOut({ kind: "invite", offer, pub: identity.publicKeyJwk, from: myId(), conversation_id: conversationId });
    $("acceptAnswer").disabled = false;
    setStatus("Invite created. Send the outgoing signal to your peer, then paste their answer and Accept answer.");
  }

  async function acceptInvite(blob) {
    const sig = P.parseManualSignalBlob(blob);
    if (!sig || sig.kind !== "invite") { setStatus("That is not an invite."); return; }
    iAmInviter = false;
    peer = P.createPeer({ initiator: false });
    wirePeer(peer);
    peerPublicJwk = sig.pub || null;
    const answer = await peer.acceptOffer(sig.offer);
    await signalOut({ kind: "answer", answer, pub: identity.publicKeyJwk, from: myId(), conversation_id: sig.conversation_id || conversationId });
    if (sig.conversation_id) { conversationId = sig.conversation_id; try { localStorage.setItem(CONVERSATION_KEY, conversationId); } catch (e) { /* */ } }
    setStatus("Answer created. Send the outgoing signal back to the inviter.");
  }

  async function acceptAnswer(blob) {
    const sig = P.parseManualSignalBlob(blob);
    if (!sig || sig.kind !== "answer") { setStatus("That is not an answer."); return; }
    peerPublicJwk = sig.pub || null;
    await peer.acceptAnswer(sig.answer);
    setStatus("Answer accepted. Waiting for connection…");
  }

  async function deriveShared() {
    if (!peerPublicJwk) return;
    try {
      sharedKey = await P.deriveSharedKey(identity.privateKey, peerPublicJwk);
      // Safety number: BOTH peers compute the same value from both public keys.
      // Compare out-of-band to detect machine-in-the-middle. Not a guarantee.
      const sn = await P.safetyNumber(identity.publicKeyJwk, peerPublicJwk);
      const el = $("safety");
      if (el) el.innerHTML = "Safety number: <code>" + sn + "</code><br>Compare with your peer out-of-band. Match = no MITM at setup; <b>not a guarantee</b>.";
    } catch (e) { setStatus("Could not derive encryption key: " + e.message); }
  }

  /* ---------- peer wiring ---------- */
  function wirePeer(p) {
    p.on("open", async () => {
      await deriveShared();
      $("send").disabled = false;
      setStatus("Connected. End-to-end encrypted" + (sharedKey ? "" : " (no shared key!)") + ". Offline now; no server involved.");
      flush();
    });
    p.on("close", () => { $("send").disabled = true; setStatus("Peer disconnected. Messages queue locally until reconnected."); });
    p.on("message", async (msg) => { await receive(msg); });
  }

  /* ---------- messaging (local-first + E2E + outbox) ---------- */
  function conversationIdFor() { return conversationId; }

  async function receive(msg) {
    try {
      let plain = msg;
      if (msg && msg.enc) { if (!sharedKey) return; plain = await P.open(sharedKey, msg); }
      if (!plain || !plain.id) return;
      // receiver dedup
      if (await store.getMessage(plain.id)) return;
      await store.putMessage(Object.assign({}, plain, { _received: true }));
      render(await store.listMessages(conversationIdFor()));
    } catch (e) { setStatus("Could not decrypt/accept a message."); }
  }

  async function sendMessage(text) {
    text = text.trim(); if (!text) return;
    const msg = {
      v: P.VERSION, id: (crypto.randomUUID ? crypto.randomUUID() : "m-" + Date.now() + "-" + Math.random().toString(36).slice(2)),
      kind: P.KIND.TEXT, conversation_id: conversationIdFor(), sender: myId(), recipient: null,
      created_at: new Date().toISOString(), body: text
    };
    // store our own copy locally first (local-first)
    await store.putMessage(msg);
    render(await store.listMessages(conversationIdFor()));
    // enqueue for delivery; we encrypt at send time so plaintext never leaves the device
    await queue.enqueue(msg);
    await flush();
  }

  async function flush() {
    if (!peer || !sharedKey) return;
    await queue.flush(async (m) => {
      if (!peer) throw new Error("no peer");
      const sealed = await P.seal(sharedKey, m); // body removed; encrypted; AAD-bound
      peer.send(sealed);                          // throws if channel not open -> retry
      // delivery ack not guaranteed at app layer; receiver dedups. At-least-once.
    });
  }

  /* ---------- render ---------- */
  function render(messages) {
    const box = $("messages"); box.replaceChildren();
    for (const m of messages) {
      const el = document.createElement("div");
      el.className = "m " + (m.sender === myId() ? "me" : "them");
      const body = document.createElement("div"); body.textContent = m.body || ""; // never innerHTML
      const meta = document.createElement("small"); meta.textContent = new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      el.append(body, meta); box.appendChild(el);
    }
    box.scrollTop = box.scrollHeight;
  }

  async function showHistory() { render(await store.listMessages(conversationIdFor())); }

  /* ---------- copy helpers ---------- */
  async function copy(text) { try { await navigator.clipboard.writeText(text); setStatus("Copied."); } catch (e) { setStatus("Copy failed; select and copy manually."); } }

  /* ---------- events ---------- */
  $("createInvite").addEventListener("click", () => createInvite().catch(e => setStatus(e.message)));
  $("acceptInvite").addEventListener("click", () => { const b = $("inSignal").value.trim(); if (b) acceptInvite(b).catch(e => setStatus(e.message)); });
  $("acceptAnswer").addEventListener("click", () => { const b = $("inSignal").value.trim(); if (b) acceptAnswer(b).catch(e => setStatus(e.message)); });
  /* short-code rendezvous (optional relay; NOT offline; NOT Wi-Fi Direct/BLE) */
  function relayUrl() {
    const v = ($("relayUrl").value || "").trim(); if (v) return v;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    return proto + "://" + location.host + "/signal";
  }
  async function shortCode(initiator) {
    if (!P.hasRTC) { setStatus("No WebRTC in this browser."); return; }
    const code = initiator ? P.makeShortCode(6) : ($("shortCode").value || "").trim().toUpperCase();
    if (!code) { setStatus("Enter the short code."); return; }
    $("shortCode").value = code;
    try {
      const res = await P.connectShortCode({ wsUrl: relayUrl(), code, initiator, pub: identity.publicKeyJwk, iceServers: [] });
      peer = res.peer; iAmInviter = initiator; wirePeer(peer);
      if (res.peerPub) res.peerPub.then(pub => { peerPublicJwk = pub; deriveShared(); });
      setStatus((initiator ? "Created short code " + code + ". Share it; " : "Joining " + code + "; ") + "waiting for peer over relay… (not offline; not Wi-Fi Direct/BLE)");
    } catch (e) { setStatus("Short-code connect failed: " + e.message + " (relay reachable? short code match?)"); }
  }
  $("shortInvite").addEventListener("click", () => shortCode(true));
  $("shortJoin").addEventListener("click", () => shortCode(false));

  $("pasteIn").addEventListener("click", () => {
    const b = $("inSignal").value.trim(); if (!b) return;
    let sig; try { sig = P.parseManualSignalBlob(b); } catch (e) { setStatus("Not a valid signal blob."); return; }
    if (sig.kind === "invite") acceptInvite(b).catch(e => setStatus(e.message));
    else if (sig.kind === "answer") acceptAnswer(b).catch(e => setStatus(e.message));
    else setStatus("Unknown signal kind.");
  });
  $("copyPub").addEventListener("click", () => copy(JSON.stringify(identity.publicKeyJwk || {})));
  $("copyCard").addEventListener("click", () => copy(JSON.stringify(P.contactCardV2({ id: myId(), username: myId(), displayName: "AfriChat P2P", publicKeyJwk: identity.publicKeyJwk }), null, 0)));
  $("composer").addEventListener("submit", async (ev) => { ev.preventDefault(); const v = $("input").value; $("input").value = ""; await sendMessage(v); });
  $("history").addEventListener("click", () => showHistory());
  $("send").disabled = true;

  /* flush queued when back online */
  window.addEventListener("online", () => flush());

  /* ---------- init ---------- */
  loadOutbox();
  initIdentity().then(() => { render([]); setStatus(P.hasRTC ? "Ready. Create an invite or accept one. Works offline." : "Ready (no WebRTC; P2P unavailable in this browser)."); }).catch(e => setStatus(e.message));
})();
