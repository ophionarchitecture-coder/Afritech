/* AfriChat — local-first + offline + peer-to-peer messaging (NO Supabase).
   This page renders your on-device history + contacts. Full P2P connect (WebRTC +
   manual/QR signaling + end-to-end encryption + safety number) is in the
   standalone page: africhat/africhat-p2p-chat.html. Core: window.AfriChatP2P.
   Honest: local + offline; cross-distance needs connectivity; no guaranteed
   delivery; not audited. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const P = () => window.AfriChatP2P;
  const el = {
    dot: $("afcNetworkDot"), network: $("afcNetworkStatus"), delivery: $("afcDeliveryStatus"), badge: $("afcAccountBadge"),
    searchForm: $("afcUserSearchForm"), search: $("afcUserSearch"), results: $("afcUserResults"), list: $("afcConversationList"),
    title: $("afcChatTitle"), subtitle: $("afcChatSubtitle"), mode: $("afcChatMode"), messages: $("afcMessages"),
    composer: $("afcComposer"), input: $("afcMessageInput"), send: $("afcSendButton"), hint: $("afcComposerHint")
  };
  if (!el.composer) return;

  const store = P()?.createLocalStore ? P().createLocalStore() : null;
  let activeConversation = null;

  function notice(node, text, large = false) { if (!node) return; node.replaceChildren(); const p = document.createElement("p"); p.className = `chat-empty${large ? " large-empty" : ""}`; p.textContent = text; node.appendChild(p); }
  const time = v => { const d = new Date(v); return Number.isNaN(+d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };

  function networkStatus() {
    const online = navigator.onLine;
    el.dot?.classList.toggle("offline", !online);
    if (el.network) { el.network.textContent = online ? "Connected" : "Offline — local mode"; el.network.dataset.locked = "1"; }
    if (el.mode) el.mode.textContent = "READY";
    if (el.delivery) el.delivery.textContent = "Local-first; peer-to-peer in standalone P2P chat; offline queue on this device";
  }

  async function renderConversationList() {
    if (!store || !el.list) return;
    const msgs = await store.listMessages(null).catch(() => []);
    const byConv = new Map();
    for (const m of msgs) { if (!byConv.has(m.conversation_id)) byConv.set(m.conversation_id, []); byConv.get(m.conversation_id).push(m); }
    el.list.replaceChildren();
    if (!byConv.size) { notice(el.list, "No conversations yet. Add a contact or open standalone P2P chat."); return; }
    for (const [cid, list] of byConv) {
      const b = document.createElement("button"); b.type = "button"; b.className = "conversation-item afc-conversation"; b.dataset.id = cid;
      const name = document.createElement("strong"); name.textContent = "Conversation";
      const small = document.createElement("small"); small.textContent = `${list.length} message${list.length === 1 ? "" : "s"}`;
      b.append(name, small); b.addEventListener("click", () => openConversation(cid)); el.list.appendChild(b);
    }
  }

  async function renderMessages(cid) {
    if (!store) { notice(el.messages, "Local store unavailable.", true); return; }
    const rows = await store.listMessages(cid).catch(() => []);
    el.messages.replaceChildren();
    if (!rows.length) { notice(el.messages, "No messages yet.", true); return; }
    const selfId = window.afritechContactIdentity?.id || null;
    for (const m of rows) {
      const bubble = document.createElement("article"); bubble.className = `message ${m.sender === selfId ? "sent" : "received"}`;
      const body = document.createElement("div"); body.className = "message-body"; body.textContent = m.body || "";
      const meta = document.createElement("small"); meta.textContent = `${time(m.created_at)}${m._pending ? " · waiting to sync" : ""}`;
      bubble.append(body, meta); el.messages.appendChild(bubble);
    }
    el.messages.scrollTop = el.messages.scrollHeight;
  }

  async function openConversation(cid) {
    activeConversation = cid; el.title.textContent = "Conversation"; el.subtitle.textContent = "local · peer-to-peer";
    el.input.disabled = false; el.send.disabled = false; el.hint.textContent = "Messages are stored on this device; P2P delivery in standalone chat.";
    document.querySelectorAll(".afc-conversation").forEach(b => b.classList.toggle("selected", b.dataset.id === cid));
    await renderMessages(cid);
  }

  // Local-first composer: store on device. P2P delivery handled by standalone P2P chat / AfriChatP2P.
  el.composer.addEventListener("submit", async e => {
    e.preventDefault(); const body = el.input.value.trim(); if (!body || !activeConversation) return;
    const selfId = window.afritechContactIdentity?.id || "local";
    const msg = { v: P()?.VERSION || 1, id: (crypto.randomUUID ? crypto.randomUUID() : "m-" + Date.now() + Math.random().toString(36).slice(2)), kind: "text", conversation_id: activeConversation, sender: selfId, created_at: new Date().toISOString(), body };
    el.send.disabled = true;
    try { if (store) await store.putMessage(msg); el.input.value = ""; await renderMessages(activeConversation); await renderConversationList(); }
    finally { el.send.disabled = !activeConversation; }
  });

  el.searchForm?.addEventListener("submit", async e => {
    e.preventDefault(); const q = el.search.value.trim().toLowerCase();
    const msgs = store ? await store.listMessages(null).catch(() => []) : [];
    const ids = [...new Set(msgs.map(m => m.conversation_id))].filter(id => id.toLowerCase().includes(q));
    el.results.replaceChildren();
    if (!ids.length) { notice(el.results, q ? "No local match. Add a contact or connect P2P." : "Local contacts + conversations appear here."); return; }
    for (const id of ids) { const b = document.createElement("button"); b.type = "button"; b.className = "chat-user-result"; b.textContent = id; b.addEventListener("click", () => openConversation(id)); el.results.appendChild(b); }
  });

  /* saved contact click -> start a local conversation (NOT a live P2P connection) */
  document.addEventListener("africhat:startconversation", async e => {
    const contact = e.detail; if (!contact || !contact.id) return;
    const selfId = window.afritechContactIdentity?.id || "local";
    const pair = [selfId, contact.id].sort();
    const cid = "direct:" + pair.join(":");
    activeConversation = cid;
    el.title.textContent = contact.displayName || contact.username || "Conversation";
    el.subtitle.textContent = (contact.username ? `@${contact.username} · ` : "") + "saved contact · connect P2P to deliver";
    el.input.disabled = false; el.send.disabled = false;
    el.hint.textContent = "Local conversation. To DELIVER peer-to-peer, connect P2P (safety number) in standalone P2P chat.";
    document.querySelectorAll(".afc-conversation").forEach(b => b.classList.toggle("selected", b.dataset.id === cid));
    await renderMessages(cid); await renderConversationList();
  });

  /* refresh on identity + connection changes */
  window.addEventListener("online", networkStatus); window.addEventListener("offline", networkStatus);
  document.addEventListener("afritech:contactidentity", () => { el.badge.textContent = window.afritechContactIdentity ? "LOCAL ID" : "LOCAL"; });
  document.addEventListener("africhat:p2p-message", () => { if (activeConversation) renderMessages(activeConversation); renderConversationList(); });

  if (el.badge) el.badge.textContent = "LOCAL";
  networkStatus(); renderConversationList();
})();
