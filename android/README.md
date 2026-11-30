# Android native mesh — buildable skeleton (mesh NOT functional)

**Status (verified 2026-11-30): the app module compiles, installs and launches, but the mesh does not work yet.**

- `gradlew.bat assembleDebug` → **BUILD SUCCESSFUL**
  (Gradle 9.9.3, AGP 9.5.3 with built-in Kotlin, compileSdk/targetSdk 37,
  JDK 25 from Android Studio JBR, SDK platform `android-37.0`,
  build-tools 36.0.0).
- `app-debug.apk` **installed and launched** on a TECNO LE6 (Android 11 / API 30):
  process stays alive, `mResumedActivity` is `com.afritech/.MainActivity`,
  no `FATAL EXCEPTION`, empty crash buffer.
- The app currently shows a blank activity and requests runtime permissions.
  `NativeMesh.send()` is still a TODO, so **no message is exchanged**;
  Wi-Fi Direct / BLE discovery calls are real framework calls but unverified
  end-to-end. Do not call this a working mesh.

The web app (`window.AfriChatP2P` + standalone `africhat-p2p-chat.html`) provides
**local-first + offline + WebRTC peer-to-peer + end-to-end encryption + basic
gossip mesh**, but **a web page cannot do true mobile mesh**:

- No **BLE advertising** from a browser (Web Bluetooth can scan/connect in some
  browsers but cannot advertise; not reliable offline mesh).
- No **Wi-Fi Direct**, no **Android Nearby Connections**, no **background P2P**
  when the page is closed, no native **store-and-forward** when the app isn't
  running.

## What a real native Android mesh would require

1. **Native app** (Kotlin/Java; or Flutter/React Native with native modules).
2. **Transports:** Android **Nearby Connections API** and/or **Bluetooth LE**
   (advertise + scan), **Wi-Fi Direct**, optionally **Wi-Fi Aware**. Offline;
   no internet needed for direct peer links.
3. **Discovery + pairing:** local peer discovery; secure pairing; exchange
   public keys out-of-band (QR/NFC); **safety-number verification**.
4. **Mesh routing:** multi-hop relay; store-and-forward; **dedup by message id**;
   TTL; **gossip**; backpressure; retransmit; presence; **re-sync on reconnect**.
5. **Convergence:** same **grow-only-set CRDT / event log** as web
   (`window.AfriChatP2P.mergeMessages`); cross-platform wire format (reuse the
   canonical form + envelope `__p2p` kinds + AAD string).
6. **End-to-end encryption:** same primitives — **ECDH P-256 -> AES-GCM-256**,
   AAD; key persistence in Android Keystore; **no forward secrecy in current web
   core** (would need ratcheting); key backup/revocation. Relays carry ciphertext
   only. Interop with web core.
7. **Identity:** local-first keys (same `afriid-local` model); no server;
   **no Supabase**.
8. **Background service + persistence:** foreground service for mesh when app is
   closed-ish; local DB (Room/SQLite); offline queue; battery + permission UX.
9. **Permissions:** BLUETOOTH_SCAN/CONNECT/ADVERTISE, ACCESS_FINE_LOCATION,
   NEARBY_WIFI_DEVICES; runtime consent; secure context.
10. **Security + abuse:** participant authorization, rate limits, no anonymity
    claims, metadata considerations, audit. Hard line: keep humans able to
    monitor/correct/pause/stop; never hide actions or tamper with logs.

## Interop with the web core

Reuse `africhat-p2p.js` semantics: `canonical`, message envelope
(`{__p2p: msg|have|want|bundle, message, hops}`), `aadFor`, `mergeMessages`,
stable `id`, `created_at`, ECDH P-256 + AES-GCM-256. A native node should be able
to relay and (if keyed) decrypt the same ciphertext.

## Build (verified on this machine)

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
cd android
.\gradlew.bat assembleDebug
# APK: app\build\outputs\apk\debug\app-debug.apk
adb -s <serial> install -r app\build\outputs\apk\debug\app-debug.apk
adb -s <serial> shell am start -n com.afritech/.MainActivity
```

`local.properties` (gitignored) points at
`C:\Users\HomePC\AppData\Local\Android\Sdk`. `gradle.properties` points Gradle
at Android Studio's bundled JDK, so no separate JDK install is required.
AGP 9.x compiles Kotlin itself; there is no separate Kotlin plugin.

## What is still missing (the actual mesh)

The Kotlin files are **skeletons**: discovery objects are created and permission
flows run, but sockets/GATT writes, chunking, retransmission, dedup, TTL,
store-and-forward, re-sync, multi-hop routing and the E2E seal/open bridge are
not implemented. Treat this as a starting point, not a product.

## Bottom line

The Android module now **builds and runs**; the native mesh is still
**unimplemented and untested**. A working offline mesh remains a separate
engineering effort, not a flag in this prototype.

## Files present

`settings.gradle.kts`, `build.gradle.kts`, `app/build.gradle.kts`,
`gradle.properties`, Gradle 9.9.3 wrapper (`gradlew`, `gradlew.bat`,
`gradle/wrapper/*`), `app/src/main/AndroidManifest.xml`,
`app/src/main/java/com/afritech/{MainActivity,Mesh,MeshBridge,Crypto}.kt`.
`MainActivity` has no UI layout yet; `Mesh.send()` and the crypto interop are
TODOs.

## Capacitor reuse path
See ../CAPACITOR.md + ../capacitor.config.json (web reuse + native mesh plugin). Not built/tested.

## Version
versionName/versionCode aligned to app 0.7.0 / build 007. Not claiming a working native app.
