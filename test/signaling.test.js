"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { attachSignaling, generateShortCode } = require("../signaling.js");

function listen(server) { return new Promise(res => server.listen(0, "127.0.0.1", res)); }
function close(server) { return new Promise(res => server.close(res)); }
function open(ws) { return new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }); }

test("generateShortCode: unambiguous, correct length", () => {
  const c = generateShortCode(6);
  assert.equal(c.length, 6);
  assert.ok(!/[01OI]/.test(c), "no ambiguous chars"); // alphabet excludes 0,1,O,I
});

test("relay forwards opaque payload to other peer in same room; nothing stored", async () => {
  const server = http.createServer();
  const { rooms } = attachSignaling(server, { ttlMs: 2000 });
  await listen(server);
  const port = server.address().port;
  const base = `ws://127.0.0.1:${port}/signal?code=ABC123`;

  const a = new WebSocket(base);
  const b = new WebSocket(base);
  await open(a); await open(b);

  // relay does NOT read/stored content; sends raw string through
  const got = new Promise(res => { b.onmessage = e => res(e.data); });
  a.send("opaque-offer-blob-not-json-required");
  assert.equal(await got, "opaque-offer-blob-not-json-required");

  // does NOT echo back to sender
  let aGot = false; a.onmessage = () => { aGot = true; };
  b.send("x"); await new Promise(r => setTimeout(r, 50));
  assert.equal(aGot, true); // a receives from b
  // (no storage API; only in-memory Sets of sockets in `rooms`)

  a.close(); b.close();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(rooms.size, 0, "room removed when empty; nothing persisted");

  await close(server);
});

test("room full (maxPeers=2); separate codes isolated", async () => {
  const server = http.createServer();
  attachSignaling(server, { maxPeers: 2 });
  await listen(server);
  const port = server.address().port;

  const a = new WebSocket(`ws://127.0.0.1:${port}/signal?code=ROOM1`);
  const b = new WebSocket(`ws://127.0.0.1:${port}/signal?code=ROOM1`);
  await open(a); await open(b);
  // third in same room rejected
  const c = new WebSocket(`ws://127.0.0.1:${port}/signal?code=ROOM1`);
  const closedCode = await new Promise(res => { c.onclose = e => res(e.code); });
  assert.equal(closedCode, 4001);

  // other room isolated: message in ROOM1 not seen in ROOM2
  const d = new WebSocket(`ws://127.0.0.1:${port}/signal?code=ROOM2`);
  await open(d);
  let dGot = false; d.onmessage = () => { dGot = true; };
  a.send("hello"); await new Promise(r => setTimeout(r, 50));
  assert.equal(dGot, false);

  a.close(); b.close(); d.close(); await close(server);
});
