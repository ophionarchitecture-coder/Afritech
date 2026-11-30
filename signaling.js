/* ============================================================================
   Minimal WebRTC SIGNALING RELAY (short-code) — NOT Supabase, NOT message storage
   ----------------------------------------------------------------------------
   HONEST SCOPE. A tiny rendezvous so two peers can exchange WebRTC
   offer/answer + ICE using a SHORT CODE instead of copy-pasting a huge blob.

   - Relays OPAQUE payloads between up to 2 peers in a room code. It does NOT
     read, parse, store, persist, log, or relay chat messages. Only signaling.
   - No accounts, no Supabase, no database. In-memory only; rooms auto-expire
     (TTL) + are removed when empty. NOT mesh; NOT trusted identity; NOT a TURN
     relay. Message delivery itself remains P2P (WebRTC); if P2P can't connect
     (e.g. symmetric NAT), you still need a TURN relay for media/data.
   - Needs a REACHABLE relay + connectivity. NOT offline + NOT serverless.
     Offline + no relay => fall back to manual/QR signaling (web) or native
     Wi-Fi Direct/BLE (native app). NOT a guarantee.
   - Security: relay can't read E2E ciphertext; but it sees who-connects-to-whom
     + timing (metadata). TLS recommended. No anonymity. NOT audited. Participant
     authorization / anti-spam are caller responsibilities.
   ========================================================================== */

const { WebSocketServer } = require('ws');

function generateShortCode(len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
  let s = '';
  const bytes = require('crypto').randomBytes(len);
  for (let i = 0; i < len; i++) s += alphabet[bytes[i] % alphabet.length];
  return s;
}

/**
 * Attach a signaling WebSocket relay to an http.Server.
 * @param {object} server http.Server
 * @param {object} opts { path='/signal', maxPeers=2, ttlMs=300000 }
 */
function attachSignaling(server, opts = {}) {
  const path = opts.path || '/signal';
  const maxPeers = opts.maxPeers || 2;          // 1:1 signaling
  const ttlMs = opts.ttlMs != null ? opts.ttlMs : 5 * 60 * 1000;
  const wss = new WebSocketServer({ server, path });
  const rooms = new Map(); // code -> Set<WebSocket>. NOTHING else stored.

  wss.on('connection', (ws, req) => {
    let code = '';
    try { code = (new URL(req.url, 'http://localhost').searchParams.get('code') || '').toUpperCase().slice(0, 16); } catch (e) { /* */ }
    if (!code) { try { ws.close(4000, 'code required'); } catch (e) {} return; }

    let room = rooms.get(code);
    if (!room) { room = new Set(); rooms.set(code, room); }
    if (room.size >= maxPeers) { try { ws.close(4001, 'room full'); } catch (e) {} return; }

    room.add(ws);
    const timer = setTimeout(() => { try { ws.close(4002, 'expired'); } catch (e) {} }, ttlMs);
    ws._sigTimer = timer;

    // Relay opaque message to OTHER peers in the same room. Not read/stored.
    ws.on('message', (data) => {
      const s = data.toString(); // NOT parsed; NOT persisted
      for (const peer of room) { if (peer !== ws && peer.readyState === 1) { try { peer.send(s); } catch (e) {} } }
    });

    ws.on('close', () => { clearTimeout(timer); room.delete(ws); if (!room.size) rooms.delete(code); });
    ws.on('error', () => { /* */ });
  });

  return { wss, rooms, generateShortCode };
}

module.exports = { attachSignaling, generateShortCode };
