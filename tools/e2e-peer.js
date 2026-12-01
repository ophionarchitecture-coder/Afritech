"use strict";

/*
 * Shared E2E peer for the AfriTech native transport tests.
 *
 * Speaks the exact framing + crypto the Android WebView uses:
 *   TCP frame: 4-byte big-endian length | UTF-8 JSON {v,id,kind,payload,ts}
 *   payload  : base64 of the UTF-8 envelope JSON
 *   envelope : { __p2p: "msg", message: <sealed>, hops: 8 }
 *   handshake: kind "hello" / "hello-ack", body { v, pub: <ECDH JWK>, name }
 *   crypto   : ECDH P-256 -> AES-GCM-256 with AAD = canonical(aadFor(message))
 *
 * This mirrors africhat/africhat-p2p.js (canonical, aadFor, seal/open) and
 * africhat/africhat-native-mesh.js. Keep them in sync.
 *
 * The native transport never sees plaintext: only the sealed envelope crosses
 * the socket.
 */

const { webcrypto, randomUUID } = require("crypto");
const subtle = webcrypto.subtle;

const VERSION = 1;
const MAX_FRAME = 1 << 20;
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const AES = { name: "AES-GCM", length: 256 };

/* ------------------------------ helpers ------------------------------ */

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
}

function aadFor(m) {
  return canonical({
    v: m.v || VERSION,
    id: m.id,
    kind: m.kind || "text",
    conversation_id: m.conversation_id || null,
    sender: m.sender || null,
    recipient: m.recipient || null,
    created_at: m.created_at || null
  });
}

function b64encode(bytes) {
  return Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64");
}

function b64decode(str) {
  return new Uint8Array(Buffer.from(String(str || ""), "base64"));
}

function encodeFrame(frame) {
  const body = Buffer.from(JSON.stringify(frame), "utf8");
  if (body.length <= 0 || body.length > MAX_FRAME) throw new Error("bad frame size " + body.length);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

function nativeFrame(kind, text, id) {
  return {
    v: VERSION,
    id: id || randomUUID(),
    kind,
    payload: Buffer.from(text, "utf8").toString("base64"),
    ts: Date.now()
  };
}

/* ------------------------------- crypto ------------------------------ */

async function seal(key, message) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: Buffer.from(aadFor(message), "utf8"), tagLength: 128 },
    key,
    Buffer.from(String(message.body == null ? "" : message.body), "utf8")
  );
  const out = Object.assign({}, message, {
    enc: { alg: "AES-GCM-256", iv: b64encode(iv), ciphertext: b64encode(new Uint8Array(ct)) }
  });
  delete out.body;
  return out;
}

async function open(key, message) {
  if (!message.enc) return message;
  const pt = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: b64decode(message.enc.iv),
      additionalData: Buffer.from(aadFor(message), "utf8"),
      tagLength: 128
    },
    key,
    b64decode(message.enc.ciphertext)
  );
  const copy = Object.assign({}, message, { body: Buffer.from(pt).toString("utf8") });
  delete copy.enc;
  return copy;
}

/* ------------------------------ transport ---------------------------- */

class FrameReader {
  constructor(onFrame) {
    this.buffer = Buffer.alloc(0);
    this.onFrame = onFrame;
  }

  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0);
      if (length <= 0 || length > MAX_FRAME) {
        throw new Error("bad frame length " + length);
      }
      if (this.buffer.length < 4 + length) return;
      const body = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      let frame;
      try {
        frame = JSON.parse(body.toString("utf8"));
      } catch (e) {
        this.onFrame(null, e);
        continue;
      }
      this.onFrame(frame, null);
    }
  }
}

class E2EPeer {
  static async create(socket, options) {
    const peer = new E2EPeer(socket, options || {});
    await peer.init();
    return peer;
  }

  constructor(socket, options) {
    this.socket = socket;
    this.options = options;
    this.name = options.name || "PC peer";
    this.remote = `${socket.remoteAddress}:${socket.remotePort}`;
    this.key = null;
    this.ready = false;
    this.acked = false;
    this.seen = new Set();
    this.started = false;
    this.buffered = [];
    this.reader = new FrameReader((frame, error) => this.onFrame(frame, error));
    socket.on("data", chunk => {
      // The phone greets us immediately after connecting, often before the
      // ECDH key pair exists. Buffer raw bytes until init() completes.
      if (!this.started) {
        this.buffered.push(chunk);
        return;
      }
      try {
        this.reader.push(chunk);
      } catch (e) {
        this.log(`E2E FRAME ERROR ${e.message}`);
        socket.destroy();
      }
    });
  }

  async init() {
    this.pair = await subtle.generateKey(ECDH, true, ["deriveKey", "deriveBits"]);
    this.pubJwk = await subtle.exportKey("jwk", this.pair.publicKey);
    this.started = true;
    for (const chunk of this.buffered) {
      try {
        this.reader.push(chunk);
      } catch (e) {
        this.log(`E2E FRAME ERROR ${e.message}`);
        this.socket.destroy();
        break;
      }
    }
    this.buffered.length = 0;
  }

  log(line) {
    if (this.options.log) this.options.log(line);
    else console.log(line);
  }

  sendHello(kind) {
    const payload = JSON.stringify({ v: VERSION, pub: this.pubJwk, name: this.name });
    this.socket.write(encodeFrame(nativeFrame(kind || "hello", payload)));
  }

  async onFrame(frame, error) {
    if (error || !frame) {
      this.log(`E2E BAD FRAME ${error ? error.message : "empty"}`);
      return;
    }
    const text = Buffer.from(frame.payload || "", "base64").toString("utf8");
    let body;
    try {
      body = JSON.parse(text);
    } catch (e) {
      this.log("E2E BAD JSON " + e.message);
      return;
    }

    if (frame.kind === "hello" || frame.kind === "hello-ack") {
      await this.onHello(body, frame.kind);
      return;
    }

    if (!this.key) {
      this.log("E2E MSG BEFORE HANDSHAKE (dropped)");
      return;
    }
    const envelope = body;
    const message = envelope && envelope.message ? envelope.message : envelope;
    if (!message || !message.id) return;
    if (this.seen.has(message.id)) {
      this.log(`E2E DUP (ignored) id=${String(message.id).slice(0, 8)}`);
      return;
    }
    this.seen.add(message.id);

    const plaintext = await open(this.key, message);
    const wire = JSON.stringify(envelope);
    if (plaintext.body && wire.includes(plaintext.body)) {
      this.log("E2E WARN plaintext visible on wire");
    } else {
      this.log("E2E CIPHERTEXT OK");
    }
    this.log(`E2E RX id=${String(message.id).slice(0, 8)} "${plaintext.body}"`);
    if (this.options.onMessage) {
      await this.options.onMessage({ message: plaintext, envelope, rawText: text, frame });
    }
  }

  async onHello(body, kind) {
    if (!body || !body.pub) return;
    this.log(`E2E RX ${kind.toUpperCase()}`);
    try {
      const peerPub = await subtle.importKey("jwk", body.pub, ECDH, false, []);
      this.key = await subtle.deriveKey(
        { name: "ECDH", public: peerPub },
        this.pair.privateKey,
        AES,
        false,
        ["encrypt", "decrypt"]
      );
    } catch (e) {
      this.log("E2E HANDSHAKE FAILED " + e.message);
      return;
    }
    if (kind === "hello" && !this.acked) {
      this.acked = true;
      this.sendHello("hello-ack");
    }
    if (!this.ready) {
      this.ready = true;
      this.log("E2E HANDSHAKE OK");
      if (this.options.onReady) await this.options.onReady(this);
    }
  }

  /** Seal + send one message. Reuse `frameId` to exercise duplicate suppression. */
  async sendMessage(message, frameId) {
    if (!this.key) throw new Error("handshake not complete");
    const sealed = await seal(this.key, message);
    const envelope = { __p2p: "msg", message: sealed, hops: 8 };
    this.socket.write(encodeFrame(nativeFrame("msg", JSON.stringify(envelope), frameId)));
    return sealed;
  }
}

module.exports = {
  E2EPeer,
  FrameReader,
  canonical,
  aadFor,
  seal,
  open,
  b64encode,
  b64decode,
  encodeFrame,
  nativeFrame,
  randomUUID,
  VERSION
};
