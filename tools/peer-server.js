#!/usr/bin/env node
"use strict";

/*
 * AfriTech PC peer — speaks the same transport framing as the Android app:
 *   4-byte big-endian length | UTF-8 JSON {v,id,kind,payload(base64),ts}
 *
 * Usage:
 *   node tools/peer-server.js [port]
 *   adb reverse tcp:8988 tcp:8988      # phone 127.0.0.1:8988 -> this server
 *
 * On each connection it sends one hello frame. Typed lines are broadcast to all
 * connected peers; the command `dup` re-sends the last frame with the SAME id
 * so duplicate suppression can be verified. `quit` exits.
 */

const net = require("net");
const crypto = require("crypto");
const readline = require("readline");

const PORT = Number(process.env.PORT || process.argv[2] || 8988);
const MAX_FRAME = 1 << 20;
const clients = new Set();
let lastMessage = null;

function encode(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

function makeMessage(text, id) {
  return {
    v: 1,
    id: id || crypto.randomUUID(),
    kind: "msg",
    payload: Buffer.from(text, "utf8").toString("base64"),
    ts: Date.now(),
  };
}

function send(socket, message) {
  socket.write(encode(message));
  lastMessage = message;
  const text = Buffer.from(message.payload || "", "base64").toString("utf8");
  console.log(`TX -> ${socket.remoteAddress}:${socket.remotePort} id=${message.id.slice(0, 8)} "${text}"`);
}

function broadcast(text) {
  if (clients.size === 0) {
    console.log("no connected peer");
    return;
  }
  for (const socket of clients) send(socket, makeMessage(text));
}

const server = net.createServer((socket) => {
  clients.add(socket);
  console.log(`peer connected ${socket.remoteAddress}:${socket.remotePort}`);
  let buffer = Buffer.alloc(0);

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32BE(0);
      if (length <= 0 || length > MAX_FRAME) {
        console.error(`bad frame length ${length}; closing`);
        socket.destroy();
        return;
      }
      if (buffer.length < 4 + length) break;
      const body = buffer.subarray(4, 4 + length);
      buffer = buffer.subarray(4 + length);
      try {
        const message = JSON.parse(body.toString("utf8"));
        const text = Buffer.from(message.payload || "", "base64").toString("utf8");
        console.log(
          `RX <- ${socket.remoteAddress} id=${String(message.id).slice(0, 8)} kind=${message.kind} "${text}"`
        );
      } catch (error) {
        console.error(`bad frame: ${error.message}`);
      }
    }
  });

  socket.on("close", () => {
    clients.delete(socket);
    console.log(`peer disconnected (${clients.size} remaining)`);
  });
  socket.on("error", (error) => console.error(`socket error: ${error.message}`));

  send(socket, makeMessage("hello from PC peer"));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`PC peer listening on 0.0.0.0:${PORT}`);
  console.log("type a line to broadcast it; 'dup' resends the last id; 'quit' exits");
});

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  if (text === "quit") {
    server.close();
    process.exit(0);
  }
  if (text === "dup") {
    if (!lastMessage) {
      console.log("nothing to duplicate yet");
      return;
    }
    for (const socket of clients) {
      socket.write(encode(lastMessage));
      console.log(`TX dup id=${lastMessage.id.slice(0, 8)}`);
    }
    return;
  }
  broadcast(text);
});
