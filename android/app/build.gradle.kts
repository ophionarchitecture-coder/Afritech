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
        include("manifest.json")
        include("service-worker.js")
        include("sw.js")
        include("africhat/**")
        include("assets/**")
    }
    into(generatedWebAssetsDir.resolve("www"))
}

android {
    namespace = "com.afritech"
    // Installed platform is Android 17 (API 37.0). targetSdk defaults to
    // compileSdk in AGP 9, but we set it explicitly for clarity.
    compileSdk = 37
    defaultConfig {
        applicationId = "com.afritech"
        minSdk = 26            // Wi-Fi Direct + BLE need care across versions
        targetSdk = 37
        versionCode = 8        // keep in sync with package.json version
        versionName = "0.8.0"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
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
