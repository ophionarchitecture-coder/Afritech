package com.afritech

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.BluetoothLeAdvertiser
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.wifi.p2p.WifiP2pDevice
import android.net.wifi.p2p.WifiP2pInfo
import android.net.wifi.p2p.WifiP2pManager
import android.os.Build
import android.os.ParcelUuid
import android.util.Log
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * NativeMesh — real offline transports (Wi-Fi Direct TCP + BLE GATT) with
 * length-prefixed framing, transport-id deduplication and a persistent
 * store-and-forward outbox.
 *
 * SECURITY BOUNDARY: this class is a dumb byte pipe. It never derives keys,
 * never decrypts and never inspects payload semantics. Callers must pass
 * already-encrypted bytes in production. The UI uses plain text only to test
 * framing; that is explicitly a transport test, not a private conversation.
 *
 * What is verified by the in-app self-test / PC peer test:
 *  - TCP framing round-trip (length prefix, JSON envelope);
 *  - BLE chunking round-trip (6-byte header, sequence, reassembly);
 *  - dedup by transport id;
 *  - outbox enqueue/drain.
 * What still needs two physical Android devices: Wi-Fi Direct group formation
 * and BLE GATT between two phones.
 */
@SuppressLint("MissingPermission")
@Suppress("DEPRECATION")
class NativeMesh(
    private val context: Context,
    private val listener: Listener
) {
    interface Listener {
        fun onStatus(message: String)
        fun onPeerFound(peerId: String, name: String, transport: String)
        fun onConnected(peerId: String, transport: String)
        fun onDisconnected(peerId: String)
        fun onMessage(peerId: String, message: WireMessage)
        fun onError(where: String, error: String)
    }

    companion object {
        private const val TAG = "AfriMesh"
        const val TCP_PORT = 8988
        private const val WIFI_GROUP_PEER = "wifi-group"
    }

    private val store = MeshStore(context)
    private val executor = Executors.newCachedThreadPool()
    private val connections = ConcurrentHashMap<String, TcpConnection>()
    private val connectedPeers = ConcurrentHashMap<String, String>()
    private val bleClients = ConcurrentHashMap<String, BleClient>()
    private val bleServerDevices = ConcurrentHashMap<String, BluetoothDevice>()
    private val bleNotifyEnabled = ConcurrentHashMap.newKeySet<String>()
    private val bleServerAssemblers = ConcurrentHashMap<String, BleAssembler>()
    private val bleTransferId = AtomicInteger(1)

    @Volatile private var stopped = false

    /* ---------------- Wi-Fi Direct ---------------- */

    private var wifiP2p: WifiP2pManager? = null
    private var wifiChannel: WifiP2pManager.Channel? = null
    private var wifiReceiver: BroadcastReceiver? = null

    @Volatile private var tcpServer: ServerSocket? = null

    fun startWifiP2p() {
        if (wifiReceiver != null) return
        val manager = context.getSystemService(Context.WIFI_P2P_SERVICE) as? WifiP2pManager
        if (manager == null) {
            listener.onError("wifiP2p", "WifiP2pManager unavailable")
            return
        }
        wifiP2p = manager
        wifiChannel = manager.initialize(context, context.mainLooper, null)
        val filter = IntentFilter().apply {
            addAction(WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION)
            addAction(WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION)
            addAction(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION)
            addAction(WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION)
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context, intent: Intent) {
                when (intent.action) {
                    WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION -> {
                        val state = intent.getIntExtra(WifiP2pManager.EXTRA_WIFI_STATE, -1)
                        val enabled = state == WifiP2pManager.WIFI_P2P_STATE_ENABLED
                        listener.onStatus("Wi-Fi Direct ${if (enabled) "enabled" else "disabled"}")
                    }
                    WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION -> refreshWifiPeers()
                    WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION -> onWifiConnectionChanged()
                    WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION -> {
                        val device = intent.getParcelableExtra<WifiP2pDevice>(
                            WifiP2pManager.EXTRA_WIFI_P2P_DEVICE
                        )
                        if (device != null) {
                            listener.onStatus("this device: ${device.deviceName} ${device.deviceAddress}")
                        }
                    }
                }
            }
        }
        wifiReceiver = receiver
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(receiver, filter)
        }
        discoverWifiPeers()
    }

    fun discoverWifiPeers() {
        wifiP2p?.discoverPeers(wifiChannel, object : WifiP2pManager.ActionListener {
            override fun onSuccess() {
                listener.onStatus("Wi-Fi Direct discovery started")
            }

            override fun onFailure(reason: Int) {
                listener.onError("wifiP2p.discoverPeers", "reason=$reason")
            }
        })
    }

    private fun refreshWifiPeers() {
        wifiP2p?.requestPeers(wifiChannel) { peerList ->
            for (device in peerList.deviceList) {
                listener.onPeerFound(device.deviceAddress, device.deviceName ?: "", "wifi")
            }
        }
    }

    fun connectWifiP2p(deviceAddress: String) {
        val config = android.net.wifi.p2p.WifiP2pConfig().apply { this.deviceAddress = deviceAddress }
        wifiP2p?.connect(wifiChannel, config, object : WifiP2pManager.ActionListener {
            override fun onSuccess() {
                listener.onStatus("Wi-Fi Direct connecting to $deviceAddress")
            }

            override fun onFailure(reason: Int) {
                listener.onError("wifiP2p.connect", "reason=$reason")
            }
        })
    }

    private fun onWifiConnectionChanged() {
        wifiP2p?.requestConnectionInfo(wifiChannel) { info: WifiP2pInfo ->
            if (!info.groupFormed) {
                listener.onStatus("Wi-Fi Direct group left")
                closeTransport("wifi")
                return@requestConnectionInfo
            }
            val owner = info.groupOwnerAddress?.hostAddress
            listener.onStatus(
                "Wi-Fi Direct group formed; owner=$owner role=${if (info.isGroupOwner) "owner" else "client"}"
            )
            if (info.isGroupOwner) {
                startGroupServer()
            } else if (owner != null) {
                connectToGroupOwner(owner)
            }
        }
    }

    private fun startGroupServer() {
        if (tcpServer != null) return
        try {
            executor.execute {
                try {
                    val server = ServerSocket(TCP_PORT)
                    tcpServer = server
                    listener.onStatus("TCP listener on :$TCP_PORT")
                    while (!stopped && !server.isClosed) {
                        val socket = server.accept()
                        registerConnection(TcpConnection(WIFI_GROUP_PEER, "wifi", socket))
                    }
                } catch (e: Exception) {
                    if (!stopped) listener.onError("tcpServer", e.message ?: e.javaClass.simpleName)
                }
            }
        } catch (e: Exception) {
            listener.onError("tcpServer", "executor rejected: ${e.message}")
        }
    }

    /** Start the TCP listener manually (for a desktop peer or a second phone). */
    fun startTcpListener() = startGroupServer()

    private fun connectToGroupOwner(owner: String) {
        try {
            executor.execute {
                try {
                    val socket = Socket()
                    socket.connect(InetSocketAddress(owner, TCP_PORT), 8000)
                    registerConnection(TcpConnection(WIFI_GROUP_PEER, "wifi", socket))
                } catch (e: Exception) {
                    listener.onError("wifi.connectOwner", e.message ?: e.javaClass.simpleName)
                }
            }
        } catch (e: Exception) {
            listener.onError("wifi.connectOwner", "executor rejected: ${e.message}")
        }
    }

    /* ---------------- Manual TCP (desktop peer / test) ---------------- */

    fun connectTcp(host: String, port: Int) {
        try {
            executor.execute {
                try {
                    val socket = Socket()
                    socket.connect(InetSocketAddress(host, port), 8000)
                    registerConnection(TcpConnection("$host:$port", "tcp", socket))
                } catch (e: Exception) {
                    listener.onError("connectTcp", "${e.javaClass.simpleName}: ${e.message}")
                }
            }
        } catch (e: Exception) {
            listener.onError("connectTcp", "executor rejected: ${e.message}")
        }
    }

    /* ---------------- TCP connection + read loop ---------------- */

    private inner class TcpConnection(
        val peerId: String,
        val transport: String,
        private val socket: Socket
    ) {
        private val out: OutputStream = socket.getOutputStream()
        private val input: InputStream = socket.getInputStream()
        private val closed = AtomicBoolean(false)
        private val writeQueue = LinkedBlockingQueue<WireMessage>()

        fun start() {
            connectedPeers[peerId] = transport
            listener.onConnected(peerId, transport)
            executor.execute { writerLoop() }
            flushOutbox(peerId, this)
            executor.execute { readLoop() }
        }

        /** Non-blocking: the frame is written by the connection's writer thread. */
        fun send(message: WireMessage): Boolean {
            if (closed.get()) return false
            return writeQueue.offer(message)
        }

        private fun writerLoop() {
            try {
                while (!closed.get()) {
                    val message = writeQueue.poll(1, java.util.concurrent.TimeUnit.SECONDS) ?: continue
                    try {
                        FrameCodec.write(out, message)
                        Log.i(
                            TAG,
                            "TX $transport peer=$peerId id=${message.id} bytes=${message.payload.size}"
                        )
                    } catch (e: Exception) {
                        Log.w(TAG, "write($peerId) failed", e)
                        store.enqueue(peerId, message)
                        close()
                        break
                    }
                }
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }

        private fun readLoop() {
            try {
                while (!closed.get()) {
                    val message = FrameCodec.read(input)
                    if (message == null) {
                        Log.i(TAG, "EOF $peerId")
                        break
                    }
                    handleIncoming(peerId, transport, message)
                }
            } catch (e: Exception) {
                if (!closed.get()) Log.w(TAG, "read($peerId) failed", e)
            } finally {
                close()
            }
        }

        fun close() {
            if (!closed.compareAndSet(false, true)) return
            Log.i(TAG, "closed $peerId transport=$transport")
            try {
                socket.close()
            } catch (e: Exception) {
                Log.d(TAG, "socket close: ${e.message}")
            }
            connections.remove(peerId, this)
            connectedPeers.remove(peerId)
            listener.onDisconnected(peerId)
        }
    }

    private fun registerConnection(connection: TcpConnection) {
        val previous = connections.put(connection.peerId, connection)
        previous?.close()
        connection.start()
    }

    private fun flushOutbox(peerId: String, connection: TcpConnection) {
        var sent = 0
        for (message in store.drain(peerId)) {
            if (connection.send(message)) sent++ else store.enqueue(peerId, message)
        }
        for (message in store.drain("*")) {
            if (connection.send(message)) sent++ else store.enqueue("*", message)
        }
        if (sent > 0) listener.onStatus("flushed $sent queued frame(s) to $peerId")
    }

    private fun closeTransport(transport: String) {
        for (connection in connections.values.toList()) {
            if (connection.transport == transport) connection.close()
        }
    }

    /* ---------------- Sending + dedup ---------------- */

    fun send(peerId: String, payload: ByteArray, kind: String = WireMessage.KIND_MSG): WireMessage {
        val message = WireMessage(UUID.randomUUID().toString(), kind, payload)
        return sendMessage(peerId, message)
    }

    fun sendMessage(peerId: String, message: WireMessage): WireMessage {
        val tcp = connections[peerId]
        if (tcp != null && tcp.send(message)) return message
        val ble = bleClients[peerId]
        if (ble != null && ble.send(message)) return message
        store.enqueue(peerId, message)
        listener.onStatus("queued ${message.id.take(8)} for $peerId (not connected)")
        Log.i(TAG, "QUEUE peer=$peerId id=${message.id}")
        return message
    }

    /** Send to every connected peer; queue under "*" when nobody is connected. */
    fun sendToAll(payload: ByteArray, kind: String = WireMessage.KIND_MSG): WireMessage {
        val message = WireMessage(UUID.randomUUID().toString(), kind, payload)
        var sent = 0
        for (connection in connections.values.toList()) {
            if (connection.send(message)) sent++
        }
        for (client in bleClients.values.toList()) {
            if (client.send(message)) sent++
        }
        if (sent == 0) {
            store.enqueue("*", message)
            listener.onStatus("no connected peer; queued ${message.id.take(8)}")
            Log.i(TAG, "QUEUE * id=${message.id}")
        } else {
            listener.onStatus("sent ${message.id.take(8)} to $sent peer(s)")
        }
        return message
    }

    private fun handleIncoming(peerId: String, transport: String, message: WireMessage) {
        if (!store.markSeen(message.id)) {
            Log.i(TAG, "DUP $transport peer=$peerId id=${message.id}")
            listener.onStatus("duplicate dropped id=${message.id.take(8)}")
            return
        }
        Log.i(TAG, "RX $transport peer=$peerId id=${message.id} bytes=${message.payload.size}")
        listener.onMessage(peerId, message)
    }

    fun connectedPeerIds(): List<String> = connectedPeers.keys.toList()

    fun isConnected(peerId: String): Boolean = connectedPeers.containsKey(peerId)

    /** "ble" / "wifi" / "tcp" for a connected peer, or null when not connected. */
    fun transportOf(peerId: String): String? = connectedPeers[peerId]

    /* ---------------- BLE ---------------- */

    private val serviceUuid: UUID = UUID.fromString("0000af71-0000-1000-8000-00805f9b34fb")
    private val messageUuid: UUID = UUID.fromString("0000af72-0000-1000-8000-00805f9b34fb")
    private val cccdUuid: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    private var advertiser: BluetoothLeAdvertiser? = null
    private var scanner: BluetoothLeScanner? = null
    private var gattServer: BluetoothGattServer? = null
    private var messageCharacteristic: BluetoothGattCharacteristic? = null

    fun startBle() {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager ?: return
        val adapter = manager.adapter ?: return
        if (!adapter.isEnabled) {
            listener.onStatus("Bluetooth is off; BLE transport unavailable")
            return
        }
        advertiser = adapter.bluetoothLeAdvertiser
        scanner = adapter.bluetoothLeScanner
        startAdvertising()
        startGattServer(manager)
        startScanning()
    }

    private fun startAdvertising() {
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
            .setConnectable(true)
            .setTimeout(0)
            .build()
        val data = AdvertiseData.Builder()
            .addServiceUuid(ParcelUuid(serviceUuid))
            .setIncludeDeviceName(false)
            .build()
        advertiser?.startAdvertising(settings, data, object : AdvertiseCallback() {
            override fun onStartSuccess(settingsInEffect: AdvertiseSettings) {
                listener.onStatus("BLE advertising started")
            }

            override fun onStartFailure(errorCode: Int) {
                listener.onError("ble.advertise", "error=$errorCode")
            }
        })
    }

    private fun startGattServer(manager: BluetoothManager) {
        val service = BluetoothGattService(serviceUuid, BluetoothGattService.SERVICE_TYPE_PRIMARY)
        val characteristic = BluetoothGattCharacteristic(
            messageUuid,
            BluetoothGattCharacteristic.PROPERTY_WRITE or BluetoothGattCharacteristic.PROPERTY_NOTIFY,
            BluetoothGattCharacteristic.PERMISSION_WRITE or BluetoothGattCharacteristic.PERMISSION_READ
        )
        characteristic.addDescriptor(
            BluetoothGattDescriptor(
                cccdUuid,
                BluetoothGattDescriptor.PERMISSION_READ or BluetoothGattDescriptor.PERMISSION_WRITE
            )
        )
        service.addCharacteristic(characteristic)
        messageCharacteristic = characteristic

        gattServer = manager.openGattServer(context, object : BluetoothGattServerCallback() {
            override fun onConnectionStateChange(device: BluetoothDevice, status: Int, newState: Int) {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    bleServerDevices[device.address] = device
                    listener.onStatus("BLE client connected ${device.address}")
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    bleServerDevices.remove(device.address)
                    bleNotifyEnabled.remove(device.address)
                    bleServerAssemblers.remove(device.address)
                    listener.onDisconnected(device.address)
                }
            }

            override fun onDescriptorWriteRequest(
                device: BluetoothDevice,
                requestId: Int,
                descriptor: BluetoothGattDescriptor,
                preparedWrite: Boolean,
                responseNeeded: Boolean,
                offset: Int,
                value: ByteArray?
            ) {
                if (descriptor.uuid == cccdUuid && value != null &&
                    value.contentEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                ) {
                    bleNotifyEnabled.add(device.address)
                    connectedPeers[device.address] = "ble"
                    listener.onConnected(device.address, "ble")
                    flushBleServerOutbox(device.address)
                }
                if (responseNeeded) {
                    gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, null)
                }
            }

            override fun onCharacteristicWriteRequest(
                device: BluetoothDevice,
                requestId: Int,
                characteristic: BluetoothGattCharacteristic,
                preparedWrite: Boolean,
                responseNeeded: Boolean,
                offset: Int,
                value: ByteArray?
            ) {
                if (value != null) {
                    val assembler = bleServerAssemblers.getOrPut(device.address) { BleAssembler() }
                    val frame = assembler.add(value)
                    if (frame != null) {
                        val message = WireMessage.decode(frame)
                        if (message != null) {
                            handleIncoming(device.address, "ble", message)
                        } else {
                            listener.onError("ble.server", "bad frame from ${device.address}")
                        }
                    }
                }
                if (responseNeeded) {
                    gattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, null)
                }
            }
        })
        gattServer?.addService(service)
        listener.onStatus("BLE GATT server ready")
    }

    private fun startScanning() {
        val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(serviceUuid)).build()
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        scanner?.startScan(listOf(filter), settings, object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val name = result.device.name ?: "BLE device"
                listener.onPeerFound(result.device.address, name, "ble")
            }

            override fun onScanFailed(errorCode: Int) {
                listener.onError("ble.scan", "error=$errorCode")
            }
        })
    }

    private fun flushBleServerOutbox(address: String) {
        val device = bleServerDevices[address] ?: return
        val queued = store.drain(address) + store.drain("*")
        if (queued.isEmpty()) return
        try {
            executor.execute {
                for (message in queued) sendBleToDevice(device, message)
            }
        } catch (e: Exception) {
            Log.d(TAG, "ble flush rejected: ${e.message}")
        }
    }

    private fun sendBleToDevice(device: BluetoothDevice, message: WireMessage) {
        val characteristic = messageCharacteristic ?: return
        if (!bleNotifyEnabled.contains(device.address)) {
            store.enqueue(device.address, message)
            return
        }
        val chunks = BleChunkCodec.chunk(bleTransferId.getAndIncrement(), message.encode())
        for (chunk in chunks) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                gattServer?.notifyCharacteristicChanged(device, characteristic, false, chunk)
            } else {
                characteristic.value = chunk
                gattServer?.notifyCharacteristicChanged(device, characteristic, false)
            }
            try {
                Thread.sleep(20)
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
                return
            }
        }
        Log.i(TAG, "TX ble peer=${device.address} id=${message.id} chunks=${chunks.size}")
    }

    fun connectBle(address: String) {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager ?: return
        val adapter = manager.adapter ?: return
        val device = try {
            adapter.getRemoteDevice(address)
        } catch (e: IllegalArgumentException) {
            listener.onError("ble.connect", "bad address $address")
            return
        }
        bleClients[address]?.close()
        val client = BleClient(device)
        bleClients[address] = client
        client.connect()
    }

    private inner class BleClient(private val device: BluetoothDevice) {
        private var gatt: BluetoothGatt? = null
        private val assembler = BleAssembler()
        private val ready = AtomicBoolean(false)
        private val closed = AtomicBoolean(false)
        private val wasConnected = AtomicBoolean(false)
        private val writeQueue = LinkedBlockingQueue<ByteArray>()
        private val writeLock = Any()
        private var writeInFlight = false
        private var currentCharacteristic: BluetoothGattCharacteristic? = null

        fun connect() {
            try {
                gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
            } catch (e: Exception) {
                listener.onError("ble.connect", e.message ?: e.javaClass.simpleName)
                close()
            }
        }

        private val callback = object : BluetoothGattCallback() {
            override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    listener.onStatus("BLE connected ${device.address}; discovering services")
                    gatt.discoverServices()
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    close()
                }
            }

            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                val characteristic = gatt.getService(serviceUuid)?.getCharacteristic(messageUuid)
                if (characteristic == null) {
                    listener.onError("ble.client", "service/characteristic missing on ${device.address}")
                    close()
                    return
                }
                currentCharacteristic = characteristic
                gatt.setCharacteristicNotification(characteristic, true)
                val descriptor = characteristic.getDescriptor(cccdUuid)
                if (descriptor != null) {
                    descriptor.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    gatt.writeDescriptor(descriptor)
                } else {
                    markReady()
                }
                gatt.requestMtu(517)
            }

            override fun onDescriptorWrite(
                gatt: BluetoothGatt,
                descriptor: BluetoothGattDescriptor,
                status: Int
            ) {
                if (descriptor.uuid == cccdUuid) markReady()
            }

            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic
            ) {
                val value = characteristic.value ?: return
                val frame = assembler.add(value)
                if (frame != null) {
                    val message = WireMessage.decode(frame)
                    if (message != null) {
                        handleIncoming(device.address, "ble", message)
                    } else {
                        listener.onError("ble.client", "bad frame from ${device.address}")
                    }
                }
            }

            override fun onCharacteristicWrite(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                status: Int
            ) {
                synchronized(writeLock) { writeInFlight = false }
                pump()
            }
        }

        private fun markReady() {
            if (!ready.compareAndSet(false, true)) return
            wasConnected.set(true)
            connectedPeers[device.address] = "ble"
            listener.onConnected(device.address, "ble")
            flushClientOutbox()
        }

        private fun flushClientOutbox() {
            val queued = store.drain(device.address) + store.drain("*")
            for (message in queued) enqueue(message)
        }

        fun send(message: WireMessage): Boolean {
            if (closed.get()) return false
            if (!ready.get()) {
                store.enqueue(device.address, message)
                return true
            }
            enqueue(message)
            return true
        }

        private fun enqueue(message: WireMessage) {
            val chunks = BleChunkCodec.chunk(bleTransferId.getAndIncrement(), message.encode())
            synchronized(writeLock) { writeQueue.addAll(chunks) }
            Log.i(TAG, "BLE enqueue peer=${device.address} id=${message.id} chunks=${chunks.size}")
            pump()
        }

        private fun pump() {
            if (!ready.get() || closed.get()) return
            try {
                executor.execute {
                    synchronized(writeLock) {
                        if (!writeInFlight) {
                            val chunk = writeQueue.poll()
                            val gatt = this.gatt
                            val characteristic = currentCharacteristic
                            if (chunk != null && gatt != null && characteristic != null) {
                                characteristic.value = chunk
                                characteristic.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                                if (gatt.writeCharacteristic(characteristic)) {
                                    writeInFlight = true
                                } else {
                                    writeQueue.offer(chunk)
                                }
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                Log.d(TAG, "ble pump rejected: ${e.message}")
            }
        }

        fun close() {
            if (!closed.compareAndSet(false, true)) return
            try {
                gatt?.close()
            } catch (e: Exception) {
                Log.d(TAG, "gatt close: ${e.message}")
            }
            bleClients.remove(device.address)
            connectedPeers.remove(device.address)
            if (wasConnected.get()) listener.onDisconnected(device.address)
        }
    }

    /* ---------------- Lifecycle ---------------- */

    fun stop() {
        stopped = true
        try {
            wifiReceiver?.let { context.unregisterReceiver(it) }
        } catch (e: Exception) {
            Log.d(TAG, "unregister: ${e.message}")
        }
        wifiReceiver = null
        try {
            advertiser?.stopAdvertising(object : AdvertiseCallback() {})
        } catch (e: Exception) {
            Log.d(TAG, "stopAdvertising: ${e.message}")
        }
        try {
            scanner?.stopScan(object : ScanCallback() {})
        } catch (e: Exception) {
            Log.d(TAG, "stopScan: ${e.message}")
        }
        try {
            gattServer?.close()
        } catch (e: Exception) {
            Log.d(TAG, "gattServer: ${e.message}")
        }
        try {
            tcpServer?.close()
        } catch (e: Exception) {
            Log.d(TAG, "tcpServer: ${e.message}")
        }
        tcpServer = null
        for (connection in connections.values.toList()) connection.close()
        for (client in bleClients.values.toList()) client.close()
        try {
            wifiP2p?.removeGroup(wifiChannel, null)
        } catch (e: Exception) {
            Log.d(TAG, "removeGroup: ${e.message}")
        }
        executor.shutdownNow()
    }
}
