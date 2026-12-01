#!/usr/bin/env node
"use strict";

/*
 * One-shot PC peer test for the Android transport.
 *
 * 1. listens on 8988 (pair with: adb reverse tcp:8988 tcp:8988)
 * 2. sends "hello from PC peer"
 * 3. waits for the first frame from the phone, then re-sends that exact frame
 *    (same id) to exercise duplicate suppression
 * 4. sends "reply from PC peer" with a new id
 * 5. exits
 *
 * Output markers: TEST LISTEN / TEST CONNECTED / TEST TX / TEST RX /
 * TEST DUP SENT / TEST DONE.
 */

const net = require("net");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || process.argv[2] || 8988);
const MAX_FRAME = 1 << 20;

let buffer = Buffer.alloc(0);
let handledFirst = false;

function encode(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

function send(socket, text, id) {
  const message = {
    v: 1,
    id: id || crypto.randomUUID(),
    kind: "msg",
    payload: Buffer.from(text, "utf8").toString("base64"),
    ts: Date.now(),
  };
  socket.write(encode(message));
  console.log(`TEST TX id=${message.id.slice(0, 8)} "${text}"`);
  return message;
}

const server = net.createServer((socket) => {
  console.log("TEST CONNECTED");
  send(socket, "hello from PC peer");

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32BE(0);
      if (length <= 0 || length > MAX_FRAME) {
        console.log(`TEST BAD LENGTH ${length}`);
        socket.destroy();
        return;
      }
      if (buffer.length < 4 + length) break;
      const body = buffer.subarray(4, 4 + length);
      buffer = buffer.subarray(4 + length);
      let message;
      try {
        message = JSON.parse(body.toString("utf8"));
      } catch (error) {
        console.log(`TEST BAD JSON ${error.message}`);
        continue;
      }
      const text = Buffer.from(message.payload || "", "base64").toString("utf8");
      console.log(`TEST RX id=${String(message.id).slice(0, 8)} "${text}"`);

      if (!handledFirst) {
        handledFirst = true;
        setTimeout(() => {
          if (socket.destroyed) return;
          // Send a NEW id twice so the phone must drop the second copy.
          const probe = {
            v: 1,
            id: crypto.randomUUID(),
            kind: "msg",
            payload: Buffer.from("dedup probe", "utf8").toString("base64"),
            ts: Date.now(),
          };
          socket.write(encode(probe));
          console.log(`TEST TX id=${probe.id.slice(0, 8)} "dedup probe"`);
          setTimeout(() => {
            if (socket.destroyed) return;
            socket.write(encode(probe));
            console.log(`TEST DUP SENT id=${probe.id.slice(0, 8)}`);
            setTimeout(() => {
              if (socket.destroyed) return;
              send(socket, "reply from PC peer");
              setTimeout(() => {
                console.log("TEST DONE");
                server.close();
                process.exit(0);
              }, 2500);
            }, 600);
          }, 600);
        }, 600);
      }
    }
  });

  socket.on("close", () => {
    console.log("TEST DISCONNECTED");
  });
  socket.on("error", (error) => console.log(`TEST SOCKET ERROR ${error.message}`));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`TEST LISTEN ${PORT}`);
});

setTimeout(() => {
  console.log("TEST TIMEOUT");
  process.exit(2);
}, 90000);
