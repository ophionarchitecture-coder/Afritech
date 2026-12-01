/* AfriChat — local-first + offline + peer-to-peer messaging (NO Supabase).
   Renders on-device history + contacts and, when the native Android bridge is
   present, seals messages with AfriChatP2P and hands the ciphertext to the
   native transport. The transport is a dumb pipe; crypto stays here.
   Honest: local + offline; no guaranteed delivery; not audited. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const P = () => window.AfriChatP2P;
  const el = {
    dot: $("afcNetworkDot"), network: $("afcNetworkStatus"), delivery: $("afcDeliveryStatus"), badge: $("afcAccountBadge"),
    searchForm: $("afcUserSearchForm"), search: $("afcUserSearch"), results: $("afcUserResults"), list: $("afcConversationList"),
    nearby: $("afcNearbyPeers"),
    title: $("afcChatTitle"), subtitle: $("afcChatSubtitle"), mode: $("afcChatMode"), messages: $("afcMessages"),
    composer: $("afcComposer"), input: $("afcMessageInput"), send: $("afcSendButton"), hint: $("afcComposerHint")
  };
  if (!el.composer) return;

  /* ------------------------------ storage ------------------------------ */
  function fallbackStore() {
    const map = new Map();
    const cmp = (a, b) => (+new Date(a.created_at) || 0) - (+new Date(b.created_at) || 0);
    return {
      async putMessage(m) { map.set(m.id, m); },
      async getMessage(id) { return map.get(id) || null; },
      async listMessages(cid) { return [...map.values()].filter(m => !cid || m.conversation_id === cid).sort(cmp); },
      async listIds() { return [...map.keys()]; },
      async merge(msgs) { for (const m of msgs || []) if (!map.has(m.id)) map.set(m.id, m); }
    };
  }

  const indexed = (() => {
    try { return !!P()?.createLocalStore && typeof indexedDB !== "undefined"; } catch (e) { return false; }
  })();
  // Persistent vault first (IndexedDB africhat_vault_v1), then the legacy store,
  // then in-memory. Threads + contacts + identity survive app restarts.
  const primary = window.AfriChatVault || (indexed ? P().createLocalStore() : null);
  const fallback = fallbackStore();
  const store = {
    async putMessage(m) { try { if (primary) return await primary.putMessage(m); } catch (e) { /* fall through */ } return fallback.putMessage(m); },
    async getMessage(id) { try { if (primary) return await primary.getMessage(id); } catch (e) { /* fall through */ } return fallback.getMessage(id); },
    async listMessages(cid) { try { if (primary) return await primary.listMessages(cid); } catch (e) { /* fall through */ } return fallback.listMessages(cid); },
    async listIds() { try { if (primary) return await primary.listIds(); } catch (e) { /* fall through */ } return fallback.listIds(); },
    async merge(msgs) { try { if (primary) return await primary.merge(msgs); } catch (e) { /* fall through */ } return fallback.merge(msgs); }
  };

  let activeConversation = null;
  let activePeer = null;
  let nativePeers = [];

  function notice(node, text, large = false) { if (!node) return; node.replaceChildren(); const p = document.createElement("p"); p.className = `chat-empty${large ? " large-empty" : ""}`; p.textContent = text; node.appendChild(p); }
  const time = v => { const d = new Date(v); return Number.isNaN(+d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
  const selfId = () =>
  window.afritechContactIdentity?.id ||
  window.AfriIDLocal?.getIdentity?.()?.id ||
  window.AfriChatNativeMesh?.afriId ||
  "local";
  const short = id => (id || "?").replace(/^direct:/, "").split(":").filter(Boolean).slice(-1)[0] || "Conversation";

  function showToast(message) {
    const node = $("toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => node.classList.remove("show"), 2400);
  }

  function networkStatus() {
    const nativeConnected = nativePeers.length > 0;
    const online = navigator.onLine;
    el.dot?.classList.toggle("offline", !online && !nativeConnected);
    if (!nativeConnected && el.network) {
      el.network.textContent = online ? "Connected" : "Offline — local mode";
      el.network.dataset.locked = "1";
    }
    if (el.mode) el.mode.textContent = nativeConnected ? "E2E" : "READY";
    if (el.delivery && !nativeConnected) {
      el.delivery.textContent = "Local-first; connect a native peer to deliver; offline queue on this device";
    }
  }

  /* --------------------------- message badges -------------------------- */
  function badgeSpecs(m) {
    const specs = [];
    const queued = m.delivery === "queued" || m._pending;
    if (queued) specs.push({ label: "Queued", cls: "queued" });
    if (m.transport === "ble") specs.push({ label: "Direct BLE", cls: "ble" });
    if (m.transport === "wifi") specs.push({ label: "Wi-Fi Direct", cls: "wifi" });
    if (m.transport === "tcp") specs.push({ label: "TCP link", cls: "tcp" });
    if (m.e2e) specs.push({ label: "Verified E2E", cls: "e2e" });
    if (!specs.length && m.delivery === "sent") specs.push({ label: "Sent", cls: "wifi" });
    return specs;
  }

  function renderBadges(m) {
    const specs = badgeSpecs(m);
    if (!specs.length) return null;
    const wrap = document.createElement("span");
    wrap.className = "msg-badges";
    for (const spec of specs) {
      const badge = document.createElement("span");
      badge.className = `msg-badge ${spec.cls}`;
      badge.textContent = spec.label;
      wrap.appendChild(badge);
    }
    return wrap;
  }

  /* -------------------------- conversation list ------------------------ */
  async function renderConversationList() {
    if (!el.list) return;
    const msgs = await store.listMessages(null).catch(() => []);
    const byConv = new Map();
    for (const m of msgs) {
      if (!byConv.has(m.conversation_id)) byConv.set(m.conversation_id, []);
      byConv.get(m.conversation_id).push(m);
    }
    el.list.replaceChildren();
    if (!byConv.size) {
      notice(el.list, "No conversations yet. Tap a nearby peer or open the standalone P2P chat.");
      return;
    }
    const rows = [...byConv.entries()].sort((a, b) => {
      const at = a[1][a[1].length - 1]?.created_at || 0;
      const bt = b[1][b[1].length - 1]?.created_at || 0;
      return (+new Date(bt) || 0) - (+new Date(at) || 0);
    });
    for (const [cid, list] of rows) {
      const last = list[list.length - 1];
      const b = document.createElement("button");
      b.type = "button";
      b.className = "conversation-item afc-conversation";
      b.dataset.id = cid;

      const avatar = document.createElement("span");
      avatar.className = "conversation-avatar";
      avatar.textContent = (short(cid)[0] || "C").toUpperCase();

      const copy = document.createElement("span");
      copy.className = "conversation-copy";
      const name = document.createElement("strong");
      name.textContent = short(cid);
      const preview = document.createElement("small");
      preview.textContent = `${last.body ? last.body.slice(0, 46) : "No messages yet"} · ${list.length} msg${list.length === 1 ? "" : "s"}`;
      copy.append(name, preview);

      const meta = document.createElement("span");
      meta.className = "conversation-meta";
      const stamp = document.createElement("small");
      stamp.textContent = time(last.created_at);
      meta.appendChild(stamp);
      if (last.e2e) {
        const lock = document.createElement("span");
        lock.className = "conversation-lock";
        lock.textContent = "E2E";
        meta.appendChild(lock);
      }

      b.append(avatar, copy, meta);
      b.addEventListener("click", () => openConversation(cid));
      el.list.appendChild(b);
    }
  }

  /* ----------------------------- messages ------------------------------ */
  async function renderMessages(cid) {
    if (!el.messages) return;
    const rows = await store.listMessages(cid).catch(() => []);
    el.messages.replaceChildren();
    if (!rows.length) { notice(el.messages, "No messages yet.", true); return; }
    const me = selfId();
    for (const m of rows) {
      const bubble = document.createElement("article");
      bubble.className = `message ${m.sender === me ? "sent" : "received"}`;
      const body = document.createElement("div");
      body.className = "message-body";
      body.textContent = m.body || "";
      const meta = document.createElement("small");
      meta.className = "message-meta";
      meta.textContent = time(m.created_at);
      const badges = renderBadges(m);
      if (badges) meta.appendChild(badges);
      bubble.append(body, meta);
      el.messages.appendChild(bubble);
    }
    el.messages.scrollTop = el.messages.scrollHeight;
  }

  function setThreadHeader(title, subtitle) {
    if (el.title) el.title.textContent = title;
    if (el.subtitle) el.subtitle.textContent = subtitle;
  }

  async function openConversation(cid) {
    activeConversation = cid;
    activePeer = null;
    setThreadHeader(short(cid), "local · peer-to-peer");
    el.input.disabled = false; el.send.disabled = false;
    el.hint.textContent = "Sealed in the browser, then handed to the native transport.";
    document.querySelectorAll(".afc-conversation").forEach(b => b.classList.toggle("selected", b.dataset.id === cid));
    document.dispatchEvent(new CustomEvent("africhat:thread-open"));
    await renderMessages(cid);
  }

  function openNativePeer(peer) {
    activePeer = peer.peerId;
    activeConversation = `direct:native:${peer.peerId}`;
    setThreadHeader("Native peer", `${peer.label} · ECDH handshake ${peer.verified ? "verified" : "in progress"}`);
    el.input.disabled = false; el.send.disabled = false;
    el.hint.textContent = "Messages are sealed with this peer's ECDH key before the transport sees them.";
    document.dispatchEvent(new CustomEvent("africhat:thread-open"));
    renderMessages(activeConversation);
  }

  function renderNearby(peers) {
    if (!el.nearby) return;
    el.nearby.replaceChildren();
    if (!peers.length) {
      notice(el.nearby, "No native peer connected. The browser build stays local-only.");
      return;
    }
    for (const peer of peers) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chat-user-result afc-native-peer";
      const avatar = document.createElement("span");
      avatar.className = "conversation-avatar";
      avatar.textContent = peer.transport === "ble" ? "B" : (peer.transport === "tcp" ? "T" : "W");
      const copy = document.createElement("span");
      copy.className = "conversation-copy";
      const name = document.createElement("strong");
      name.textContent = peer.label || "Native peer";
      const small = document.createElement("small");
      small.textContent = `${peer.peerId}${peer.verified ? " · verified E2E" : " · handshaking"}`;
      copy.append(name, small);
      const action = document.createElement("span");
      action.className = "chat-user-action";
      action.textContent = "Open ›";
      b.append(avatar, copy, action);
      b.addEventListener("click", () => openNativePeer(peer));
      el.nearby.appendChild(b);
    }
  }

  /* ----------------------------- composer ------------------------------ */
  el.composer.addEventListener("submit", async e => {
    e.preventDefault();
    const bodyText = el.input.value.trim();
    if (!bodyText || !activeConversation) return;
    const me = selfId();
    const msg = {
      v: P()?.VERSION || 1,
      id: (crypto.randomUUID ? crypto.randomUUID() : "m-" + Date.now() + Math.random().toString(36).slice(2)),
      kind: "text",
      conversation_id: activeConversation,
      sender: me,
      recipient: activePeer || null,
      created_at: new Date().toISOString(),
      body: bodyText,
      delivery: "queued"
    };
    el.send.disabled = true;
    try {
      await store.putMessage(msg);
      el.input.value = "";
      await renderMessages(activeConversation);
      await renderConversationList();

      const bridge = window.AfriChatNativeMesh;
      if (bridge?.available?.()) {
        const result = activePeer
          ? await bridge.sendToPeer(activePeer, msg)
          : await bridge.sendBroadcast(msg);
        msg.delivery = result.queued ? "queued" : "sent";
        msg.transport = result.transport;
        msg.e2e = !!result.e2e;
        await store.putMessage(msg);
        await renderMessages(activeConversation);
        await renderConversationList();
        if (result.queued) showToast("No sealed peer yet — message queued on this device.");
      }
    } finally {
      el.send.disabled = !activeConversation;
    }
  });

  el.searchForm?.addEventListener("submit", async e => {
    e.preventDefault();
    const q = el.search.value.trim().toLowerCase();
    const msgs = await store.listMessages(null).catch(() => []);
    const ids = [...new Set(msgs.map(m => m.conversation_id))].filter(id => id.toLowerCase().includes(q));
    el.results.replaceChildren();
    if (!ids.length) { notice(el.results, q ? "No local match. Add a contact or connect a peer." : "Local contacts + conversations appear here."); return; }
    for (const id of ids) { const b = document.createElement("button"); b.type = "button"; b.className = "chat-user-result"; b.textContent = id; b.addEventListener("click", () => openConversation(id)); el.results.appendChild(b); }
  });

  /* saved contact click -> start a local conversation (NOT a live P2P connection) */
  document.addEventListener("africhat:startconversation", async e => {
    const contact = e.detail; if (!contact || !contact.id) return;
    const pair = [selfId(), contact.id].sort();
    const cid = "direct:" + pair.join(":");
    activePeer = null;
    activeConversation = cid;
    setThreadHeader(contact.displayName || contact.username || "Conversation",
      (contact.username ? `@${contact.username} · ` : "") + "saved contact · connect a peer to deliver");
    el.input.disabled = false; el.send.disabled = false;
    el.hint.textContent = "Local conversation. Connect a native peer to deliver sealed frames.";
    document.dispatchEvent(new CustomEvent("africhat:thread-open"));
    await renderMessages(cid);
    await renderConversationList();
  });

  /* ------------------------- native bridge events ---------------------- */
  document.addEventListener("africhat:native-status", (event) => {
    const detail = event.detail || {};
    nativePeers = Array.isArray(detail.peers) ? detail.peers : [];
    renderNearby(nativePeers);
    networkStatus();
    if (nativePeers.length && el.delivery) {
      el.delivery.textContent = `${detail.transportLabel || "Native"} · ${detail.verified || 0} verified E2E`;
    }
  });

  document.addEventListener("africhat:native-message", async (event) => {
    const detail = event.detail || {};
    const message = detail.message;
    if (!message || !message.id) return;
    const msg = Object.assign({}, message);
    if (!msg.conversation_id) {
      const pair = [selfId(), msg.sender || "peer"].sort();
      msg.conversation_id = "direct:" + pair.join(":");
    }
    msg.delivery = "received";
    msg.transport = detail.transport || "native";
    msg.e2e = !!detail.e2e;
    await store.putMessage(msg);
    if (activeConversation === msg.conversation_id) await renderMessages(activeConversation);
    await renderConversationList();
    showToast(`E2E message · ${window.AfriChatNativeMesh?.transportLabel?.(detail.transport) || "Native"}`);
  });

  document.addEventListener("africhat:native-error", (event) => {
    if (event.detail?.message) showToast(event.detail.message);
  });

  /* WARN loudly if a known contact's ECDH P-256 key changes. */
  document.addEventListener("africhat:contact-key-changed", (event) => {
    const d = event.detail || {};
    showToast("⚠️ " + (d.message || "Known contact presented a different key! Verify safety number."));
    renderConversationList();
  });

  /* refresh on identity + connection changes */
  window.addEventListener("online", networkStatus);
  window.addEventListener("offline", networkStatus);
  document.addEventListener("afritech:contactidentity", () => { if (el.badge) el.badge.textContent = window.afritechContactIdentity ? "LOCAL ID" : "LOCAL"; });
  document.addEventListener("africhat:p2p-message", () => { if (activeConversation) renderMessages(activeConversation); renderConversationList(); });

  if (el.badge) el.badge.textContent = "LOCAL";
  networkStatus();
  renderConversationList();
  renderNearby([]);
})();
