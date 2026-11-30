// App module. AGP 9.x compiles Kotlin without a separate Kotlin plugin.
plugins { id("com.android.application") }

android {
    namespace = "com.afritech"
    // Installed platform is Android 17 (API 37.0). targetSdk defaults to
    // compileSdk in AGP 9, but we set it explicitly for clarity.
    compileSdk = 37
    defaultConfig {
        applicationId = "com.afritech"
        minSdk = 26            // Wi-Fi Direct + BLE need care across versions
        targetSdk = 37
        versionCode = 7        // keep in sync with package.json version
        versionName = "0.7.0"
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

dependencies {
    // Intentionally dependency-free skeleton: the offline P2P transport uses
    // framework APIs only (android.net.wifi.p2p + android.bluetooth.le).
    // Add androidx / play-services-nearby only when the feature is implemented.
}
