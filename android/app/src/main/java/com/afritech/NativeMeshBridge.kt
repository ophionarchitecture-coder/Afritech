package com.afritech

import android.content.Context
import android.content.Intent
import android.util.Log
import android.webkit.JavascriptInterface

/**
 * NativeMeshBridge — the `window.NativeMesh` object exposed to the local
 * WebView. It is deliberately small and dumb:
 *
 *   - it moves OPAQUE base64 bytes in both directions;
 *   - it exposes transport/peer status for the header pill;
 *   - it can start the diagnostics screen.
 *
 * It never derives keys, never decrypts and never parses message content.
 * All sealing/opening happens in the JS layer (`AfriChatP2P.seal/open`).
 *
 * SECURITY: `addJavascriptInterface` exposes these methods to whatever page the
 * WebView loads. MainActivity only loads local assets from
 * appassets.androidplatform.net and blocks external navigation, so no remote
 * page can reach this bridge.
 */
class NativeMeshBridge(private val context: Context) {

    @JavascriptInterface
    fun status(): String = MeshController.statusJson()

    /** Send one opaque frame to one peer. Returns false only on bad input. */
    @JavascriptInterface
    fun send(peerId: String, kind: String, dataB64: String): Boolean {
        val mesh = MeshController.mesh() ?: return false
        if (peerId.isBlank()) return false
        return try {
            val payload = OpaqueCodec.fromBase64(dataB64)
            mesh.send(peerId, payload, kind.ifBlank { WireMessage.KIND_MSG })
            true
        } catch (e: Exception) {
            Log.w("AfriMesh", "bridge.send failed", e)
            false
        }
    }

    /** Send one opaque frame to every connected peer (queued under "*" if none). */
    @JavascriptInterface
    fun sendAll(kind: String, dataB64: String): Boolean {
        val mesh = MeshController.mesh() ?: return false
        return try {
            val payload = OpaqueCodec.fromBase64(dataB64)
            mesh.sendToAll(payload, kind.ifBlank { WireMessage.KIND_MSG })
            true
        } catch (e: Exception) {
            Log.w("AfriMesh", "bridge.sendAll failed", e)
            false
        }
    }

    @JavascriptInterface
    fun connectTcp(host: String, port: Int): Boolean {
        val mesh = MeshController.mesh() ?: return false
        if (host.isBlank()) return false
        mesh.connectTcp(host.trim(), port.coerceIn(1, 65535))
        return true
    }

    @JavascriptInterface
    fun startListener(): Boolean {
        MeshController.mesh()?.startTcpListener() ?: return false
        return true
    }

    @JavascriptInterface
    fun discover(): Boolean {
        MeshController.mesh()?.discoverWifiPeers() ?: return false
        return true
    }

    @JavascriptInterface
    fun connectBle(address: String): Boolean {
        val mesh = MeshController.mesh() ?: return false
        if (address.isBlank()) return false
        mesh.connectBle(address.trim())
        return true
    }

    @JavascriptInterface
    fun connectWifi(address: String): Boolean {
        val mesh = MeshController.mesh() ?: return false
        if (address.isBlank()) return false
        mesh.connectWifiP2p(address.trim())
        return true
    }

    @JavascriptInterface
    fun openDiagnostics() {
        try {
            val intent = Intent(context, DiagnosticsActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
        } catch (e: Exception) {
            Log.w("AfriMesh", "openDiagnostics failed", e)
        }
    }

    @JavascriptInterface
    fun log(message: String) {
        Log.i("AfriWeb", message.take(2000))
    }

    /* ----------------------- version (for update check) -------------------- */
    /** Installed version as JSON { versionCode, versionName }. No secrets. */
    @JavascriptInterface
    fun appVersion(): String {
        return try {
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            val versionCode = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION") info.versionCode.toLong()
            }
            org.json.JSONObject()
                .put("versionCode", versionCode)
                .put("versionName", info.versionName ?: "")
                .toString()
        } catch (e: Exception) {
            org.json.JSONObject().put("versionCode", -1).put("versionName", "").toString()
        }
    }

    @JavascriptInterface
    fun appVersionCode(): String = try {
        appVersion().let { org.json.JSONObject(it).optLong("versionCode", -1).toString() }
    } catch (e: Exception) { "-1" }

    @JavascriptInterface
    fun appVersionName(): String = try {
        org.json.JSONObject(appVersion()).optString("versionName", "")
    } catch (e: Exception) { "" }
}
