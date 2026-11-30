/* Local QR contact exchange. Scanning saves a contact card, not a verified identity or connection. */
(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const el = {
    openDialog: $("afcOpenContacts"),
    dialog: $("afcContactsDialog"),
    closeDialog: $("afcCloseContacts"),
    showQr: $("afcShowMyQr"),
    startScan: $("afcStartScan"),
    image: $("afcQrImage"),
    panel: $("afcContactPanel"),
    status: $("afcContactStatus"),
    ownQr: $("afcOwnQr"),
    qr: $("afcQrCode"),
    qrLabel: $("afcQrLabel"),
    camera: $("afcCameraPanel"),
    video: $("afcCameraVideo"),
    stopScan: $("afcStopScan"),
    preview: $("afcContactPreview"),
    previewName: $("afcPreviewName"),
    previewUsername: $("afcPreviewUsername"),
    previewId: $("afcPreviewId"),
    approve: $("afcApproveContact"),
    cancel: $("afcCancelContact"),
    contacts: $("afcSavedContacts"),
    requestStorage: $("afcRequestStorage"),
    storageStatus: $("afcStorageStatus"),
    storageUsage: $("afcStorageUsage")
  };

  if (!el.panel) return;

  const databaseName = "afritech-africhat-local";
  const databaseVersion = 2;
  const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const usernamePattern = /^[a-z0-9_]{3,24}$/;
  let identity = window.afritechContactIdentity || null;
  let pendingContact = null;
  let stream = null;
  let animationFrame = 0;
  let lastFrameTime = 0;

  function setStatus(message) {
    el.status.textContent = message;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "Unknown";
    if (bytes < 1024) return `${bytes} bytes`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = bytes / 1024;
    let unit = units[0];
    for (let index = 1; value >= 1024 && index < units.length; index += 1) {
      value /= 1024;
      unit = units[index];
    }
    return `${value.toFixed(1)} ${unit}`;
  }

  async function refreshStorageInfo() {
    const storage = navigator.storage;
    if (!storage?.estimate) {
      el.storageStatus.textContent = "This browser does not report local storage retention.";
      el.storageUsage.textContent = "Contacts and offline chat data remain subject to browser storage limits.";
      el.requestStorage.disabled = true;
      return;
    }

    try {
      const estimate = await storage.estimate();
      el.storageUsage.textContent = Number.isFinite(estimate.usage)
        ? `AfriTech is using ${formatBytes(estimate.usage)} of about ${formatBytes(estimate.quota)} available browser storage.`
        : "Browser storage usage is currently unavailable.";

      if (typeof storage.persisted !== "function") {
        el.storageStatus.textContent = "Local storage is managed by your browser; persistence status is unavailable.";
        el.requestStorage.disabled = true;
        return;
      }

      const isPersistent = await storage.persisted();
      el.storageStatus.textContent = isPersistent
        ? "The browser currently protects this site’s local data from automatic eviction. You can still clear it in browser settings."
        : "Data is stored locally, but the browser may clear it. You can request stronger retention.";
      el.requestStorage.disabled = isPersistent || typeof storage.persist !== "function";
      if (isPersistent) el.requestStorage.textContent = "Device storage protected";
    } catch (error) {
      el.storageStatus.textContent = `Could not check browser storage: ${error.message || "storage status unavailable"}.`;
      el.storageUsage.textContent = "Your browser controls available space and data retention.";
      el.requestStorage.disabled = true;
    }
  }

  async function requestPersistentStorage() {
    const storage = navigator.storage;
    if (typeof storage?.persist !== "function") {
      el.storageStatus.textContent = "This browser cannot request persistent storage. Saved data may be cleared by browser settings.";
      el.requestStorage.disabled = true;
      return;
    }

    el.requestStorage.disabled = true;
    el.storageStatus.textContent = "Asking the browser to retain AfriTech data…";
    try {
      const granted = await storage.persist();
      await refreshStorageInfo();
      if (granted) {
        el.storageStatus.textContent = "The browser approved stronger retention. You can still clear this data in browser settings.";
      } else {
        el.storageStatus.textContent = "The browser did not grant stronger retention. Data remains local, but may be cleared automatically.";
        el.requestStorage.disabled = false;
      }
    } catch (error) {
      el.storageStatus.textContent = `Storage request failed: ${error.message || "the browser could not retain this data"}.`;
      el.requestStorage.disabled = false;
    }
  }

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, databaseVersion);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("outbox")) {
          database.createObjectStore("outbox", { keyPath: "id" });
        }
        if (!database.objectStoreNames.contains("cache")) {
          database.createObjectStore("cache", { keyPath: "key" });
        }
        if (!database.objectStoreNames.contains("contacts")) {
          database.createObjectStore("contacts", { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    });
  }

  async function readContacts() {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction("contacts", "readonly");
      const request = transaction.objectStore("contacts").getAll();
      request.onsuccess = () => {
        database.close();
        resolve(request.result);
      };
      request.onerror = () => {
        const error = request.error;
        database.close();
        reject(error);
      };
      transaction.onabort = () => {
        database.close();
        reject(transaction.error || new Error("Could not read local contacts."));
      };
    });
  }

  async function saveContact(contact) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction("contacts", "readwrite");
      transaction.objectStore("contacts").add({
        ...contact,
        addedAt: new Date().toISOString()
      });
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => {
        const error = transaction.error;
        database.close();
        reject(error);
      };
      transaction.onabort = () => {
        const error = transaction.error;
        database.close();
        reject(error || new Error("Could not save this contact locally."));
      };
    });
  }

  async function renderContacts() {
    const contacts = await readContacts();
    el.contacts.replaceChildren();
    if (!contacts.length) {
      const empty = document.createElement("p");
      empty.className = "chat-empty";
      empty.textContent = "No contacts saved on this device yet.";
      el.contacts.appendChild(empty);
      return;
    }

    contacts.sort((a, b) => a.displayName.localeCompare(b.displayName));
    for (const contact of contacts) {
      // Clickable saved contact -> start a conversation. NOTE: saved contact != live P2P connection.
      const item = document.createElement("button");
      item.type = "button";
      item.className = "afc-saved-contact";
      const name = document.createElement("strong");
      name.textContent = contact.displayName;
      const handle = document.createElement("span");
      handle.textContent = `@${contact.username}`;
      const id = document.createElement("small");
      id.textContent = `AfriTech ID: ${contact.id}`;
      const action = document.createElement("span");
      action.className = "chat-user-action";
      action.textContent = "Chat →";
      item.append(name, handle, id, action);
      item.addEventListener("click", () => {
        document.dispatchEvent(new CustomEvent("africhat:startconversation", { detail: contact }));
        try { el.dialog?.close(); } catch (e) { /* */ }
      });
      el.contacts.appendChild(item);
    }
  }

  function makeOwnPayload() {
    if (!identity || !idPattern.test(identity.id || "")) {
      throw new Error("Sign in to AfriID to make your personal contact QR.");
    }
    if (!usernamePattern.test(identity.username || "")) {
      throw new Error("Your AfriID needs a valid username before sharing a contact QR.");
    }

    const payload = {
      app: "afritech-contact",
      version: 2,                                   // v2 adds optional P2P public key
      id: identity.id,
      username: identity.username,
      displayName: identity.displayName || "AfriTech user",
      publicKeyJwk: identity.publicKeyJwk || null   // ECDH P-256 public; safe to share; NOT verified identity
    };
    return JSON.stringify(payload);
  }

  function parseContactPayload(raw) {
    if (typeof raw !== "string" || raw.length > 512) {
      throw new Error("This QR is not a valid AfriTech contact card.");
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error("This QR does not contain a valid AfriTech contact card.");
    }

    const baseKeys = ["app", "displayName", "id", "username", "version"];
    const keys = Object.keys(payload || {}).sort();
    const isV1 = payload && payload.version === 1 && keys.join(",") === baseKeys.join(",");
    const isV2 = payload && payload.version === 2 && keys.join(",") === baseKeys.concat("publicKeyJwk").sort().join(",");
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      !(isV1 || isV2) ||
      payload.app !== "afritech-contact" ||
      !idPattern.test(payload.id || "") ||
      !usernamePattern.test(payload.username || "") ||
      typeof payload.displayName !== "string" ||
      !payload.displayName.trim() ||
      payload.displayName.trim().length > 60 ||
      /[\u0000-\u001f\u007f]/.test(payload.displayName)
    ) {
      throw new Error("This QR has invalid or unsupported AfriTech contact details.");
    }

    return {
      id: payload.id.toLowerCase(),
      username: payload.username,
      displayName: payload.displayName.trim(),
      publicKeyJwk: isV2 ? (payload.publicKeyJwk || null) : null
    };
  }

  async function showPreview(raw) {
    let contact;
    try {
      contact = parseContactPayload(raw);
    } catch (error) {
      setStatus(error.message);
      el.preview.hidden = true;
      return;
    }

    if (identity && contact.id === identity.id.toLowerCase()) {
      setStatus("That QR belongs to this AfriTech account.");
      el.preview.hidden = true;
      return;
    }

    pendingContact = contact;
    el.previewName.textContent = contact.displayName;
    el.previewUsername.textContent = `@${contact.username}`;
    el.previewId.textContent = `AfriTech ID: ${contact.id}`;
    el.preview.hidden = false;

    try {
      const existing = (await readContacts()).some(item => item.id === contact.id);
      el.approve.disabled = existing;
      setStatus(
        existing
          ? "This contact is already saved on this device."
          : "Review the contact and approve before it is saved locally."
      );
    } catch (error) {
      el.approve.disabled = true;
      setStatus(`Could not check local contacts: ${error.message || "storage unavailable"}`);
    }
  }

  function showOwnQr() {
    try {
      if (typeof window.qrcode !== "function") {
        throw new Error("The offline QR generator did not load. Reload the app and try again.");
      }

      const qr = window.qrcode(0, "M");
      qr.addData(makeOwnPayload(), "Byte");
      qr.make();

      const image = document.createElement("img");
      image.alt = "Your AfriTech contact QR code";
      image.src = qr.createDataURL(7, 4);
      el.qr.replaceChildren(image);
      el.qrLabel.textContent = `@${identity.username} · ${identity.displayName || "AfriTech user"}`;
      el.ownQr.hidden = false;
      setStatus("QR generated on this device. Sharing it exchanges a contact card only; it does not connect devices.");
    } catch (error) {
      el.ownQr.hidden = true;
      setStatus(error.message || "Could not generate your contact QR.");
    }
  }

  function stopCamera() {
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }
    el.video.srcObject = null;
    el.camera.hidden = true;
  }

  function decodeFrame(now) {
    if (!stream) return;
    if (now - lastFrameTime >= 150 && el.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      lastFrameTime = now;
      const width = el.video.videoWidth;
      const height = el.video.videoHeight;
      if (width && height) {
        const scale = Math.min(1, 1400 / Math.max(width, height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(el.video, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const result = window.jsQR(pixels.data, pixels.width, pixels.height, {
          inversionAttempts: "attemptBoth"
        });
        if (result) {
          stopCamera();
          void showPreview(result.data);
          return;
        }
      }
    }
    animationFrame = requestAnimationFrame(decodeFrame);
  }

  async function startCamera() {
    stopCamera();
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setStatus("Camera scanning needs HTTPS or localhost and a browser that supports camera access. You can import a QR image instead.");
      return;
    }
    if (typeof window.jsQR !== "function") {
      setStatus("The offline QR scanner did not load. Reload the app and try again.");
      return;
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false
      });
      el.video.srcObject = stream;
      el.camera.hidden = false;
      await el.video.play();
      setStatus("Camera is scanning locally. No image or contact data is uploaded.");
      animationFrame = requestAnimationFrame(decodeFrame);
    } catch (error) {
      stopCamera();
      setStatus(`Could not start the camera: ${error.message || "permission was denied"}. You can import a QR image instead.`);
    }
  }

  async function decodeImage(file) {
    if (!file || !file.type.startsWith("image/")) {
      setStatus("Choose an image file containing a QR code.");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setStatus("Choose a QR image smaller than 20 MB.");
      return;
    }
    if (typeof window.jsQR !== "function") {
      setStatus("The offline QR scanner did not load. Reload the app and try again.");
      return;
    }

    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = window.jsQR(pixels.data, pixels.width, pixels.height, {
        inversionAttempts: "attemptBoth"
      });
      if (!result) {
        setStatus("No readable QR code found in that image.");
        el.preview.hidden = true;
        return;
      }
      await showPreview(result.data);
    } catch (error) {
      setStatus(`Could not read that image: ${error.message || "unsupported image"}.`);
    }
  }

  el.showQr.addEventListener("click", showOwnQr);
  el.openDialog.addEventListener("click", () => {
    if (!el.dialog.open) el.dialog.showModal();
    refreshStorageInfo();
  });
  el.closeDialog.addEventListener("click", () => el.dialog.close());
  el.dialog.addEventListener("close", stopCamera);
  el.dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      el.dialog.close();
    }
  });
  el.dialog.addEventListener("click", event => {
    if (event.target === el.dialog) el.dialog.close();
  });
  el.requestStorage.addEventListener("click", requestPersistentStorage);
  el.startScan.addEventListener("click", startCamera);
  el.stopScan.addEventListener("click", () => {
    stopCamera();
    setStatus("Camera stopped. Contact exchange remains local to this device.");
  });
  el.cancel.addEventListener("click", () => {
    pendingContact = null;
    el.preview.hidden = true;
    el.approve.disabled = false;
    setStatus("Contact preview dismissed. Nothing was saved.");
  });
  el.approve.addEventListener("click", async () => {
    if (!pendingContact || el.approve.disabled) return;
    el.approve.disabled = true;
    try {
      const current = (await readContacts()).some(item => item.id === pendingContact.id);
      if (current) {
        setStatus("This contact is already saved on this device.");
        el.preview.hidden = true;
        pendingContact = null;
        return;
      }
      await saveContact(pendingContact);
      await renderContacts();
      el.preview.hidden = true;
      pendingContact = null;
      setStatus("Contact saved on this device only. A live connection or verified identity has not been established.");
    } catch (error) {
      setStatus(`Could not save contact locally: ${error.message || "storage unavailable"}`);
      el.approve.disabled = false;
    }
  });
  el.image.addEventListener("change", async () => {
    stopCamera();
    const file = el.image.files?.[0];
    await decodeImage(file);
    el.image.value = "";
  });
  document.addEventListener("afritech:contactidentity", event => {
    identity = event.detail;
    el.showQr.disabled = !identity;
    el.ownQr.hidden = true;
    if (!identity) setStatus("Sign in to share your own contact QR. Scanning and local contact storage remain available.");
  });
  document.addEventListener("click", event => {
    const navigation = event.target.closest("[data-page]");
    if (navigation && navigation.dataset.page !== "africhat") stopCamera();
  }, true);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopCamera();
  });

  el.showQr.disabled = !identity;
  refreshStorageInfo();
  renderContacts().catch(error => {
    setStatus(`Could not load contacts saved on this device: ${error.message || "storage unavailable"}`);
  });
})();
