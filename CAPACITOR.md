# Native Android via Capacitor (reuse my tested web app) — HONEST SKELETON

**Not built / not tested. No Supabase. No secrets.** Real, but requires Android SDK + device + time; I cannot compile/test here. Two honest paths; **native is NOT automatic.**

## Path B: Capacitor-wrapped web app + native mesh plugin (least rewriting)

Capacitor runs my local-first app inside a native WebView. But **a WebView is NOT the same as native offline + mesh.** You still need native plugins for Wi-Fi Direct + BLE + Nearby + background + keystore + offline DB. 

```bash
npm i @capacitor/core @capacitor/android @capacitor/cli
npx cap init AfriTech com.afritech
npx cap add android
npm run build            # produce web shell (already static)
npx cap copy android
npx cap open android     # needs Android SDK + device/emulator
```

`capacitor.config.json` (included) points `webDir` at a staged app shell. Build `_site`-style output excluding server/source/secrets. 

**Reuse my tested web core** (`africhat-p2p.js`, `afriid-local.js`) in the WebView; add a **native mesh plugin** exposing Wi-Fi Direct + BLE + Nearby + E2E + keystore to JS. WebView + no Supabase. But **secure context + `crypto.subtle` in WebView + `IndexedDB` + service worker behavior differ; verify.** Not claimed working.

## Path A: pure native Kotlin

See `android/`. Reuse my **wire format + crypto interop** (canonical, `aadFor`, grow-only-set CRDT, envelope, contact v2, safety number; ECDH P-256 + AES-GCM-256 + AAD). Android Keystore. **Not built/tested.**

## Honest limits (same as web + native)

No guaranteed delivery; not anonymous; metadata visible; no forward secrecy in my web core; key backup/revocation; anti-spam; permission UX; **not audited**. No Supabase. **No claim of working Wi-Fi Direct + BLE mesh here.**
