# Deploy + keep updating (no Supabase)

AfriTech is **local-first + offline + peer-to-peer, no Supabase, no central message store, no secrets**. You only need to serve the **app shell** over **HTTPS** (a secure context for Web Crypto / WebRTC / PWA / camera). There is **no database to provision** and **no key to set**. Continuous deployment = push to your repo; the platform rebuilds + redeploys. **Users' data stays on their devices; redeploys don't touch it; P2P isn't auto-synced.**

## Recommended: Render (preserves the hardened allowlist server)

Render runs my minimal Node server (`server.js`), which serves **only an explicit allowlist** and stores nothing.

1. Make it a git repo + push to GitHub/GitLab (see below). `node_modules` is ignored.
2. **Render → New → Web Service** (or "New → Blueprint" to use `render.yaml`).
3. `buildCommand: npm install`, `startCommand: npm start` (`node server.js`), no env vars. Render provides **HTTPS** + `PORT`; `server.listen(process.env.PORT || 3000)` binds all interfaces. No Supabase, no secrets.
4. Every `git push` → auto redeploy. Open `https://<your-app>.onrender.com`. P2P page: `/africhat/africhat-p2p-chat.html`.

> Free tier cold-starts; not for production mesh. Not tested against a live Render account here.

## Vercel (honest caveat)

Vercel works, but **by default it would serve every file in the output directory** — my **allowlist wouldn't apply**. Two safe ways:

- **(a) Run my Node server on Vercel** as a serverless/Node app (not static). Then my allowlist + 404 apply. (Not validated here.)
- **(b) Pure static**, but you **must** move only the public app shell into a `public/` output dir and **exclude `server.js`, `readme`, `test/`, `android/`, `*.sql`, `package*.json`, source, `.git`, any secrets**, and not rely on my allowlist. `vercel.json` (headers) is included; `framework: null`. **Never** serve `.env`/keys. (I did not restructure into `public/` or verify; recommend Render instead.)

## No Supabase

Nothing external. No publishable/secret key. No `supabase-config`. No DB env. AfriID + AfriChat are local-first + P2P. **Do not** add any secret key to the client or repo. Per-device keys live in users' browsers, not your host.

## Keep updating it (service worker + cache)

My `service-worker.js` uses `skipWaiting` + `clients.claim`, removes old caches, and now uses **network-first + cache fallback** for app shell + pages, so online users pick up redeploys; offline still works. For guaranteed updates on tricky clients:

- **Bump `CACHE_NAME`** in `service-worker.js` each release (e.g. `afritech-shell-vN → vN+1`), commit + push.
- Or rely on network-first + `register(...).then(r => r.update())`. Reload once after a redeploy.
- Keep `service-worker.js` itself **byte-changing** on updates if you want browsers to re-install it; network-first reduces stale shell risk.
- **User data + identity keys are unaffected by redeploy**; no migration; no global registry. No key backup.

## Git + CI notes

- `git init; git add .; git commit -m ...; git remote add origin ...; git push`. `.gitignore` excludes `node_modules`, secrets, build output, Android build artifacts.
- `npm test` (`node --test`, 14 tests) can run in CI before deploy.
- Windows PowerShell 5.1: `;` not `&&`. `npm install; npm start`.
- HTTPS is provided by the platform; don't serve plain HTTP for real users.

## Honest limits

Deploying doesn't make it production-grade mesh, audited, E2E-by-default on any path, offline-across-distance, or globally-unique-identity. See `readme.txt`. Native Android mesh is a separate skeleton (`android/`), not built.


## Multi-device updates: Render (web) + Android APK

**One source of truth for versions.** Keep these in sync on every release:

- `android/app/build.gradle.kts` — `versionCode` (int, **+1 every release**) + `versionName`.
- repo-root `version.json` (also served on Render at `/version.json`) — `versionCode` + `versionName` + `apkUrl`.
- **Bump `versionCode` AND `versionName` every release.** (Gradle also allows `-PversionCode=.. -PversionName=..` / `APP_VERSION_CODE` / `APP_VERSION_NAME`; CI does not auto-commit a bump.)

**Render.** Push to `main`; Render redeploys. `server.js` serves `/version.json` with `Access-Control-Allow-Origin: *` + `no-cache`. Users' on-device data is untouched by redeploys.

**Android APK — GitHub Actions.** `.github/workflows/build-apk.yml` runs on pushes to `main` (+ manual), `assembleRelease`, and publishes `AfriTech.apk` to **GitHub Releases** at a stable latest-download URL:

`https://github.com/<owner>/<repo>/releases/latest/download/AfriTech.apk`

**Consistent signing (no wiping data).** A keystore is **never committed**. Set repo secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. `keytool -genkeypair -v -keystore release.keystore -alias afritech -keyalg RSA -keysize 2048 -validity 10000`. The SAME key signs **debug + release**, so installing a **newer** APK **upgrades in place** and **preserves app data** (`africhat_vault_v1` IndexedDB: AfriID, ECDH P-256 keys, contacts, message history). **If you lose the keystore you cannot upgrade in place** (users must uninstall → data lost). Without the secrets CI builds **unsigned** (not installable). `android/keystore.properties` (gitignored) works locally. NOT verified against a live GitHub Actions run here.

**Online update check (non-blocking).** `afritech-update.js` (Settings → *App updates* + More → *Check for updates*) reads the installed version from `window.NativeMesh.appVersion()` and compares it to `version.json` on Render (`/version.json`, default base `https://afritech-rcno.onrender.com`, override via `meta[name=afritech-update-url]` / `window.AFRITECH_UPDATE_URL`; `?ts=` cache-bust, `cache:no-store`, 5s timeout). **Fails silently offline / on any error.** If published `versionCode` is **strictly greater**, it shows a small banner + **Download latest APK** opening `apkUrl`. **No-op for plain web users.** Requires the Render host to allow CORS for `/version.json`. NOT verified against a live Render + device install here.