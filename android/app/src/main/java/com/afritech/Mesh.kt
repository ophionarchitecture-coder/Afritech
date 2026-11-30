package com.afritech

/* ============================================================================
   NativeMesh — REAL offline peer-to-peer transport skeleton (Kotlin)
   ----------------------------------------------------------------------------
   HONEST: NOT built / NOT tested / NOT verified on a device. This uses ANDROID
   FRAMEWORK APIs only (no extra dependency) BUT is not a complete working mesh.
   The transport is a DUMB pipe: it moves OPAQUE BYTES. End-to-end encryption +
   convergence stay in my tested layer (web `window.AfriChatP2P` via the
   Capacitor MeshBridge; see MeshBridge.kt + ../CAPACITOR.md). NOT Supabase.

   Two offline transports (user said "Nearby Connections API OR WifiP2pManager +
   BLE"; this implements WifiP2pManager + BLE; Google Nearby is noted as an
   alternative requiring `com.google.android.gms:play-services-nearby`, NOT
   added/resolved here):
     - Wi-Fi Direct: android.net.wifi.p2p.WifiP2pManager (discoverPeers/connect +
       a socket on the P2P group for a reliable byte stream).
     - BLE: android.bluetooth.le.BluetoothLeAdvertiser + BluetoothLeScanner +
       GATT server/client. BLE advertising FROM native works; web can't do this.
   Offline; no internet needed for direct links; same-area. NOT a guarantee.

   Mesh layer still TODO + verify: multi-hop routing; store-and-forward; DEDUP by
   message id; TTL; gossip; backpressure; retransmit; presence; re-sync on
   reconnect; same grow-only-set CRDT; relay carries ciphertext only; key mgmt +
   anti-spam. No anonymity. NOT audited. (See web africhat-p2p.js semantics.)
   ========================================================================== */

import android.annotation.SuppressLint
import android.bluetooth.*
import android.bluetooth.le.*
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.wifi.p2p.WifiP2pDevice
import android.net.wifi.p2p.WifiP2pManager
import android.os.ParcelUuid
import java.util.UUID

class NativeMesh(
    private val context: Context,
    private val listener: Listener
) {
    interface Listener {
        fun onPeerFound(peerId: String, name: String)
        fun onConnected(peerId: String)
        fun onDisconnected(peerId: String)
        fun onMessage(peerId: String, opaqueBytes: ByteArray)   // ciphertext in; NOT read here
        fun onError(where: String, error: String)
    }

    // Caller MUST verify runtime permissions before calling (see MainActivity + manifest).
    // BLUETOOTH_SCAN/CONNECT/ADVERTISE (31+), NEARBY_WIFI_DEVICES, ACCESS_FINE_LOCATION, Wi-Fi state...

    /* ---------------- Wi-Fi Direct (WifiP2pManager) ---------------- */
    private var wifiP2p: WifiP2pManager? = null
    private var wifiChannel: WifiP2pManager.Channel? = null
    private var wifiReceiver: BroadcastReceiver? = null

    @SuppressLint("MissingPermission")
    fun startWifiP2p() {
        wifiP2p = context.getSystemService(Context.WIFI_P2P_SERVICE) as? WifiP2pManager
        wifiChannel = wifiP2p?.initialize(context, context.mainLooper, null)
        val filter = IntentFilter().apply {
            addAction(WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION)
            addAction(WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION)
            addAction(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION)
            addAction(WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION)
        }
        wifiReceiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context, intent: Intent) {
                when (intent.action) {
                    WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION -> refreshWifiPeers()
                    WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION -> { /* TODO: read NetworkInfo + form group socket */ }
                }
            }
        }
        context.registerReceiver(wifiReceiver, filter)
        wifiP2p?.discoverPeers(wifiChannel, object : WifiP2pManager.ActionListener {
            override fun onSuccess() {}
            override fun onFailure(reason: Int) { listener.onError("wifiP2p.discoverPeers", "reason=$reason") }
        })
    }

    @SuppressLint("MissingPermission")
    fun refreshWifiPeers() {
        wifiP2p?.requestPeers(wifiChannel) { peerList ->
            for (d: WifiP2pDevice in peerList.deviceList) listener.onPeerFound(d.deviceAddress, d.deviceName ?: "")
        }
    }

    @SuppressLint("MissingPermission")
    fun connectWifiP2p(deviceAddress: String) {
        val config = android.net.wifi.p2p.WifiP2pConfig().apply { this.deviceAddress = deviceAddress }
        wifiP2p?.connect(wifiChannel, config, object : WifiP2pManager.ActionListener {
            override fun onSuccess() { /* TODO: WifiP2pInfo groupOwnerAddress + open socket; then stream bytes */ }
            override fun onFailure(reason: Int) { listener.onError("wifiP2p.connect", "reason=$reason") }
        })
    }

    /* ---------------- BLE (advertise + scan + GATT) ---------------- */
    private val serviceUuid = UUID.fromString("0000AF71-0000-1000-8000-00805F9B34FB")
    private val messageUuid = UUID.fromString("0000AF72-0000-1000-8000-00805F9B34FB")
    private var advertiser: BluetoothLeAdvertiser? = null
    private var scanner: BluetoothLeScanner? = null
    private var gattServer: BluetoothGattServer? = null

    @SuppressLint("MissingPermission")
    fun startBle() {
        val bt = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager ?: return
        val adapter = bt.adapter ?: return
        advertiser = adapter.bluetoothLeAdvertiser
        scanner = adapter.bluetoothLeScanner

        // advertise (native can; web can't)
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
            .setConnectable(true).build()
        val data = AdvertiseData.Builder().addServiceUuid(ParcelUuid(serviceUuid)).setIncludeDeviceName(false).build()
        advertiser?.startAdvertising(settings, data, object : AdvertiseCallback() {})

        // GATT server exposing a message characteristic (carry opaque ciphertext chunks)
        val service = BluetoothGattService(serviceUuid, BluetoothGattService.SERVICE_TYPE_PRIMARY)
        val msgChar = BluetoothGattCharacteristic(
            messageUuid,
            BluetoothGattCharacteristic.PROPERTY_WRITE or BluetoothGattCharacteristic.PROPERTY_NOTIFY,
            BluetoothGattCharacteristic.PERMISSION_WRITE or BluetoothGattCharacteristic.PERMISSION_READ
        )
        service.addCharacteristic(msgChar)
        gattServer = bt.openGattServer(context, object : BluetoothGattServerCallback() {
            override fun onCharacteristicWriteRequest(device: BluetoothDevice, requestId: Int, characteristic: BluetoothGattCharacteristic, preparedWrite: Boolean, responseNeeded: Boolean, offset: Int, value: ByteArray?) {
                // OPAQUE incoming bytes -> forward to MeshBridge -> JS AfriChatP2P. NOT read/decrypted here.
                if (value != null) listener.onMessage(device.address, value)
                if (responseNeeded) gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, null)
            }
        })
        gattServer?.addService(service)

        // scan
        val scanFilter = ScanFilter.Builder().setServiceUuid(ParcelUuid(serviceUuid)).build()
        val scanSettings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_BALANCED).build()
        scanner?.startScan(listOf(scanFilter), scanSettings, object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                listener.onPeerFound(result.device.address, result.device.name ?: "")
            }
        })
    }

    /* send opaque bytes to a peer (Wi-Fi Direct stream or BLE GATT write; chunk to MTU; retransmit) */
    @SuppressLint("MissingPermission")
    fun send(peerId: String, opaqueBytes: ByteArray) {
        // TODO: route to active Wi-Fi P2P socket OR BLE GATT client write (chunk + ack + retransmit).
        // Dumb transport; caller passes already-ENCRYPTED bytes. NOT implemented end-to-end here.
    }

    @SuppressLint("MissingPermission")
    fun stop() {
        try { wifiReceiver?.let { context.unregisterReceiver(it) } } catch (e: Exception) {}
        try { advertiser?.stopAdvertising(object : AdvertiseCallback() {}) } catch (e: Exception) {}
        try { scanner?.stopScan(object : ScanCallback() {}) } catch (e: Exception) {}
        try { gattServer?.close() } catch (e: Exception) {}
        try { wifiP2p?.removeGroup(wifiChannel, null) } catch (e: Exception) {}
    }
}

/* Google Nearby Connections ALTERNATIVE (not used; requires dependency, NOT resolved/tested):
   com.google.android.gms.nearby.Nearby; ConnectionsClient.startAdvertising/startDiscovery/
   requestConnection/acceptConnection/sendPayload; Strategy.P2P_CLUSTER / P2P_STAR; offline.
   Still a dumb transport; E2E + mesh convergence remain my layer. */
