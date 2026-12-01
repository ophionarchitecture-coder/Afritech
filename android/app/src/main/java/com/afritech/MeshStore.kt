package com.afritech

import android.content.Context
import org.json.JSONArray

/**
 * Small persistent store for the transport layer:
 *  - seen ids: bounded duplicate suppression (transport ids only);
 *  - outbox: store-and-forward frames for a peer that is not connected yet.
 *
 * No keys, no plaintext assumptions: payloads are stored exactly as supplied.
 */
class MeshStore(context: Context) {
    private val prefs = context.applicationContext
        .getSharedPreferences("afritech_mesh", Context.MODE_PRIVATE)

    /** @return true the first time an id is seen, false for a duplicate. */
    @Synchronized
    fun markSeen(id: String): Boolean {
        val array = readArray(KEY_SEEN)
        for (i in 0 until array.length()) {
            if (array.optString(i) == id) return false
        }
        array.put(id)
        while (array.length() > MAX_SEEN) array.remove(0)
        prefs.edit().putString(KEY_SEEN, array.toString()).apply()
        return true
    }

    @Synchronized
    fun enqueue(peerId: String, message: WireMessage) {
        val key = outboxKey(peerId)
        val array = readArray(key)
        array.put(message.toJson())
        prefs.edit().putString(key, array.toString()).apply()
    }

    /** Removes and returns all queued frames for a peer. */
    @Synchronized
    fun drain(peerId: String): List<WireMessage> {
        val key = outboxKey(peerId)
        val array = readArray(key)
        val out = ArrayList<WireMessage>(array.length())
        for (i in 0 until array.length()) {
            val obj = array.optJSONObject(i) ?: continue
            WireMessage.fromJson(obj)?.let { out.add(it) }
        }
        if (array.length() > 0) prefs.edit().remove(key).apply()
        return out
    }

    @Synchronized
    fun pending(peerId: String): Int = readArray(outboxKey(peerId)).length()

    private fun readArray(key: String): JSONArray = try {
        JSONArray(prefs.getString(key, "[]") ?: "[]")
    } catch (e: Exception) {
        JSONArray()
    }

    private fun outboxKey(peerId: String): String = "outbox:$peerId"

    companion object {
        private const val KEY_SEEN = "seen_ids"
        private const val MAX_SEEN = 500
    }
}
