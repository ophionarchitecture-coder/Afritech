# Android native mesh — transport implemented, verified over TCP

**Status (verified 2026-12-01): the transport layer works and is tested on a real
phone against a PC peer. Wi-Fi Direct and BLE are implemented but still need a
second physical Android device to prove end-to-end.**

Verified on a TECNO LE6 (Android 11 / API 30):

| Check | Result |
| --- | --- |
| `gradlew.bat assembleDebug` | **BUILD SUCCESSFUL**, no `e:` / `w:` diagnostics |
| Install + cold launch | Success, `com.afritech/.MainActivity` resumed, no crash |
| In-app self-test (framing, dedup, outbox, BLE chunking) | **PASS** |
| PC peer → phone over TCP (`adb reverse`) | Frame received, decoded, shown in UI |
| Phone → PC (store-and-forward flush on connect) | Queued frame delivered on connect |
| Phone → PC (live send) | Delivered, `sent <id> to 1 peer(s)` |
| Duplicate suppression | Second copy of the same id logged `DUP … dropped` |
| Disconnect handling | `EOF` → clean close, no exception, app stayed alive |

Not yet verified: **Wi-Fi Direct group formation between two phones**, **BLE GATT
between two phones**, multi-hop relay, and re-sync of a long offline history. Those
require a second device and are listed as untested below.

## What the transport does

- **Framing** (`Wire.kt`): TCP uses a 4-byte big-endian length prefix followed by a
  UTF-8 JSON frame `{v,id,kind,payload(base64),ts}`; length is capped at 1 MiB and
  partial reads are handled. BLE uses 6-byte chunk headers
  (transfer id, sequence, total) with a 16-byte payload so each write fits the
  default 23-byte MTU, and a per-device assembler rebuilds the frame.
- **Dedup** (`MeshStore.kt`): transport ids are recorded in a bounded 500-entry
  seen list; repeats are dropped before they reach the listener.
- **Store-and-forward**: a frame for a peer that is not connected is persisted to
  a per-peer outbox and flushed automatically when that peer connects (including
  the `*` broadcast bucket). Failed writes are re-queued.
- **Transports** (`Mesh.kt`): Wi-Fi Direct group owner runs a TCP listener on
  port 8988 and the client connects to the group owner; a manual host:port field
  connects to a desktop peer; BLE advertises a custom service, runs a GATT server,
  scans, and acts as a GATT client with a serialized write queue and MTU request.
- **Threading**: all socket writes go through a per-connection writer thread, so
  the UI thread never touches the network (`NetworkOnMainThreadException` was hit
  and fixed during testing).

## Security boundary (important)

`NativeMesh` is a **dumb byte pipe**. It never derives keys, never decrypts and
never inspects payloads. In production the `payload` must be the output of
`AfriChatP2P.seal(...)` (WebCrypto) or `Crypto.kt`, and `MeshBridge` passes those
opaque bytes through unchanged.

The on-device screen sends **plain text** so framing, dedup and queueing can be
exercised without a second app. It is labelled in the UI as a transport test and
is **not a private messenger**.

## Testing it yourself

```powershell
# build + install
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
cd android
.\gradlew.bat assembleDebug
adb -s <serial> install -r app\build\outputs\apk\debug\app-debug.apk
adb -s <serial> shell am start -n com.afritech/.MainActivity

# PC peer on the same machine (port forward phone 127.0.0.1:8988 -> PC)
adb -s <serial> reverse tcp:8988 tcp:8988
node ..\tools\peer-test.js 8988
```

Then in the app: tap **TCP** (host `127.0.0.1`, port `8988`), then **Send**.
`adb logcat -s AfriMesh:V` shows `TX`/`RX`/`DUP` lines with frame ids and byte
counts. `tools/peer-server.js` is an interactive version (`dup` re-sends the last
frame to test dedup).

For a two-phone test: install the same APK on both, enable Wi-Fi + Bluetooth on
both, tap **Discover**, select the peer and **Connect**. On a Wi-Fi Direct link the
group owner starts the listener automatically and the client dials it.

## Build toolchain

Gradle 9.9.3, AGP 9.5.3 with built-in Kotlin, compileSdk/targetSdk 37, minSdk 26,
JDK 25 from Android Studio's JBR, SDK platform `android-37.0`, build-tools 36.0.0.
`local.properties` (gitignored) points at the SDK; `gradle.properties` points
Gradle at the bundled JDK, so no separate JDK install is required. AGP 9.x
compiles Kotlin itself — there is no separate Kotlin plugin.

## What is still missing

1. **Two-device proof** for Wi-Fi Direct and BLE (implemented, unverified).
2. **Multi-hop relay / TTL / gossip** — currently only direct links plus the
   outbox; no forwarding between peers.
3. **Re-sync of history** beyond the pending outbox (no want/have exchange).
4. **Native E2E seal/open** in `Crypto.kt` matching the web wire format; today the
   native path carries opaque bytes and the real crypto lives in the JS layer.
5. **Background operation** (foreground service), Room/SQLite persistence and
   battery/permission UX.
6. **Identity + safety-number verification** UI.

## Bottom line

The transport now **sends, receives, deduplicates and queues frames on a real
device**, verified against a PC peer. The app is a **working transport test
harness**, not yet a private messenger and not yet a proven multi-device mesh —
Wi-Fi Direct and BLE still need a second phone, and encryption stays in the E2E
layer.

## Files present

`settings.gradle.kts`, `build.gradle.kts`, `app/build.gradle.kts`,
`gradle.properties`, Gradle 9.9.3 wrapper (`gradlew`, `gradlew.bat`,
`gradle/wrapper/*`), `app/src/main/AndroidManifest.xml`, and
`app/src/main/java/com/afritech/{MainActivity,Mesh,MeshBridge,Wire,MeshStore,Crypto}.kt`.
Test peers live in `../tools/peer-test.js` and `../tools/peer-server.js`.

## Capacitor reuse path

See ../CAPACITOR.md + ../capacitor.config.json (web reuse + native mesh plugin).
The plugin itself is not built or tested.

## Version

versionName/versionCode aligned to app 0.7.0 / build 007.
