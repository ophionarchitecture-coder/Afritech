# Android native mesh — HONEST SKELETON (NOT BUILT / NOT TESTED)

**Status: not implemented, not compiled, not tested.** Nothing here claims to work.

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

## Bottom line

A working native Android mesh is a **separate app + significant engineering**,
not a flag in this web prototype. This folder is a **design note, not code that
runs**. Build + test on real devices before claiming anything.

## SKELETON FILES NOW PRESENT (NOT built/tested)

settings.gradle.kts, build.gradle.kts, app/build.gradle.kts, app/src/main/AndroidManifest.xml, app/src/main/java/com/afritech/MainActivity.kt, Crypto.kt, Mesh.kt. Nothing compiles/runs here; deps/versions are TODOs; referenced resources are not all created; hardware permissions + runtime consent + actual transports NOT implemented.

## Capacitor reuse path
See ../CAPACITOR.md + ../capacitor.config.json (web reuse + native mesh plugin). Not built/tested.

## Version
versionName/versionCode aligned to app 0.7.0 / build 007. Not claiming a working native app.
