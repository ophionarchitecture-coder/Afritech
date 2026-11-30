package com.afritech

// NOT BUILT / NOT TESTED. Honest native-mesh skeleton; NOT a working mesh.
//
// Native mesh requires (see android/README.md):
//   Transports: Wi-Fi Direct (android.net.wifi.p2p.WifiP2pManager), BLE
//     (android.bluetooth.le.BluetoothLeAdvertiser + BluetoothLeScanner + GATT),
//     optionally Google Nearby Connections; offline; no internet needed for direct links.
//   Discovery + secure pairing; out-of-band key exchange (QR/NFC); safety-number verification.
//   Routing: multi-hop relay; store-and-forward; DEDUP by message id; TTL; gossip; backpressure;
//     retransmit; presence; re-sync on reconnect. Relays carry CIPHERTEXT only.
//   Convergence: same grow-only-set CRDT / event log as web `mergeMessages`.
//   E2E: same ECDH P-256 + AES-GCM-256 + AAD; relay can't read; key mgmt; anti-spam.
//   Background: foreground Service + native DB (Room) + offline queue; battery/permission UX.
//   No Supabase; no cloud; hard lines: keep humans able to monitor/correct/pause/stop.
//
// This object intentionally has no working mesh yet.

object Mesh {
    // TODO: transports + discovery + routing + store-and-forward + dedup + CRDT + E2E + service.
}
