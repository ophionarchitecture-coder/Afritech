/* AfriChat — bridge between NATIVE mesh transport and my tested E2E web core.
   Native (Kotlin NativeMesh/MeshBridge, e.g. Capacitor plugin "MeshBridge") is a
   DUMB pipe of OPAQUE ciphertext. ALL crypto + convergence stay HERE in
   window.AfriChatP2P (WebCrypto). NOT Supabase. NOT tested. NOT audited.

   Native emits base64 opaque bytes; we seal/open with AfriChatP2P + merge CRDT.
   Requires secure context for WebCrypto (Capacitor https scheme; verify). */
(function (global) {
  "use strict";
  const P = () => global.AfriChatP2P;

  function b64encode(bytes) { const a = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); if (typeof Buffer !== "undefined") return Buffer.from(a).toString("base64"); let s = ""; for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); }
  function b64decode(s) { if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "base64")); const b = atob(s); const o = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; }

  /* native -> JS: opaque base64 -> decrypt + converge. `sharedKeyFor(peerId)` -> CryptoKey. */
  async function onNativeMessage(peerId, opaqueBase64, ctx) {
    const p = P(); if (!p) throw new Error("AfriChatP2P not loaded");
    const raw = new TextDecoder().decode(b64decode(opaqueBase64));
    let msg; try { msg = JSON.parse(raw); } catch (e) { return null; }
    // CRDT sync control messages aren't secret; message content is E2E `enc`.
    let plain = msg;
    if (msg.enc) {
      const sharedKey = await ctx.sharedKeyFor(peerId);            // ECDH P-256 shared (peer public verified via safety number)
      plain = await p.open(sharedKey, msg);                       // AES-GCM + AAD verify; throws on tamper
    }
    if (msg.__p2p === p.ENVELOPE.MSG && plain && plain.id) {
      // merge grow-only-set; relay can't read; dedup by id
      const merged = p.mergeMessages([await ctx.list(ctx.conversationOf(plain)), [plain]]);
      await ctx.storeMerged(merged);
      return plain;
    }
    return plain; // e.g. __p2p have/want/bundle handled by mesh layer
  }

  /* JS -> native: seal E2E then send opaque base64. `native` = { send(peerId, dataB64) } */
  async function sendNative(native, peerId, message, sharedKey) {
    const p = P(); if (!p) throw new Error("AfriChatP2P not loaded");
    const sealed = await p.seal(sharedKey, message);              // plaintext never crosses native bridge
    await native.send(peerId, b64encode(new TextEncoder().encode(JSON.stringify({ __p2p: p.ENVELOPE.MSG, message: sealed, hops: 8 }))));
  }

  /* Capacitor wiring sketch (not tested):
     import { MeshBridge } from './mesh-bridge';
     await MeshBridge.addListener('message', ({peerId, data}) => onNativeMessage(peerId, data, ctx));
     await sendNative({ send: (id, b) => MeshBridge.send({ peerId: id, data: b }) }, peerId, msg, sharedKey); */

  global.AfriChatNativeMesh = { onNativeMessage, sendNative, b64encode, b64decode };
  if (typeof module !== "undefined" && module.exports) module.exports = global.AfriChatNativeMesh;
})(typeof globalThis !== "undefined" ? globalThis : this);
