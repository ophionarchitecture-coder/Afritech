package com.afritech

// NOT BUILT / NOT TESTED. Pure android.app.Activity (no androidx dependency added).
// No Supabase. Requests runtime permissions for offline Wi-Fi Direct + BLE mesh.
// NOTE: runtime permission handling MUST be verified on a real device + Android version.

import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle

class MainActivity : Activity() {

    private val meshPermissions: Array<String> by lazy {
        buildList {
            // Wi-Fi Direct + local connection
            add(android.Manifest.permission.ACCESS_WIFI_STATE)
            add(android.Manifest.permission.CHANGE_WIFI_STATE)
            add(android.Manifest.permission.ACCESS_FINE_LOCATION)   // discovery on many versions
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(android.Manifest.permission.NEARBY_WIFI_DEVICES)
            // BLE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                add(android.Manifest.permission.BLUETOOTH_SCAN)
                add(android.Manifest.permission.BLUETOOTH_CONNECT)
                add(android.Manifest.permission.BLUETOOTH_ADVERTISE)
            } else {
                add(android.Manifest.permission.BLUETOOTH)
                add(android.Manifest.permission.BLUETOOTH_ADMIN)
            }
            // optional background notification
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(android.Manifest.permission.POST_NOTIFICATIONS)
        }.toTypedArray()
    }

    private var mesh: NativeMesh? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestMeshPermissions()
    }

    private fun requestMeshPermissions() {
        val missing = meshPermissions.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty()) startMesh() else requestPermissions(missing.toTypedArray(), REQ_MESH)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_MESH) return
        // Honest: only start if ALL granted; partial -> degrade. Verify on device.
        val allGranted = grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }
        if (allGranted) startMesh() else { /* surface honest "permissions denied; offline mesh unavailable" */ }
    }

    private fun startMesh() {
        // Wire NativeMesh.Listener -> MeshBridge -> JS `window.AfriChatP2P` (Capacitor plugin; see MeshBridge.kt).
        // val bridge = MeshBridge(mesh!!) { event, payload -> /* emitToJs */ }
        // mesh = NativeMesh(applicationContext, bridge); mesh?.startWifiP2p(); mesh?.startBle();
    }

    override fun onDestroy() { mesh?.stop(); super.onDestroy() }

    companion object { private const val REQ_MESH = 1001 }
}
