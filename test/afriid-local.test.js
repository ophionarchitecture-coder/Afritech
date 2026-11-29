"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const P = require("../africhat/africhat-p2p.js"); // sets globalThis.AfriChatP2P
const AfriID = require("../afriid-local.js");     // reads globalThis.AfriChatP2P at call time

test("username normalization + validation", () => {
  assert.equal(AfriID.normalizeUsername("  @Foo_Bar "), "foo_bar");
  assert.equal(AfriID.isValidUsername("foo_bar"), true);
  assert.equal(AfriID.isValidUsername("ab"), false);          // too short
  assert.equal(AfriID.isValidUsername("has space"), false);
  assert.equal(AfriID.isValidUsername("a".repeat(25)), false); // too long
});

test("key persistence + rebuild roundtrip (in-memory fallback)", async () => {
  await AfriID.resetAndForget();
  const id1 = await AfriID.init();
  assert.ok(id1.id, "stable id");
  assert.ok(id1.publicKeyJwk && id1.publicKeyJwk.kty === "EC", "public JWK");
  assert.ok(id1.privateKey, "non-extractable private key usable for derive");

  // re-init in same process reloads persisted key + same id (no server)
  const id2 = await AfriID.init();
  assert.equal(id2.id, id1.id);
  assert.deepEqual(id2.publicKeyJwk, id1.publicKeyJwk);

  // persisted private key re-imported as NON-extractable
  await assert.rejects(() => globalThis.crypto.subtle.exportKey("jwk", id2.privateKey));
});

test("safety number is symmetric + stable", async () => {
  const a = await P.generateIdentity({ extractable: true });
  const b = await P.generateIdentity({ extractable: true });
  const sn1 = await P.safetyNumber(a.publicKeyJwk, b.publicKeyJwk);
  const sn2 = await P.safetyNumber(b.publicKeyJwk, a.publicKeyJwk); // swapped order
  assert.equal(sn1, sn2, "both peers compute the same safety number");
  const c = await P.generateIdentity({ extractable: true });
  const sn3 = await P.safetyNumber(a.publicKeyJwk, c.publicKeyJwk);
  assert.notEqual(sn1, sn3, "different peer => different safety number");
});

test("profile save + persistence + validation", async () => {
  await AfriID.resetAndForget();
  await AfriID.init();
  const p = await AfriID.saveProfile({ display_name: "Ada", username: "Ada_1", country_code: "NG", date_of_birth: "1990-01-01" });
  assert.equal(p.display_name, "Ada");
  assert.equal(p.username, "ada_1");            // normalized lowercase
  assert.equal(p.country_code, "NG");
  assert.equal(p.date_of_birth, "1990-01-01");
  assert.equal((await AfriID.getProfile()).username, "ada_1");
  await assert.rejects(() => AfriID.saveProfile({ display_name: "Ada", username: "x" }));   // bad username
  await assert.rejects(() => AfriID.saveProfile({ display_name: "", username: "ada_1" }));  // empty name
});

test("resetAndForget deletes local identity irreversibly", async () => {
  await AfriID.resetAndForget();
  const before = await AfriID.init();
  await AfriID.saveProfile({ display_name: "Temp", username: "temp_user" });
  await AfriID.resetAndForget();
  assert.equal(AfriID.getIdentity(), null);
  const after = await AfriID.init(); // brand new key
  assert.notEqual(after.publicKeyJwk, before.publicKeyJwk);
});
