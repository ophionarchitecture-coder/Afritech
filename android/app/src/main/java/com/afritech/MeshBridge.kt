package com.afritech

/**
 * MeshBridge — adapter from the native transport to the existing E2E layer.
 *
 * INVARIANTS:
 *  - Native transport is a dumb pipe. It never sees plaintext, keys or
 *    decrypted content. It moves opaque bytes (already-encrypted envelopes).
 *  - Seal/open (ECDH P-256 -> AES-GCM-256 + AAD) happens in the JS
 *    `window.AfriChatP2P` (WebCrypto) or in Crypto.kt with identical
 *    canonical/AAD/safety-number handling.
 *  - Dedup here is by transport frame id; the payload keeps its own E2E id and
 *    CRDT merge semantics.
 */
object OpaqueCodec {
    fun toBase64(bytes: ByteArray): String =
        android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)

    fun fromBase64(s: String): ByteArray =
        android.util.Base64.decode(s, android.util.Base64.NO_WRAP)
}

/** Framework-side adapter. `emitToJs` is provided by the Capacitor plugin / WebView bridge. */
class MeshBridge(
    private val mesh: NativeMesh,
    private val emitToJs: (event: String, payload: Map<String, String>) -> Unit
) : NativeMesh.Listener {

    override fun onStatus(message: String) =
        emitToJs("status", mapOf("message" to message))

    override fun onPeerFound(peerId: String, name: String, transport: String) =
        emitToJs(
            "peerFound",
            mapOf("peerId" to peerId, "name" to name, "transport" to transport)
        )

    override fun onConnected(peerId: String, transport: String) =
        emitToJs("connected", mapOf("peerId" to peerId, "transport" to transport))

    override fun onDisconnected(peerId: String) =
        emitToJs("disconnected", mapOf("peerId" to peerId))

    /** Opaque incoming bytes -> JS. JS `AfriChatP2P.open(...)` decrypts + merges. */
    override fun onMessage(peerId: String, message: WireMessage) =
        emitToJs(
            "message",
            mapOf(
                "peerId" to peerId,
                "id" to message.id,
                "kind" to message.kind,
                "data" to OpaqueCodec.toBase64(message.payload)
            )
        )

    override fun onError(where: String, error: String) =
        emitToJs("error", mapOf("where" to where, "error" to error))

    /** JS -> native. `opaqueBase64` is already-encrypted output of `AfriChatP2P.seal(...)`. */
    fun send(peerId: String, opaqueBase64: String) {
        mesh.send(peerId, OpaqueCodec.fromBase64(opaqueBase64))
    }
}
