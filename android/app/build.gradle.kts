import java.io.File
import java.util.Properties
import org.gradle.api.tasks.Copy

// App module. AGP 9.x compiles Kotlin without a separate Kotlin plugin.
plugins { id("com.android.application") }

/*
 * Bundle the local web app into the APK without committing a second copy.
 *
 * The repo root holds index.html / style.css / afritech-ui.css / app.js and the
 * africhat/ + assets/ folders. This task copies that whitelist into
 * build/generated/webAssets/www, registered as a generated assets directory.
 * MainActivity serves it from https://appassets.androidplatform.net/www/.
 */
val webRoot = rootProject.projectDir.parentFile
val generatedWebAssetsDir = layout.buildDirectory.dir("generated/webAssets").get().asFile
generatedWebAssetsDir.mkdirs()

val syncWebAssets = tasks.register<Copy>("syncWebAssets") {
    from(webRoot) {
        include("index.html")
        include("style.css")
        include("afritech-ui.css")
        include("app.js")
        include("afriid-local.js")
        include("afritech-notifications.js")
        include("afritech-update.js")
        include("manifest.json")
        include("service-worker.js")
        include("sw.js")
        include("africhat/**")
        include("assets/**")
    }
    into(generatedWebAssetsDir.resolve("www"))
}

/* ------------------------------ versioning ------------------------------
 * Bump versionCode + versionName on EVERY release.
 *   checked-in baseline: versionCode = 10, versionName = "0.10.0"
 * CI / local releases can override WITHOUT editing this file:
 *   ./gradlew assembleRelease -PversionCode=10 -PversionName=0.10.0
 *   APP_VERSION_CODE / APP_VERSION_NAME env vars
 * Keep the repo-root version.json in sync so /version.json on Render and the
 * update check match the published APK. */
val appVersionCode = (project.findProperty("versionCode")?.toString()?.toIntOrNull())
    ?: System.getenv("APP_VERSION_CODE")?.toIntOrNull()
    ?: 10
val appVersionName = (project.findProperty("versionName")?.toString()?.takeIf { it.isNotBlank() })
    ?: System.getenv("APP_VERSION_NAME")?.takeIf { it.isNotBlank() }
    ?: "0.10.0"

/* ------------------------------- signing -------------------------------
 * Consistent debug + release signing => installing a NEWER APK upgrades in
 * place and does NOT wipe app data (IndexedDB: AfriID + ECDH keys + history).
 *
 * A keystore is NEVER committed. Provide it (not in git):
 *   android/keystore.properties:
 *     storeFile=release.keystore            (path relative to android/, or absolute)
 *     storePassword=...
 *     keyAlias=afritech
 *     keyPassword=...
 *   OR env: ANDROID_KEYSTORE_FILE, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD
 * Generate once and reuse forever (keep a secure backup):
 *   keytool -genkeypair -v -keystore release.keystore -alias afritech \
 *     -keyalg RSA -keysize 2048 -validity 10000
 *
 * With a shared keystore, DEBUG and RELEASE are signed with the SAME key, so a
 * release APK can upgrade a debug install. Without one, Android's default
 * debug keystore is used for debug and release stays unsigned. */
val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.exists()) keystorePropsFile.inputStream().use { load(it) }
}
val keystoreFilePath = keystoreProps.getProperty("storeFile")
    ?: System.getenv("ANDROID_KEYSTORE_FILE")
val keystoreFile = keystoreFilePath
    ?.let { ksPath ->
        val raw = File(ksPath)
        (if (raw.isAbsolute) raw else rootProject.file(ksPath)).takeIf { it.exists() }
    }
val keystorePassword = keystoreProps.getProperty("storePassword") ?: System.getenv("ANDROID_KEYSTORE_PASSWORD")
val keyAliasName = (keystoreProps.getProperty("keyAlias") ?: System.getenv("ANDROID_KEY_ALIAS") ?: "afritech").ifBlank { "afritech" }
val keyPasswordValue = keystoreProps.getProperty("keyPassword") ?: System.getenv("ANDROID_KEY_PASSWORD")
val hasSharedKeystore = keystoreFile != null

android {
    namespace = "com.afritech"
    // Installed platform is Android 17 (API 37.0). targetSdk defaults to
    // compileSdk in AGP 9, but we set it explicitly for clarity.
    compileSdk = 37
    defaultConfig {
        applicationId = "com.afritech"
        minSdk = 26            // Wi-Fi Direct + BLE need care across versions
        targetSdk = 37
        versionCode = appVersionCode
        versionName = appVersionName
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    signingConfigs {
        create("shared") {
            if (hasSharedKeystore) {
                storeFile = keystoreFile
                storePassword = keystorePassword
                keyAlias = keyAliasName
                keyPassword = keyPasswordValue
            }
        }
    }
    buildTypes {
        getByName("debug") {
            // Consistent key so upgrades don't require a clean install.
            signingConfig = if (hasSharedKeystore) signingConfigs.getByName("shared") else signingConfigs.getByName("debug")
        }
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = if (hasSharedKeystore) signingConfigs.getByName("shared") else null
        }
    }
}

// AGP 9: generated asset directories must go through the Variant API.
androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addStaticSourceDirectory(generatedWebAssetsDir.absolutePath)
    }
}

dependencies {
    // WebViewAssetLoader: serve local assets from a secure https origin so
    // WebCrypto + IndexedDB work in the WebView (file:// is not reliable).
    implementation("androidx.webkit:webkit:1.12.1")
}

tasks.named("preBuild").configure { dependsOn(syncWebAssets) }
