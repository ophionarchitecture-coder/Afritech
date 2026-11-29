"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../africhat/africhat-p2p.js");

test("canonical is stable regardless of key order", () => {
  assert.equal(P.canonical({ b: 1, a: { d: 2, c: 3 } }), P.canonical({ a: { c: 3, d: 2 }, b: 1 }));
});

test("mergeMessages unions by id, dedups, sorts deterministically", () => {
  const a = [{ id: "2", created_at: "2026-01-02T00:00:00Z", body: "b" }, { id: "1", created_at: "2026-01-01T00:00:00Z", body: "a" }];
  const b = [{ id: "1", created_at: "2026-01-01T00:00:00Z", body: "a" }, { id: "3", created_at: "2026-01-01T00:00:00Z", body: "x" }];
  const m1 = P.mergeMessages([a, b]);
  const m2 = P.mergeMessages([b, a]);
  assert.equal(m1.length, 3);
  assert.deepEqual(m1, m2); // convergent regardless of order
  assert.deepEqual(m1.map(m => m.id), ["1", "3", "2"]); // tie on time -> id order
});

test("aadFor binds context fields", () => {
  const base = { id: "x", created_at: "t", sender: "s", recipient: "r", conversation_id: "c" };
  assert.notEqual(P.aadFor(base), P.aadFor({ ...base, recipient: "other" }));
});

test("outbox is idempotent + retries + effectively-once", async () => {
  const adapter = P.memoryAdapter();
  const ob = P.createOutbox(adapter);
  await ob.enqueue({ id: "m1", body: "hi" });
  await ob.enqueue({ id: "m1", body: "hi" }); // duplicate enqueue
  assert.equal((await ob.list()).length, 1);

  // first attempt fails, second succeeds; receiver dedups -> effectively-once
  let calls = 0;
  const sent = new Set();
  const send = async (m) => { calls++; if (calls === 1) throw new Error("network down"); sent.add(m.id); };
  let r = await ob.flush(send, { now: () => 0, backoff: () => 0 });
  assert.equal(r.failed, 1);
  r = await ob.flush(send, { now: () => 0, backoff: () => 0 });
  assert.equal(r.sent, 1);
  assert.equal(sent.size, 1);
  assert.equal((await ob.list()).length, 0); // removed once accepted
});

test("outbox backoff respects nextAttemptAt", async () => {
  const adapter = P.memoryAdapter();
  const ob = P.createOutbox(adapter);
  await ob.enqueue({ id: "m1", body: "x" });
  let t = 1000;
  const send = async () => { throw new Error("nope"); };
  await ob.flush(send, { now: () => t, backoff: (n) => 5000 });
  const res = await ob.flush(async () => { throw new Error("nope"); }, { now: () => t, backoff: (n) => 5000 });
  assert.equal(res.sent, 0); // not yet due
});

test("end-to-end encryption roundtrip with AAD; tamper fails", async () => {
  const alice = await P.generateIdentity();
  const bob = await P.generateIdentity();

  const sharedAlice = await P.deriveSharedKey(alice.privateKey, bob.publicKeyJwk);
  const sharedBob = await P.deriveSharedKey(bob.privateKey, alice.publicKeyJwk);

  const msg = { v: 1, id: "m1", kind: "text", conversation_id: "c", sender: "alice", recipient: "bob", created_at: "2026-01-01T00:00:00Z" };
  const aad = P.aadFor(msg);
  const enc = await P.encrypt(sharedAlice, "hello peer", aad);
  const pt = await P.decrypt(sharedBob, enc.iv, enc.ciphertext, aad); // symmetric ECDH shared secret
  assert.equal(pt, "hello peer");

  // wrong AAD must fail authentication
  await assert.rejects(() => P.decrypt(sharedBob, enc.iv, enc.ciphertext, P.aadFor({ ...msg, recipient: "mallory" })));
  // tampered ciphertext must fail
  const tampered = enc.ciphertext.slice(0, -2) + (enc.ciphertext.endsWith("AA") ? "AB" : "AA");
  await assert.rejects(() => P.decrypt(sharedBob, enc.iv, tampered, aad));
});

test("seal/open encrypt body and hide it on the wire", async () => {
  const a = await P.generateIdentity();
  const b = await P.generateIdentity();
  const sharedA = await P.deriveSharedKey(a.privateKey, b.publicKeyJwk);
  const sharedB = await P.deriveSharedKey(b.privateKey, a.publicKeyJwk);
  const msg = { id: "m9", kind: "text", conversation_id: "c", sender: "a", recipient: "b", created_at: new Date().toISOString(), body: "secret" };
  const sealed = await P.seal(sharedA, msg);
  assert.equal(sealed.body, undefined);
  assert.ok(sealed.enc.ciphertext);
  assert.ok(!JSON.stringify(sealed).includes("secret"));
  const opened = await P.open(sharedB, sealed);
  assert.equal(opened.body, "secret");
});

test("manual / QR signaling blob roundtrip", () => {
  const blob = P.manualSignalBlob({ type: "offer", sdp: "x" });
  assert.deepEqual(P.parseManualSignalBlob(blob), { type: "offer", sdp: "x" });
});

test("mesh relays ciphertext to other peers, dedups, store-and-forwards", async () => {
  const store = P.createMemoryStore();
  const got = { a: [], c: [] };
  const meshB = P.createMesh({ self: "B", store, ttl: 2 });
  const aLink = { send() {} };
  const cLink = { send(o) { /* B relays to C */ c.push(o); } };
  const c = [];

  const meshA = P.createMesh({ self: "A", store: P.createMemoryStore(), onMessage: (m) => got.a.push(m.id) });

  // A <-> B links
  const aToB = [];
  meshA.addPeer("B", { send(o) { aToB.push(o); } });
  meshB.addPeer("A", { send(o) { /* deliver to A */ meshA.receive("B", o); } });
  // B <-> C links
  meshB.addPeer("C", { send(o) { c.push(o); } });

  // silence initial sync noise
  aToB.length = 0; c.length = 0;

  // publish an (opaque, already-encrypted) message from A
  await meshA.publish({ id: "m1", conversation_id: "x", sender: "A", body: "opaque-ciphertext", created_at: new Date().toISOString() });
  // deliver A's broadcast to B
  for (const o of aToB) await meshB.receive("A", o);

  // B stored it (store-and-forward) and relayed to C (gossip), without reading it
  assert.ok(await meshB.store.getMessage("m1"));
  const relayed = c.find(o => o.__p2p === P.ENVELOPE.MSG && o.message && o.message.id === "m1");
  assert.ok(relayed, "B relayed m1 to C");
  assert.equal(relayed.message.body, "opaque-ciphertext"); // relay can't decrypt

  // duplicate delivery is ignored
  const before = meshB.seenCount;
  await meshB.receive("A", { __p2p: P.ENVELOPE.MSG, message: { id: "m1", conversation_id: "x", sender: "A", body: "x", created_at: new Date().toISOString() }, hops: 2 });
  assert.equal(meshB.seenCount, before);
});
