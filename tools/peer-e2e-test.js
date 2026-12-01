#!/usr/bin/env node
"use strict";

/*
 * Automated E2E peer test for the Android WebView AfriChat app.
 *
 *   1. listen on 8988 (pair with: adb reverse tcp:8988 tcp:8988)
 *   2. accept the phone's TCP connection
 *   3. complete the ECDH P-256 handshake over native "hello" frames
 *   4. decrypt the phone's sealed message and print the plaintext
 *   5. reply with a sealed message, then re-send the SAME frame id to exercise
 *      native duplicate suppression
 *
 * Markers: E2E LISTEN / CONNECTED / HANDSHAKE OK / RX / TX REPLY / DUP SENT /
 * CIPHERTEXT OK / PASS.
 *
 * The phone sends a message when you open AfriChat -> tap the nearby native
 * peer -> type -> Send.
 */

const net = require("net");
const { E2EPeer, randomUUID } = require("./e2e-peer");

const PORT = Number(process.env.PORT || process.argv[2] || 8988);
let finished = false;

function finish(code, marker) {
  if (finished) return;
  finished = true;
  console.log(marker);
  setTimeout(() => process.exit(code), 250);
}

const server = net.createServer(async (socket) => {
  console.log("E2E CONNECTED");
  socket.setNoDelay(true);

  let peer;
  try {
    peer = await E2EPeer.create(socket, {
      name: "PC peer",
      log: line => console.log(line),
      onReady: () => console.log("E2E READY"),
      onMessage: async ({ message }) => {
        const body = String(message.body || "");
        console.log(`E2E RX PLAINTEXT id=${String(message.id).slice(0, 8)} "${body}"`);

        const reply = {
          v: 1,
          id: randomUUID(),
          kind: "text",
          conversation_id: message.conversation_id || null,
          sender: "pc-peer",
          recipient: message.sender || null,
          created_at: new Date().toISOString(),
          body: `E2E reply from PC peer: ${body}`
        };

        const frameId = randomUUID();
        await peer.sendMessage(reply, frameId);
        console.log(`E2E TX REPLY id=${reply.id.slice(0, 8)}`);
        await peer.sendMessage(reply, frameId);
        console.log(`E2E DUP SENT id=${reply.id.slice(0, 8)}`);

        setTimeout(() => finish(0, "E2E PASS"), 4000);
      }
    });
  } catch (e) {
    console.log("E2E PEER ERROR " + e.message);
    socket.destroy();
    return;
  }

  socket.on("close", () => {
    console.log("E2E DISCONNECTED");
    if (!finished) finish(2, "E2E FAIL disconnected");
  });
  socket.on("error", (e) => console.log("E2E SOCKET ERROR " + e.message));
  void peer;
});

server.on("error", (e) => {
  console.log("E2E LISTEN ERROR " + e.message);
  process.exit(1);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`E2E LISTEN ${PORT}`);
});

setTimeout(() => {
  if (!finished) finish(2, "E2E TIMEOUT");
}, 180000);
