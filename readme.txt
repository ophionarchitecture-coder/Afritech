AFRITECH - BUILD 007  ·  LOCAL-FIRST · OFFLINE · PEER-TO-PEER · NO SUPABASE

WHAT THIS IS
AfriTech — "One Africa. Endless Possibilities." A local-first, installable PWA prototype of an African digital ecosystem.
Working today: AfriID (LOCAL-FIRST offline identity) + AfriChat (local-first + OFFLINE + PEER-TO-PEER messaging, end-to-end encrypted) + QR contacts. Everything else is an honestly-labeled "coming soon" preview.
NO Supabase. NO central server for identity/messages. NO account service. NOT a launched product. NOT independently audited.

REMOVED
- Supabase entirely: no supabase-js, no supabase-config.js, no supabase-profiles.sql, no Supabase Auth, no Supabase database/realtime, no publishable key, no RLS-on-Supabase. No external account service.
- Server-side accounts + DB + weak legacy auth (earlier SQLite/OTP/bcrypt/nodemailer/Supabase server routes) + auth-routes.js.
- Unconditional spoken greeting; dead code; stale contradictory copy.

RUN LOCALLY
1. Terminal in project folder. 2. node server.js  (or: npm install; npm start  — ';' not '&&' on Windows PowerShell 5.1; '&&' works in PowerShell 7+ / bash). 3. Open http://localhost:3000.
4. Minimal server ONLY serves an explicit allowlist of public app files; stores NOTHING; no DB; no accounts; no secrets. PORT env supported.
5. Tests: npm test (node --test). Pure P2P core + local identity helpers are unit-tested.

AFRIID — LOCAL-FIRST IDENTITY (afriid-local.js; window.AfriIDLocal)
- Identity = per-device ECDH P-256 keypair (Web Crypto) + stable random id, generated on first run, PERSISTED in this browser's IndexedDB. No email, no password, no server account, no email confirmation, no SMS/OAuth, no password reset, NO global username registry, NO legal-identity verification.
- KEY PERSISTENCE + RECOVERY: private key stored on-device (extractable only to persist, re-imported non-extractable for use). NO backup/recovery unless YOU export it; no server copy; protect the device. "Sign out" = hide; "Reset/forget" = IRREVERSIBLE local delete of key + profile.
- PROFILE (display name, username, optional country/language, optional private DOB) stored ONLY on device; NOT used for authorization. Username uniqueness is LOCAL only. Do not enter passport, national-ID, payment, or other sensitive info.
- PEER IDENTITY VERIFICATION: share only your PUBLIC key (QR contact card v2). SAFETY NUMBER (window.AfriChatP2P.safetyNumber / AfriIDLocal.safetyNumberFor): both peers compute the same value from both public keys; compare OUT-OF-BAND to detect machine-in-the-middle. Not a guarantee; verify through a trusted channel. Nothing stops a MITM at setup unless you verify keys.

AFRICHAT — LOCAL-FIRST + OFFLINE + P2P (africhat/africhat-messaging.js + africhat/africhat-p2p.js; window.AfriChatP2P)
- Local-first append-only message store (IndexedDB + memory fallback); source of truth on device; sync optional/background.
- STANDALONE OFFLINE P2P CHAT: /africhat/africhat-p2p-chat.html — no server/account; manual/QR signaling; E2E 1:1; local-first; offline once connected.
- MERGED CORE (window.AfriChatP2P): grow-only-set CRDT convergence; idempotent outbox; E2E; WebRTC; signaling; basic mesh; (see below).
- QR CONTACTS (africhat-contacts.js): local generation/scan/import; versioned card v2 = stable id + username + display name + optional public key; NO email/DOB/credentials; saved only on device; NOT verified identity or live connection; camera needs secure context + permission.

PEER-TO-PEER + OFFLINE CORE (window.AfriChatP2P)
- CRDT: immutable uniquely-identified messages; union by id; deterministic order; converges in any sync order. (Grow-only set; not a full CRDT framework.)
- OUTBOX: stable client id; at-least-once + receiver dedup => effectively-once; retry + exponential backoff; delivery states; crash recovery.
- END-TO-END ENCRYPTION: Web Crypto only; ECDH P-256 -> AES-GCM-256; 12-byte IV; 128-bit tag; AAD binds context; private non-extractable; plaintext never sent; tamper/wrong-key/AAD rejected. Unit-tested.
- WEBRTC: RTCDataChannel; ordered; same-device + same-LAN with NO internet; internet P2P via STUN; symmetric NATs may need TURN (ciphertext relay; not message storage; needs infrastructure).
- SHORT CODE instead of huge invite: window.AfriChatP2P.connectShortCode({wsUrl, code, initiator}) + makeShortCode(). Minimal WebSocket relay at /signal (signaling.js). Relay stores nothing, reads nothing, max 2 peers, TTL, not message storage, not Supabase, not mesh, not TURN. Messages stay P2P + E2E. Needs reachable relay + connectivity. NOT offline; NOT a guarantee. Manual/QR still available.
- HONEST: a web browser CANNOT do Wi-Fi Direct, BLE advertising, Android Nearby, or background P2P. Long WebRTC invites are inherent to web; short-code needs a relay. TRUE Wi-Fi Direct + BLE + native mesh needs a native app (android/ skeleton, not built/tested).
- SIGNALING: BroadcastChannel (same device) + manual/QR copy-paste offer/answer (offline; no server) + OPTIONAL minimal short-code relay.
- BASIC MESH: gossip-forward unseen ciphertext; dedup; TTL; store-and-forward; re-sync on (re)connect; relays can't read content.
- GRACEFUL DEGRADATION + OPTIONAL your-own fallback; fully offline when neither peer nor any other source is reachable.

HONEST LIMITS (NOT "all fixed"; NOT production mesh; NOT audited)
- NO guaranteed delivery across partitions. NOTHING works across distance with literally zero connectivity. P2P still needs a rendezvous for signaling + STUN/TURN for internet. Offline + no peer + no fallback = message waits in outbox.
- NO forward secrecy / no key ratcheting; no key rotation; no key revocation; no key backup/recovery; no safety-number verification UI shipped; no group encryption; no anti-spam/abuse/rate-limiting in the P2P layer; no participant authorization built in; no anonymity; no metadata protection.
- NO native mobile layer. Web CANNOT do BLE advertising, Wi-Fi Direct, Android Nearby, or background P2P when the page is closed. TRUE MOBILE MESH NEEDS A NATIVE ANDROID/iOS APP. See android/ (skeleton, NOT built/tested; not claimed working).
- NO global username registry / legal identity; local-only profiles; not verified.
- NOT independently audited; NOT proven by a live two-device browser test in this environment; newly written + unit-tested only. Do not claim E2E beyond the P2P path. Keep honest labeling.

SERVER
- Minimal hardened static allowlist; no DB; no accounts; no secrets; no server message storage; no Supabase; plus OPTIONAL minimal WebSocket /signal short-code rendezvous (in-memory, no storage, opaque, not message storage, not mesh, not TURN, max 2 peers, TTL, NOT offline). 404 otherwise. X-Content-Type-Options, Referrer-Policy, X-Frame-Options, no X-Powered-By. Deploy over HTTPS; don't use a generic static server from a directory with private data. AfriTech works once app shell is loaded + peers connected; nothing requires Supabase.

PWA
- Installable; offline app shell cached (versioned explicit list; NOT authenticated/API; local-first data separate); reduced-motion; dark/light/soft. HTTPS for install + service worker; localhost ok. No CDN. System fonts.
- QR libs bundled: qrcode-generator 1.4.4 (MIT) + jsQR 1.4.0 (Apache-2.0) + licenses. No third-party crypto (Web Crypto).

SECURITY POSTURE (honest)
- Everything on-device; no secrets in browser or server; no server to leak from; no Supabase keys. Source not served.
- NOT audited; no production guarantees; verify keys; protect device; no recovery; no abuse controls; HTTPS recommended; secure context for WebRTC camera/Web Crypto.
