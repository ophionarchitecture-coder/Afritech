package com.afritech

/* ============================================================================
   MeshBridge — clean bridge: NATIVE transport  <->  EXISTING E2E layer
   ----------------------------------------------------------------------------
   HONEST: NOT built / NOT tested. 

   My end-to-end layer `window.AfriChatP2P` is JAVASCRIPT (Web Crypto). A pure
   native app cannot literally call it. So the cleanest real bridge is a
   CAPACITOR WebView + native mesh plugin (see CAPACITOR.md). 

   INVARIANTS (must hold across the bridge):
     - Native transport is a DUMB pipe. It NEVER sees plaintext, NEVER holds
       keys, NEVER decrypts, NEVER relays-reads. It moves OPAQUE bytes
       (already-encrypted `{enc}` envelopes or CRDT sync `{__p2p:...}` which
       are not secret-sensitive but still shouldn't be trusted).
     - SEAL/OPEN (ECDH P-256 -> AES-GCM-256 + AAD `aadFor`) happens in the JS
       `window.AfriChatP2P` (WebCrypto) OR native Crypto.kt with IDENTICAL
       canonical + AAD + safety-number for interop. Prefer JS to REUSE my
       tested web core.
     - CONVERGENCE: grow-only-set CRDT by message id (`mergeMessages`); dedup;
       TTL; re-sync (`__p2p:have/want/bundle`); ordering by (created_at,id).
     - SAFETY NUMBER verified out-of-band. No key backup in skeleton.

   Native exposes to JS (Capacitor plugin name e.g. "MeshBridge"):
     send(peerId, base64Opaque) / broadcast(base64Opaque)
     events: peerFound, connected, disconnected, message(base64Opaque)
   ========================================================================== */

/** Convert opaque bytes <-> base64 for the JS bridge (no inspection). */
object OpaqueCodec {
    fun toBase64(bytes: ByteArray): String = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    fun fromBase64(s: String): ByteArray = android.util.Base64.decode(s, android.util.Base64.NO_WRAP)
}

/** Framework-side adapter. `emitToJs` is provided by the Capacitor plugin / WebView bridge. */
class MeshBridge(
    private val mesh: NativeMesh,
    private val emitToJs: (event: String, payload: Map<String, String>) -> Unit
) : NativeMesh.Listener {

    override fun onPeerFound(peerId: String, name: String) = emitToJs("peerFound", mapOf("peerId" to peerId, "name" to name))
    override fun onConnected(peerId: String) = emitToJs("connected", mapOf("peerId" to peerId))
    override fun onDisconnected(peerId: String) = emitToJs("disconnected", mapOf("peerId" to peerId))

    /** OPAQUE incoming bytes -> JS. JS `AfriChatP2P.open(...)` decrypts + `mergeMessages`. */
    override fun onMessage(peerId: String, opaqueBytes: ByteArray) =
        emitToJs("message", mapOf("peerId" to peerId, "data" to OpaqueCodec.toBase64(opaqueBytes)))

    override fun onError(where: String, error: String) = emitToJs("error", mapOf("where" to where, "error" to error))

    /** JS -> native. `opaqueBase64` is ALREADY-encrypted output of `AfriChatP2P.seal(...)`. */
    fun send(peerId: String, opaqueBase64: String) = mesh.send(peerId, OpaqueCodec.fromBase64(opaqueBase64))

    /* Capacitor registration sketch (not compiled):
       @PluginMethod fun send(call: PluginCall){ ... }
       // JS: import { MeshBridge } from './mesh-bridge'; await MeshBridge.send({peerId, data});
       // JS incoming: await MeshBridge.addListener('message', ({data})=> window.AfriChatP2P ... )
       // JS seal: const sealed = await window.AfriChatP2P.seal(sharedKey, msg); MeshBridge.send({peerId, data: base64(sealed)});
       // JS open: const plain = await window.AfriChatP2P.open(sharedKey, fromBase64(data)); mergeMessages(...); */
}
