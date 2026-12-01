/* AfriChat — mobile app shell behaviour.
 *
 * Adds a native-feeling two-view flow on phones (< 768px):
 *   conversation list -> full-screen thread (back button, sticky header,
 *   sticky composer) -> back to list.
 * Also wires the "Mesh & Encryption Info" sheet, the 5-tab bottom navigation
 * and the live transport/peer status pill.
 *
 * Desktop layout is untouched: every behaviour here is additive and the CSS
 * that switches layouts lives inside a max-width media query.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const body = document.body;

  /* --------------------------- small helpers --------------------------- */
  function showToast(message) {
    const node = $("toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => node.classList.remove("show"), 2400);
  }

  function openDialog(dialog) {
    if (!dialog) return;
    try {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } catch (e) {
      dialog.setAttribute("open", "");
    }
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    try {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    } catch (e) {
      dialog.removeAttribute("open");
    }
  }

  /* ------------------------- two-view thread flow ---------------------- */
  function openThread() {
    body.classList.add("afc-thread-open");
    const messages = $("afcMessages");
    if (messages) messages.scrollTop = messages.scrollHeight;
  }

  function closeThread() {
    body.classList.remove("afc-thread-open");
  }

  document.addEventListener("africhat:thread-open", openThread);
  document.addEventListener("africhat:thread-close", closeThread);

  $("afcBack")?.addEventListener("click", closeThread);

  /* Android hardware back: close the thread first, otherwise let native decide. */
  window.AfriChatBack = function () {
    if (body.classList.contains("afc-thread-open")) {
      closeThread();
      return true;
    }
    const info = $("afcInfoDialog");
    if (info && info.hasAttribute("open")) {
      closeDialog(info);
      return true;
    }
    const more = $("mobileMoreSheet");
    if (more && more.hasAttribute("open")) {
      closeDialog(more);
      return true;
    }
    return false;
  };

  const PRIMARY_TABS = ["home", "afriid", "africhat", "afripay"];

  document.addEventListener("afritech:navigate", (event) => {
    const pageId = event.detail && event.detail.pageId;
    body.classList.toggle("afc-chat-page", pageId === "africhat");
    if (pageId !== "africhat") closeThread();
    closeDialog($("mobileMoreSheet"));

    /* app.js highlights [data-page] nav items; pages that live in the More
       sheet should highlight the More tab instead. */
    if (pageId && !PRIMARY_TABS.includes(pageId)) {
      document.querySelectorAll(".mobile-tab-item").forEach((tab) => {
        const isMore = tab.id === "mobileMoreTab";
        tab.classList.toggle("active", isMore);
        if (isMore) tab.setAttribute("aria-current", isMore ? "page" : "false");
      });
    }
  });

  /* Initial page may already be AfriChat (deep link / reload). */
  body.classList.toggle(
    "afc-chat-page",
    !!document.querySelector("#page-africhat.active")
  );

  /* --------------------------- info drawer ----------------------------- */
  const infoDialog = $("afcInfoDialog");
  const openInfo = () => openDialog(infoDialog);
  $("afcInfoOpen")?.addEventListener("click", openInfo);
  $("afcTransportPill")?.addEventListener("click", openInfo);
  $("afcInfoClose")?.addEventListener("click", () => closeDialog(infoDialog));
  infoDialog?.addEventListener("click", (event) => {
    if (event.target === infoDialog) closeDialog(infoDialog);
  });

  $("afcInfoDiagnostics")?.addEventListener("click", () => {
    const ok = window.AfriChatNativeMesh?.diagnostics?.();
    if (!ok) showToast("Native diagnostics only available in the Android app.");
    else closeDialog(infoDialog);
  });

  /* --------------------------- More sheet ------------------------------ */
  const moreSheet = $("mobileMoreSheet");
  $("mobileMoreTab")?.addEventListener("click", () => openDialog(moreSheet));
  $("mobileMoreClose")?.addEventListener("click", () => closeDialog(moreSheet));
  moreSheet?.addEventListener("click", (event) => {
    if (event.target === moreSheet) closeDialog(moreSheet);
    const target = event.target.closest("[data-page]");
    if (target) closeDialog(moreSheet);
  });

  /* ---------------------- transport / peer pill ------------------------ */
  const pill = $("afcTransportPill");
  const pillDot = $("afcPillDot");
  const pillLabel = $("afcPillLabel");
  const infoPeers = $("afcInfoPeers");
  const infoDot = $("afcInfoDot");

  function renderStatus(detail) {
    if (!detail) return;
    const connected = Number(detail.connected) || 0;
    const label = detail.transportLabel || "Native";
    const text = connected
      ? `${label} · ${connected} peer${connected === 1 ? "" : "s"}`
      : (detail.available ? "No peer · queued" : "Browser · local only");

    if (pillLabel) pillLabel.textContent = text;
    pillDot?.classList.toggle("online", connected > 0);
    pill?.setAttribute("data-state", connected > 0 ? "online" : "offline");

    const infoBarStatus = $("afcInfoBarStatus");
    if (infoBarStatus) {
      infoBarStatus.textContent = connected
        ? `${label} · ${connected} connected · ${Number(detail.verified) || 0} verified E2E`
        : (detail.available
          ? "No peer connected · messages queue on this device"
          : "Local only · native mesh needs the Android app");
    }

    if (infoPeers) {
      infoPeers.textContent = connected
        ? `${label} · ${connected} connected · ${Number(detail.verified) || 0} verified E2E`
        : "No native peer connected";
    }
    infoDot?.classList.toggle("online", connected > 0);

    const network = $("afcNetworkStatus");
    const delivery = $("afcDeliveryStatus");
    if (network && connected > 0) network.textContent = `${label} peer connected`;
    if (delivery && connected > 0) {
      delivery.textContent = "Frames are sealed before they reach the native transport";
    }
  }

  document.addEventListener("africhat:native-status", (event) => renderStatus(event.detail));
  document.addEventListener("africhat:native-error", (event) => {
    const message = event.detail?.message;
    if (message) showToast(message);
  });

  /* Initial state: reflect the native bridge as soon as it is available. */
  if (window.AfriChatNativeMesh?.available?.()) {
    window.AfriChatNativeMesh.init().then((ok) => {
      if (!ok) return;
      renderStatus({
        available: true,
        connected: 0,
        transportLabel: "Native",
        verified: 0
      });
    });
  } else {
    renderStatus({ available: false, connected: 0, transportLabel: "Browser" });
  }

  /* Keep the pill honest when the browser goes offline. */
  window.addEventListener("online", () => renderStatus({
    available: window.AfriChatNativeMesh?.available?.() || false,
    connected: window.AfriChatNativeMesh?.peersSnapshot?.().connected || 0,
    transportLabel: window.AfriChatNativeMesh?.transportLabel?.(
      window.AfriChatNativeMesh?.peersSnapshot?.().transport
    ) || "Native",
    verified: window.AfriChatNativeMesh?.verifiedCount || 0
  }));
})();
