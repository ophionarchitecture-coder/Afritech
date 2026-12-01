package com.afritech

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import java.text.SimpleDateFormat
import java.util.ArrayDeque
import java.util.Date
import java.util.Locale

/**
 * DiagnosticsActivity — the native transport test screen, moved out of the main
 * WebView UI. Opened from the "Mesh & Encryption Info" sheet.
 *
 * This screen still sends PLAIN TEXT to exercise framing/dedup/store-and-forward.
 * It is explicitly a transport test, not a private conversation. The real app
 * path (MainActivity + AfriChat) sends E2E ciphertext through the same mesh.
 *
 * Shares the single process-wide [MeshController] transport with the WebView.
 */
class DiagnosticsActivity : Activity(), NativeMesh.Listener {

    private data class PeerEntry(val id: String, val name: String, val transport: String)

    private lateinit var statusView: TextView
    private lateinit var peerSpinner: Spinner
    private lateinit var logView: TextView
    private lateinit var logScroll: ScrollView
    private lateinit var hostInput: EditText
    private lateinit var portInput: EditText
    private lateinit var messageInput: EditText

    private val mesh: NativeMesh? get() = MeshController.mesh()

    private val peerLabels = ArrayList<String>()
    private val peerEntries = LinkedHashMap<String, PeerEntry>()
    private val logLines = ArrayDeque<String>()
    private val timeFormat = SimpleDateFormat("HH:mm:ss", Locale.US)
    private var selfTestRan = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildUi()
        requestMeshPermissions()
    }

    /* ---------------- UI ---------------- */

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(12), dp(12), dp(12))
            setBackgroundColor(Color.parseColor("#080811"))
        }

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, dp(6))
        }
        header.addView(button("‹ Back") { finish() })
        header.addView(TextView(this).apply {
            text = "Transport diagnostics"
            textSize = 17f
            setTextColor(Color.WHITE)
            setTypeface(Typeface.DEFAULT_BOLD)
            setPadding(dp(12), 0, 0, 0)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        root.addView(header)

        root.addView(TextView(this).apply {
            text = "Plain-text frames for transport testing only. Production payloads are E2E ciphertext sealed in AfriChat."
            textSize = 11f
            setTextColor(Color.parseColor("#FF8A8A"))
            setPadding(0, dp(4), 0, dp(8))
        })

        statusView = TextView(this).apply {
            text = "starting…"
            textSize = 12f
            setTextColor(Color.LTGRAY)
            setPadding(0, dp(4), 0, dp(6))
        }
        root.addView(statusView)

        val peerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        peerSpinner = Spinner(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            adapter = ArrayAdapter(
                this@DiagnosticsActivity,
                android.R.layout.simple_spinner_item,
                peerLabels
            ).apply {
                setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
            }
        }
        peerRow.addView(peerSpinner)
        peerRow.addView(button("Connect") { connectSelectedPeer() })
        root.addView(peerRow)

        val manualRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        hostInput = EditText(this).apply {
            hint = "host"
            setText("127.0.0.1")
            inputType = InputType.TYPE_CLASS_TEXT
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        portInput = EditText(this).apply {
            hint = "port"
            setText(NativeMesh.TCP_PORT.toString())
            inputType = InputType.TYPE_CLASS_NUMBER
            layoutParams = LinearLayout.LayoutParams(dp(76), ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        manualRow.addView(hostInput)
        manualRow.addView(portInput)
        manualRow.addView(button("TCP") { connectTcp() })
        root.addView(manualRow)

        logView = TextView(this).apply {
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.BLACK)
            setBackgroundColor(Color.parseColor("#F3F3F3"))
            setPadding(dp(6), dp(6), dp(6), dp(6))
            setTextIsSelectable(true)
        }
        logScroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            addView(logView)
        }
        root.addView(logScroll)

        val messageRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        messageInput = EditText(this).apply {
            hint = "message (empty = generated test text)"
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        messageRow.addView(messageInput)
        messageRow.addView(button("Send") { sendMessage() })
        root.addView(messageRow)

        val controls = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val firstRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        firstRow.addView(button("Self-test") { runSelfTest() }, weightParams())
        firstRow.addView(button("Discover") {
            mesh?.discoverWifiPeers()
            appendLog("Wi-Fi Direct discovery requested")
        }, weightParams())
        val secondRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        secondRow.addView(button("Listen") {
            mesh?.startTcpListener()
            appendLog("TCP listener requested on :${NativeMesh.TCP_PORT}")
        }, weightParams())
        secondRow.addView(button("Clear") { clearLog() }, weightParams())
        controls.addView(firstRow)
        controls.addView(secondRow)
        root.addView(controls)

        setContentView(root)
    }

    private fun button(label: String, onClick: () -> Unit): Button = Button(this).apply {
        text = label
        setOnClickListener { onClick() }
    }

    private fun weightParams(): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)

    private fun dp(value: Int): Int = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP,
        value.toFloat(),
        resources.displayMetrics
    ).toInt()

    private fun appendLog(line: String) {
        runOnUiThread {
            val stamp = timeFormat.format(Date())
            logLines.addLast("$stamp $line")
            while (logLines.size > 200) logLines.removeFirst()
            logView.text = logLines.joinToString("\n")
            logScroll.post { logScroll.fullScroll(View.FOCUS_DOWN) }
        }
    }

    private fun clearLog() {
        logLines.clear()
        logView.text = ""
    }

    /* ---------------- Permissions ---------------- */

    private fun requiredPermissions(): List<String> {
        val permissions = ArrayList<String>()
        permissions.add(Manifest.permission.ACCESS_FINE_LOCATION)
        permissions.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            permissions.add(Manifest.permission.BLUETOOTH_SCAN)
            permissions.add(Manifest.permission.BLUETOOTH_CONNECT)
            permissions.add(Manifest.permission.BLUETOOTH_ADVERTISE)
        } else {
            permissions.add(Manifest.permission.BLUETOOTH)
            permissions.add(Manifest.permission.BLUETOOTH_ADMIN)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            permissions.add(Manifest.permission.NEARBY_WIFI_DEVICES)
            permissions.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        return permissions
    }

    private fun requestMeshPermissions() {
        val missing = requiredPermissions().filter {
            checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            startMesh()
        } else {
            appendLog("requesting ${missing.size} permission(s)")
            requestPermissions(missing.toTypedArray(), REQ_MESH)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_MESH) return
        val denied = permissions.filterIndexed { index, _ ->
            grantResults.getOrNull(index) != PackageManager.PERMISSION_GRANTED
        }
        if (denied.isNotEmpty()) {
            appendLog("permissions denied: ${denied.joinToString { it.substringAfterLast('.') }}")
        }
        startMesh()
    }

    private fun startMesh() {
        MeshController.init(this)
        MeshController.addListener(this)
        MeshController.ensureStarted()
        appendLog("mesh attached (Wi-Fi Direct + BLE)")
        if (!selfTestRan) {
            selfTestRan = true
            runSelfTest()
        }
    }

    /* ---------------- Actions ---------------- */

    private fun addPeer(peerId: String, name: String, transport: String) {
        val key = "$transport|$peerId"
        if (peerEntries.containsKey(key)) return
        peerEntries[key] = PeerEntry(peerId, name, transport)
        peerLabels.add("$name · $peerId ($transport)")
        (peerSpinner.adapter as? ArrayAdapter<*>)?.notifyDataSetChanged()
        appendLog("PEER $name $peerId ($transport)")
    }

    private fun connectSelectedPeer() {
        val entry = peerEntries.values.elementAtOrNull(peerSpinner.selectedItemPosition)
        if (entry == null) {
            appendLog("no peer selected")
            return
        }
        appendLog("connecting ${entry.name} (${entry.transport})")
        when (entry.transport) {
            "wifi" -> mesh?.connectWifiP2p(entry.id)
            "ble" -> mesh?.connectBle(entry.id)
            else -> appendLog("unknown transport ${entry.transport}")
        }
    }

    private fun connectTcp() {
        val host = hostInput.text.toString().trim()
        val port = portInput.text.toString().trim().toIntOrNull() ?: NativeMesh.TCP_PORT
        if (host.isEmpty()) {
            appendLog("host required")
            return
        }
        appendLog("TCP connect $host:$port")
        mesh?.connectTcp(host, port)
    }

    private fun sendMessage() {
        val nativeMesh = mesh
        if (nativeMesh == null) {
            appendLog("mesh not started")
            return
        }
        var text = messageInput.text.toString().trim()
        if (text.isEmpty()) {
            text = "hello from ${Build.MODEL} ${timeFormat.format(Date())}"
        }
        val message = nativeMesh.sendToAll(text.toByteArray(Charsets.UTF_8))
        appendLog("ME [${message.id.take(8)}]: $text")
        messageInput.setText("")
    }

    /* ---------------- Self-test ---------------- */

    private fun runSelfTest() {
        Thread {
            val results = ArrayList<String>()
            try {
                val original = WireMessage.text("self-test payload", "selftest-${System.currentTimeMillis()}")
                val buffer = java.io.ByteArrayOutputStream()
                FrameCodec.write(buffer, original)
                val decoded = FrameCodec.read(java.io.ByteArrayInputStream(buffer.toByteArray()))
                results.add(
                    if (decoded != null && decoded.id == original.id &&
                        decoded.payload.contentEquals(original.payload)
                    ) "framing OK" else "framing FAIL"
                )

                val store = MeshStore(applicationContext)
                val duplicateId = "selftest-dup-${System.currentTimeMillis()}"
                val first = store.markSeen(duplicateId)
                val second = store.markSeen(duplicateId)
                results.add(if (first && !second) "dedup OK" else "dedup FAIL")

                val queuedId = "selftest-queue-${System.currentTimeMillis()}"
                store.enqueue("selftest-peer", WireMessage.text("queued", queuedId))
                val drained = store.drain("selftest-peer")
                results.add(if (drained.any { it.id == queuedId }) "outbox OK" else "outbox FAIL")

                val payload = ByteArray(100) { (it % 251).toByte() }
                val chunks = BleChunkCodec.chunk(7, payload)
                val assembler = BleAssembler()
                var assembled: ByteArray? = null
                for (chunk in chunks) assembled = assembler.add(chunk) ?: assembled
                results.add(
                    if (assembled != null && assembled.contentEquals(payload)) {
                        "ble-chunks OK (${chunks.size})"
                    } else {
                        "ble-chunks FAIL"
                    }
                )
            } catch (e: Exception) {
                results.add("EXCEPTION ${e.javaClass.simpleName}: ${e.message}")
            }
            val pass = results.isNotEmpty() && results.all { it.contains("OK") }
            val line = "SELFTEST ${if (pass) "PASS" else "FAIL"}: ${results.joinToString("; ")}"
            Log.i("AfriMesh", line)
            appendLog(line)
        }.start()
    }

    /* ---------------- NativeMesh.Listener ---------------- */

    override fun onStatus(message: String) {
        Log.i("AfriMesh", "STATUS $message")
        runOnUiThread { statusView.text = message }
        appendLog(message)
    }

    override fun onPeerFound(peerId: String, name: String, transport: String) {
        runOnUiThread { addPeer(peerId, name, transport) }
    }

    override fun onConnected(peerId: String, transport: String) {
        runOnUiThread { statusView.text = "connected: $peerId ($transport)" }
        appendLog("CONNECTED $peerId ($transport)")
    }

    override fun onDisconnected(peerId: String) {
        appendLog("DISCONNECTED $peerId")
    }

    override fun onMessage(peerId: String, message: WireMessage) {
        val text = String(message.payload, Charsets.UTF_8)
        val shown = if (printable(text)) text else "<${message.payload.size} bytes>"
        appendLog("RX $peerId [${message.id.take(8)}]: $shown")
    }

    override fun onError(where: String, error: String) {
        appendLog("ERROR $where: $error")
    }

    private fun printable(text: String): Boolean =
        text.all { it == '\n' || it == '\t' || it.code in 32..126 }

    override fun onDestroy() {
        MeshController.removeListener(this)
        super.onDestroy()
    }

    companion object {
        private const val REQ_MESH = 2001
    }
}
