// NOT BUILT / NOT TESTED.
plugins { id("com.android.application"); kotlin("android") }

android {
    namespace = "com.afritech"
    compileSdk = 34
    defaultConfig {
        applicationId = "com.afritech"
        minSdk = 26            // Wi-Fi Direct + BLE need care across versions
        targetSdk = 34
        versionCode = 7        // keep in sync with package.json version
        versionName = "0.7.0"
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    // Fill exact versions + verify; offline no resolution here.
    // implementation("androidx.core:core-ktx:...")
    // implementation("androidx.appcompat:appcompat:...")
    // implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:...")
    // Mesh transports: Wi-Fi Direct (android.net.wifi.p2p) + BLE (android.bluetooth.le); optionally Google Nearby.
    // implementation("com.google.android.gms:play-services-nearby:...")
    // Persistence: androidx.room (offline-first); Crypto: Android Keystore (no cloud).
    // NOTE: pure-web reuse path = Capacitor (see ../CAPACITOR.md) instead of native Kotlin.
}
