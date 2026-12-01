#!/usr/bin/env node
"use strict";

/*
 * AfriTech interactive E2E peer.
 *
 * Speaks the same framing + crypto as the Android WebView AfriChat app:
 *   4-byte big-endian length | JSON {v,id,kind,payload(base64),ts}
 *   ECDH P-256 handshake, then AES-GCM-256 envelopes (AAD bound).
 *
 * Usage:
 *   node tools/peer-server.js [port]
 *   adb reverse tcp:8988 tcp:8988     # phone 127.0.0.1:8988 -> this server
 *
 * Type a line to send it as an encrypted message to every connected phone.
 * `dup` re-sends the last frame with the SAME id (tests duplicate suppression).
 * `quit` exits.
 */

const net = require("net");
const { E2EPeer, randomUUID } = require("./e2e-peer");

const PORT = Number(process.env.PORT || process.argv[2] || 8988);
const peers = new Set();
let last = null;

const server = net.createServer(async (socket) => {
  console.log(`E2E CONNECTED ${socket.remoteAddress}:${socket.remotePort}`);
  socket.setNoDelay(true);

  let peer;
  try {
    peer = await E2EPeer.create(socket, {
      name: "PC peer",
      log: line => console.log(line),
      onReady: () => {
        peers.add(peer);
        console.log(`E2E PEER READY (${peers.size} connected)`);
      },
      onMessage: ({ message }) => {
        console.log(
          `E2E RX id=${String(message.id).slice(0, 8)} from=${message.sender || "?"} "${message.body}"`
        );
      }
    });
  } catch (e) {
    console.log("E2E PEER ERROR " + e.message);
    socket.destroy();
    return;
  }

  socket.on("close", () => {
    peers.delete(peer);
    console.log(`E2E DISCONNECTED (${peers.size} remaining)`);
  });
  socket.on("error", (e) => console.log("E2E SOCKET ERROR " + e.message));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`PC E2E peer listening on 0.0.0.0:${PORT}`);
  console.log("type a line to send an encrypted message; 'dup' resends the last id; 'quit' exits");
});

async function broadcast(text) {
  if (!peers.size) {
    console.log("no ready peer");
    return;
  }
  const message = {
    v: 1,
    id: randomUUID(),
    kind: "text",
    conversation_id: "direct:native:pc",
    sender: "pc-peer",
    recipient: null,
    created_at: new Date().toISOString(),
    body: text
  };
  const frameId = randomUUID();
  for (const peer of peers) {
    try {
      await peer.sendMessage(message, frameId);
    } catch (e) {
      console.log("send failed: " + e.message);
    }
  }
  last = { message, frameId };
  console.log(`E2E TX id=${message.id.slice(0, 8)} "${text}"`);
}

const readline = require("readline");
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.on("line", async (line) => {
  const text = line.trim();
  if (!text) return;
  if (text === "quit") {
    server.close();
    process.exit(0);
  }
  if (text === "dup") {
    if (!last) {
      console.log("nothing to duplicate yet");
      return;
    }
    for (const peer of peers) {
      try {
        await peer.sendMessage(last.message, last.frameId);
      } catch (e) {
        console.log("dup failed: " + e.message);
      }
    }
    console.log(`E2E DUP SENT id=${last.message.id.slice(0, 8)}`);
    return;
  }
  await broadcast(text);
});
