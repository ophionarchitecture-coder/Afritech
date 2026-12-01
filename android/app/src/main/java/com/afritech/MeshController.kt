package com.afritech

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

/**
 * MeshController — one process-wide [NativeMesh] shared by the WebView UI and
 * the diagnostics screen.
 *
 * Why: two NativeMesh instances would both try to bind TCP :8988 and register
 * Wi-Fi Direct / BLE callbacks. This object owns the single transport and
 * fans its callbacks out to whichever listeners are active (MainActivity's
 * WebView bridge, DiagnosticsActivity, …).
 *
 * The transport is still a dumb byte pipe; this class only routes events.
 */
object MeshController : NativeMesh.Listener {
    private const val TAG = "AfriMesh"

    private val listeners = CopyOnWriteArrayList<NativeMesh.Listener>()

    @Volatile private var mesh: NativeMesh? = null

    @Volatile private var started = false

    @Synchronized
    fun init(context: Context) {
        if (mesh != null) return
        mesh = NativeMesh(context.applicationContext, this)
    }

    fun addListener(listener: NativeMesh.Listener) {
        if (!listeners.contains(listener)) listeners.add(listener)
    }

    fun removeListener(listener: NativeMesh.Listener) {
        listeners.remove(listener)
    }

    /** Start discovery/transports once, after runtime permissions are granted. */
    @Synchronized
    fun ensureStarted() {
        val instance = mesh ?: return
        if (started) return
        started = true
        instance.startWifiP2p()
        instance.startBle()
    }

    fun mesh(): NativeMesh? = mesh

    /** Snapshot for the JS header pill: connected count, transport and peers. */
    fun statusJson(): String {
        val instance = mesh ?: return JSONObject()
            .put("connected", 0)
            .put("transport", "none")
            .put("peers", JSONArray())
            .toString()

        val peers = JSONArray()
        var transport = "none"
        for (peerId in instance.connectedPeerIds()) {
            val type = instance.transportOf(peerId) ?: "unknown"
            peers.put(JSONObject().put("peerId", peerId).put("transport", type))
            if (transport == "none") transport = type
        }
        return JSONObject()
            .put("connected", peers.length())
            .put("transport", transport)
            .put("peers", peers)
            .toString()
    }

    /* ---------------- NativeMesh.Listener fan-out ---------------- */

    private inline fun fanOut(block: (NativeMesh.Listener) -> Unit) {
        for (listener in listeners) {
            try {
                block(listener)
            } catch (e: Exception) {
                Log.w(TAG, "listener failed", e)
            }
        }
    }

    override fun onStatus(message: String) = fanOut { it.onStatus(message) }

    override fun onPeerFound(peerId: String, name: String, transport: String) =
        fanOut { it.onPeerFound(peerId, name, transport) }

    override fun onConnected(peerId: String, transport: String) =
        fanOut { it.onConnected(peerId, transport) }

    override fun onDisconnected(peerId: String) = fanOut { it.onDisconnected(peerId) }

    override fun onMessage(peerId: String, message: WireMessage) =
        fanOut { it.onMessage(peerId, message) }

    override fun onError(where: String, error: String) = fanOut { it.onError(where, error) }
}
