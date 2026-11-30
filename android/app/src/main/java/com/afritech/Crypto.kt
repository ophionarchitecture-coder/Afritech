package com.afritech

// NOT BUILT / NOT TESTED. Honest interop notes; implement + verify on device.
//
// Interop with my tested web core (africhat-p2p.js):
//   - Identity: ECDH P-256 keypair. Web uses JWK (public shareable). Android: use Android
//     Keystore (KeyStore.getInstance("AndroidKeyStore")) for private; export public in JWK
//     form for safety-number + P2P key exchange. NOT extractable private.
//   - E2E: ECDH P-256 -> shared secret -> AES-GCM-256; 12-byte IV; 128-bit tag; SAME AAD
//     string as web `aadFor` (canonical JSON: v,id,kind,conversation_id,sender,recipient,
//     created_at). Use javax.crypto.Cipher "AES/GCM/NoPadding". NO forward secrecy in my
//     web core; add ratcheting separately if needed. NOT audited.
//   - Canonical + safety number MUST match web `canonical` + `safetyNumber` exactly for
//     cross-platform verification. SHA-256.
//   - Contact card v2 + signaling envelope shapes MUST match web (see android/README.md).
//
// This file intentionally has no working crypto yet.

object Crypto {
    const val KEYSTORE = "AndroidKeyStore"
    // TODO: generate EC P-256 in Android Keystore; export public JWK; derive AES-GCM; AAD; canonical; safety number.
}
