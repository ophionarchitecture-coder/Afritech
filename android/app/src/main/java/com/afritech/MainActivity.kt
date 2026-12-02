package com.afritech

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.window.OnBackInvokedDispatcher
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/**
 * MainActivity ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â full-screen WebView host for the local AfriChat app.
 *
 * The web app is served from app assets over
 * `https://appassets.androidplatform.net/www/index.html` (a secure origin), so
 * WebCrypto, IndexedDB and `viewport-fit=cover` all behave like a real mobile
 * app. `window.NativeMesh` is the only native surface: opaque bytes + status.
 *
 * All crypto stays in the JS layer. The native transport never sees plaintext.
 */
class MainActivity : Activity(), NativeMesh.Listener {

    private lateinit var webView: WebView
    private lateinit var assetLoader: WebViewAssetLoader
    private val mainHandler = Handler(Looper.getMainLooper())
    private var meshStarted = false

    companion object {
        private const val TAG = "AfriWeb"
        private const val APP_HOST = "appassets.androidplatform.net"
        private const val APP_URL = "https://appassets.androidplatform.net/www/index.html"
        private const val REQ_MESH = 1001
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setupWindow()
        setupWebView()
        registerBackCallback()
        requestMeshPermissions()
    }

    /* ------------------------------ window ------------------------------ */

    @Suppress("DEPRECATION")
    private fun setupWindow() {
        // Draw behind the bars; insets are forwarded to CSS in applySafeAreaInsets.
        // API 35+ apps are edge-to-edge already and these setters are no-ops.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
        }
        window.decorView.systemUiVisibility =
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
    }

    /* ------------------------------ WebView ----------------------------- */

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        // DevTools inspection only for debuggable builds (never for release).
        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)

        assetLoader = WebViewAssetLoader.Builder()
            .setDomain(APP_HOST)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#080811"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            overScrollMode = View.OVER_SCROLL_NEVER

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                mediaPlaybackRequiresUserGesture = true
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                cacheMode = WebSettings.LOAD_DEFAULT
                textZoom = 100
                // Respect the <meta name="viewport"> tag; report the true ~360px
                // portrait CSS width instead of a 980px desktop viewport.
                useWideViewPort = true
                loadWithOverviewMode = true
                // Lock scale: no pinch-zoom / double-tap zoom; layout is designed for 360px.
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
            }

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val url = request.url
                    if (url.host == APP_HOST) return false
                    // Everything else opens outside the app; the bridge is never
                    // exposed to a remote origin.
                    return try {
                        startActivity(Intent(Intent.ACTION_VIEW, url))
                        true
                    } catch (e: Exception) {
                        Log.w(TAG, "cannot open external url", e)
                        true
                    }
                }
            }

            addJavascriptInterface(NativeMeshBridge(applicationContext), "NativeMesh")

            setOnApplyWindowInsetsListener { view, insets ->
                applySafeAreaInsets(insets)
                applyKeyboardInset(view, insets)
                view.onApplyWindowInsets(insets)
            }
        }

        setContentView(webView)
        // clear stale cache + unregister stale service worker when version increases
        clearCacheOnVersionUpgrade()

        webView.loadUrl(APP_URL)
        webView.requestApplyInsets()
    }

    /** Push real insets into CSS vars; CSS also uses env(safe-area-inset-*). */
    private fun applySafeAreaInsets(insets: WindowInsets) {
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        val top: Int
        val bottom: Int
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bars = insets.getInsets(
                WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
            )
            top = (bars.top / density).toInt()
            bottom = (bars.bottom / density).toInt()
        } else {
            @Suppress("DEPRECATION")
            top = (insets.systemWindowInsetTop / density).toInt()
            @Suppress("DEPRECATION")
            bottom = (insets.systemWindowInsetBottom / density).toInt()
        }
        val js = "(function(){var r=document.documentElement;if(!r)return;" +
            "r.style.setProperty('--safe-top','${top}px');" +
            "r.style.setProperty('--safe-bottom','${bottom}px');})();"
        webView.evaluateJavascript(js, null)
    }

    /**
     * Edge-to-edge + adjustResize: when the soft keyboard opens, shrink the
     * WebView by the IME height so the keyboard can never cover the message
     * input / sticky composer. (`windowSoftInputMode=adjustResize`.)
     */
    private fun applyKeyboardInset(view: View, insets: WindowInsets) {
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        val imeHeight = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            (insets.getInsets(WindowInsets.Type.ime()).bottom / density).toInt()
        } else {
            0
        }
        view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, imeHeight)
        webView.evaluateJavascript(
            "(function(){document.documentElement.style.setProperty('--keyboard-height','${imeHeight}px');})();",
            null
        )
    }


    /**
     * On every version upgrade, drop stale WebView HTTP cache + unregister any
     * stale service worker + clear Cache Storage, so cached CSS/JS never lingers
     * after install -r. Keyed on versionCode; app data (IndexedDB) is NOT touched.
     */
    private fun clearCacheOnVersionUpgrade() {
        val prefs = getSharedPreferences("afritech_web", Context.MODE_PRIVATE)
        val current = packageVersionCode()
        val last = prefs.getLong("lastCacheClearedVersion", -1L)
        if (current <= last) return

        webView.clearCache(true)
        webView.clearHistory()
        // no-op on appassets (we don't register a SW there); harmless elsewhere
        webView.evaluateJavascript(
            "(async function(){try{" +
                "if('serviceWorker' in navigator){var rs=await navigator.serviceWorker.getRegistrations();await Promise.all(rs.map(function(r){return r.unregister();}));}" +
                "if(window.caches){var ks=await caches.keys();await Promise.all(ks.map(function(k){return caches.delete(k);}));}" +
                "}catch(e){}})();",
            null
        )
        prefs.edit().putLong("lastCacheClearedVersion", current).apply()
    }

    private fun packageVersionCode(): Long {
        return try {
            val info = packageManager.getPackageInfo(packageName, 0)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else { @Suppress("DEPRECATION") info.versionCode.toLong() }
        } catch (e: Exception) { -1L }
    }
    /* ---------------------------- permissions --------------------------- */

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
            Log.w(TAG, "permissions denied: ${denied.joinToString()}")
        }
        startMesh()
    }

    private fun startMesh() {
        if (meshStarted) return
        meshStarted = true
        MeshController.init(this)
        MeshController.addListener(this)
        MeshController.ensureStarted()
        // Keep discovery + delivery alive when the screen locks / app backgrounded.
        MeshService.start(this)
        dispatch(JSONObject().put("type", "status").toString())
    }

    /* --------------------------- mesh -> WebView ------------------------ */

    private fun dispatch(json: String) {
        mainHandler.post {
            if (!::webView.isInitialized) return@post
            val quoted = JSONObject.quote(json)
            webView.evaluateJavascript(
                "window.NativeMeshDispatch && window.NativeMeshDispatch($quoted);",
                null
            )
        }
    }

    private fun statusEvent(
        type: String,
        peerId: String? = null,
        transport: String? = null
    ): String {
        val base = JSONObject(MeshController.statusJson())
        base.put("type", type)
        if (peerId != null) base.put("peerId", peerId)
        if (transport != null) base.put("transport", transport)
        return base.toString()
    }

    override fun onStatus(message: String) {
        dispatch(JSONObject().put("type", "status").put("message", message).toString())
    }

    override fun onPeerFound(peerId: String, name: String, transport: String) {
        dispatch(
            JSONObject()
                .put("type", "peerFound")
                .put("peerId", peerId)
                .put("name", name)
                .put("transport", transport)
                .toString()
        )
    }

    override fun onConnected(peerId: String, transport: String) {
        dispatch(statusEvent("connected", peerId, transport))
    }

    override fun onDisconnected(peerId: String) {
        dispatch(JSONObject().put("type", "disconnected").put("peerId", peerId).toString())
    }

    override fun onMessage(peerId: String, message: WireMessage) {
        val json = JSONObject()
            .put("type", "message")
            .put("peerId", peerId)
            .put("id", message.id)
            .put("kind", message.kind)
            .put("data", OpaqueCodec.toBase64(message.payload))
        dispatch(json.toString())
    }

    override fun onError(where: String, error: String) {
        dispatch(
            JSONObject()
                .put("type", "error")
                .put("where", where)
                .put("error", error)
                .toString()
        )
    }

    /* ------------------------------- back ------------------------------- */

    private fun handleBack() {
        if (!::webView.isInitialized) return
        webView.evaluateJavascript(
            "(window.AfriChatBack && window.AfriChatBack()) ? 'true' : 'false'"
        ) { result ->
            val handled = result == "true" || result == "\"true\""
            if (!handled) {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        }
    }

    /** Android 13+: OnBackInvokedDispatcher replaces onBackPressed(). */
    private fun registerBackCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        onBackInvokedDispatcher.registerOnBackInvokedCallback(
            OnBackInvokedDispatcher.PRIORITY_DEFAULT
        ) { handleBack() }
    }

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        handleBack()
    }

    override fun onDestroy() {
        MeshController.removeListener(this)
        if (isFinishing && ::webView.isInitialized) {
            webView.removeJavascriptInterface("NativeMesh")
            webView.destroy()
        }
        super.onDestroy()
    }
}
