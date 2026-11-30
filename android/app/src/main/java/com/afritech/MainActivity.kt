package com.afritech

// NOT BUILT / NOT TESTED. Skeleton. No Supabase. Local-first + native mesh is your work to verify.
//
// Two honest paths (see android/README.md + ../CAPACITOR.md):
//  A) Pure native Kotlin: implement AfriID keystore + E2E + Wi-Fi Direct/BLE mesh below.
//  B) Capacitor WebView reusing my tested web core + a native mesh plugin.
//
// This skeleton intentionally does NOTHING yet; it must not be claimed working.

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // TODO: request runtime permissions (Wi-Fi Direct + BLE + location + notifications) with consent UI.
        // TODO: load UI; start native mesh service; bind local-first store; verify safety numbers.
    }
}
