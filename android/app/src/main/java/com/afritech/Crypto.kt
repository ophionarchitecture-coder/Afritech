package com.afritech

/* ============================================================================
   Crypto — native E2E interop notes + Android Keystore skeleton
   ----------------------------------------------------------------------------
   HONEST: NOT built / NOT tested. 

   To bridge to my TESTED web E2E layer, PREFER keeping crypto in JS
   `window.AfriChatP2P` (WebCrypto) in a Capacitor WebView. Use native ONLY if
   pure-native, and you MUST match my web interop EXACTLY (verify with tests):

     - Key: ECDH P-256. Web shares PUBLIC key as JWK. Android Keystore
       (KeyStore.getInstance("AndroidKeyStore")) for private; export public
       as JWK for safety-number + key exchange. Private NOT extractable.
     - E2E: ECDH P-256 -> shared secret -> AES-GCM-256; 12-byte random IV;
       128-bit tag; AAD = my `aadFor(msg)` CANONICAL STRING
       (`{v,id,kind,conversation_id,sender,recipient,created_at}` sorted-key
       JSON). javax.crypto.Cipher "AES/GCM/NoPadding". NO forward secrecy in
       web core; add ratcheting separately. NOT audited.
     - canonical JSON sorted keys EXACTLY like web `canonical`.
     - safety number EXACTLY like web `safetyNumber` (SHA-256 over
       `canonical(a)+'|'+canonical(b)` sorted; grouped hex). Verify cross-
       platform with shared test vectors. NOT a guarantee.
     - Native transport carries ciphertext; never plaintext. No keys server.
   ========================================================================== */

object Crypto {
    const val KEYSTORE = "AndroidKeyStore"
    const val KEY_ALIAS = "afritech-afriid-ecdh-p256"
    // TODO: generate EC P-256 in Android Keystore; export public JWK; ECDH derive;
    //       AES-GCM seal/open with AAD; canonical; safety number; shared test vectors.
    //       (No working crypto here; PREFER JS WebCrypto via Capacitor bridge.)
}
