package com.afritech

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.util.UUID

/**
 * Transport-level frame. The payload is OPAQUE to this layer: the UI test uses
 * UTF-8 text, but production callers must pass already-encrypted bytes
 * (AfriChatP2P seal output / Crypto.kt). The transport never holds keys.
 *
 * `id` is a transport id used only for duplicate suppression. The E2E
 * envelope inside `payload` keeps its own id and CRDT merge semantics.
 */
data class WireMessage(
    val id: String,
    val kind: String,
    val payload: ByteArray,
    val ts: Long = System.currentTimeMillis()
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("v", PROTOCOL_VERSION)
        put("id", id)
        put("kind", kind)
        put("payload", android.util.Base64.encodeToString(payload, android.util.Base64.NO_WRAP))
        put("ts", ts)
    }

    fun encode(): ByteArray = toJson().toString().toByteArray(Charsets.UTF_8)

    companion object {
        const val PROTOCOL_VERSION = 1
        const val KIND_MSG = "msg"
        const val KIND_HELLO = "hello"

        fun text(text: String, id: String = UUID.randomUUID().toString()): WireMessage =
            WireMessage(id, KIND_MSG, text.toByteArray(Charsets.UTF_8))

        fun fromJson(obj: JSONObject): WireMessage? {
            val id = obj.optString("id", "")
            if (id.isBlank()) return null
            val kind = obj.optString("kind", KIND_MSG)
            val payload = try {
                android.util.Base64.decode(obj.optString("payload", ""), android.util.Base64.NO_WRAP)
            } catch (e: IllegalArgumentException) {
                ByteArray(0)
            }
            return WireMessage(id, kind, payload, obj.optLong("ts", System.currentTimeMillis()))
        }

        fun decode(bytes: ByteArray): WireMessage? = try {
            fromJson(JSONObject(String(bytes, Charsets.UTF_8)))
        } catch (e: Exception) {
            null
        }
    }
}

/**
 * TCP / Wi-Fi Direct framing: 4-byte big-endian length, then a UTF-8 JSON
 * [WireMessage]. Length is bounded to 1 MiB. Partial reads are handled.
 */
object FrameCodec {
    const val MAX_FRAME = 1 shl 20
    private const val HEADER = 4

    fun write(out: OutputStream, message: WireMessage) {
        val body = message.encode()
        require(body.size <= MAX_FRAME) { "frame too large: ${body.size}" }
        val header = ByteBuffer.allocate(HEADER).putInt(body.size).array()
        synchronized(out) {
            out.write(header)
            out.write(body)
            out.flush()
        }
    }

    /** @return the next message, or null on a clean EOF. */
    fun read(input: InputStream): WireMessage? {
        val header = ByteArray(HEADER)
        var read = 0
        while (read < HEADER) {
            val n = input.read(header, read, HEADER - read)
            if (n < 0) return null
            read += n
        }
        val length = ByteBuffer.wrap(header).int
        if (length <= 0 || length > MAX_FRAME) {
            throw IllegalStateException("bad frame length: $length")
        }
        val body = ByteArray(length)
        var offset = 0
        while (offset < length) {
            val n = input.read(body, offset, length - offset)
            if (n < 0) throw EOFException("truncated frame: $offset/$length")
            offset += n
        }
        return WireMessage.decode(body)
    }

    fun encode(message: WireMessage): ByteArray {
        val body = message.encode()
        val out = ByteArrayOutputStream(HEADER + body.size)
        out.write(ByteBuffer.allocate(HEADER).putInt(body.size).array())
        out.write(body)
        return out.toByteArray()
    }
}

/**
 * BLE writes are limited by the negotiated MTU (23 bytes by default). Each BLE
 * characteristic value is one chunk:
 *
 *   2 bytes transfer id | 2 bytes sequence | 2 bytes total | payload
 *
 * A receiver reassembles chunks by transfer id and sequence. This is framing
 * only; the reassembled bytes are the same [WireMessage] JSON used by TCP.
 */
object BleChunkCodec {
    const val HEADER = 6
    const val CHUNK_PAYLOAD = 16 // 6 + 16 = 22 bytes, safe for the default 23-byte MTU

    fun chunk(transferId: Int, data: ByteArray): List<ByteArray> {
        val total = (data.size + CHUNK_PAYLOAD - 1) / CHUNK_PAYLOAD
        require(total in 1..0xFFFF) { "cannot chunk ${data.size} bytes into $total chunks" }
        val chunks = ArrayList<ByteArray>(total)
        for (sequence in 0 until total) {
            val start = sequence * CHUNK_PAYLOAD
            val end = minOf(data.size, start + CHUNK_PAYLOAD)
            val chunk = ByteArray(HEADER + (end - start))
            val buffer = ByteBuffer.wrap(chunk)
            buffer.putShort((transferId and 0xFFFF).toShort())
            buffer.putShort(sequence.toShort())
            buffer.putShort(total.toShort())
            System.arraycopy(data, start, chunk, HEADER, end - start)
            chunks.add(chunk)
        }
        return chunks
    }
}

/** Reassembles [BleChunkCodec] chunks. One instance per remote device. */
class BleAssembler {
    private data class Pending(val total: Int, val parts: Array<ByteArray?>)

    private val pending = HashMap<Int, Pending>()

    @Synchronized
    fun add(chunk: ByteArray): ByteArray? {
        if (chunk.size < BleChunkCodec.HEADER) return null
        val buffer = ByteBuffer.wrap(chunk)
        val transferId = buffer.short.toInt() and 0xFFFF
        val sequence = buffer.short.toInt() and 0xFFFF
        val total = buffer.short.toInt() and 0xFFFF
        if (total <= 0 || sequence >= total) return null

        val entry = pending.getOrPut(transferId) { Pending(total, arrayOfNulls(total)) }
        if (entry.total != total) {
            pending.remove(transferId)
            return null
        }
        val data = ByteArray(chunk.size - BleChunkCodec.HEADER)
        System.arraycopy(chunk, BleChunkCodec.HEADER, data, 0, data.size)
        entry.parts[sequence] = data
        if (entry.parts.any { it == null }) return null

        pending.remove(transferId)
        val out = ByteArrayOutputStream()
        for (part in entry.parts) out.write(part!!)
        return out.toByteArray()
    }
}
