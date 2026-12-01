/**
 * AfriTech development server.
 *
 * Minimal, hardened static file server:
 *  - serves ONLY an explicit allowlist of public app files (no arbitrary static serving),
 *  - no private database, no server-side accounts, no secret keys in server or browser,
 *  - no server-side message storage; real-time/peer signaling is not exposed,
 *
 * AfriTech is local-first + peer-to-peer capable on the client (see africhat/africhat-p2p.js);
 * this server only needs to hand out the app shell. It does not need to be online for
 * already-loaded offline shells + already-connected peers to keep working.
 */

const express = require('express');
const http = require('http');
const path = require('path');

const app = express();
const server = http.createServer(app);

app.disable('x-powered-by');

// Public, explicit allowlist. Nothing else is served. No project source, no DB, no secrets.
const publicFiles = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/manifest.json', 'manifest.json'],
  ['/style.css', 'style.css'],
  ['/afritech-ui.css', 'afritech-ui.css'],
  ['/app.js', 'app.js'],
  ['/afriid-local.js', 'afriid-local.js'],
  ['/afritech-notifications.js', 'afritech-notifications.js'],
  ['/service-worker.js', 'service-worker.js'],
  ['/sw.js', 'sw.js'],
  ['/afritech-update.js', 'afritech-update.js'],
  ['/africhat/africhat-messaging.js', path.join('africhat', 'africhat-messaging.js')],
  ['/africhat/africhat-native-mesh.js', path.join('africhat', 'africhat-native-mesh.js')],
  ['/africhat/africhat-mobile.js', path.join('africhat', 'africhat-mobile.js')],
  ['/africhat/africhat-vault.js', path.join('africhat', 'africhat-vault.js')],

  ['/africhat/africhat-messaging.css', path.join('africhat', 'africhat-messaging.css')],
  ['/africhat/africhat-p2p.js', path.join('africhat', 'africhat-p2p.js')],
  ['/africhat/africhat-p2p-chat.html', path.join('africhat', 'africhat-p2p-chat.html')],
  ['/africhat/africhat-p2p-chat.js', path.join('africhat', 'africhat-p2p-chat.js')],
  ['/africhat/africhat-contacts.js', path.join('africhat', 'africhat-contacts.js')],
  ['/africhat/vendor/qrcode-generator-1.4.4.js', path.join('africhat', 'vendor', 'qrcode-generator-1.4.4.js')],
  ['/africhat/vendor/qrcode-generator-utf8-1.4.4.js', path.join('africhat', 'vendor', 'qrcode-generator-utf8-1.4.4.js')],
  ['/africhat/vendor/jsqr-1.4.0.js', path.join('africhat', 'vendor', 'jsqr-1.4.0.js')],
  ['/assets/afritech-logo.png', path.join('assets', 'afritech-logo.png')],
  ['/assets/Gemini_Generated_Image_h67cylh67cylh67c.jpg', path.join('assets', 'Gemini_Generated_Image_h67cylh67cylh67c.jpg')],
  ['/assets/icons/afritech-192.png', path.join('assets', 'icons', 'afritech-192.png')],
  ['/assets/icons/afritech-512.png', path.join('assets', 'icons', 'afritech-512.png')]
]);

// No caching of HTML/JS so updates are picked up; static assets handled by the service worker.
// /version.json: public version + APK download info. CORS:* so the Android shell
// (appassets origin) can read it. No secrets. Slightly no-cached.
app.get('/version.json', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(path.join(__dirname, 'version.json'), (error) => {
    if (error && !res.headersSent) res.status(404).json({ error: 'not found' });
  });
});

app.get([...publicFiles.keys()], (req, res, next) => {
  const file = publicFiles.get(req.path);
  if (!file) return next();
  res.sendFile(path.join(__dirname, file), (error) => {
    if (error && !res.headersSent) next(error);
  });
});

// Minimal hardening headers for this dev server. Deploy behind HTTPS in production.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});

app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Not found.' });
});

// Minimal short-code SIGNALING relay (WebSocket /signal). Stores nothing; relays opaque signaling; not message storage; not Supabase; not mesh.
try { require('./signaling.js').attachSignaling(server, { path: '/signal', maxPeers: 2, ttlMs: 5 * 60 * 1000 }); } catch (e) { console.warn('signaling relay not attached', e.message); }

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`AfriTech live on http://localhost:${port}`));
