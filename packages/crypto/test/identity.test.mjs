// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { appendEntry, comparePins, createMemoryPinStore, encodeLog, inspectIdentity, resolveIdentity, signDocument, signedDigest, verifyIdentity } from "../src/index.mjs";
import { generateKey, publicRecord } from "../src/node.mjs";
import { ID, NOW, clone, makeKeys, newIdentity, policy, provider, recover, rotate } from "./helpers.mjs";

const verify = (bytes, pin, over = {}) => verifyIdentity(over.provider ?? provider, over.policy ?? policy, bytes, { pin, now: NOW });
const base = await newIdentity();
const r1 = await rotate(base);
const pin0 = base.pin;
const { pin: pin1 } = await verify(r1.bytes, pin0);

/** Sign an arbitrary, possibly illegal, entry. */
async function forge(from, edit, signer) {
  const before = from.log.entries.at(-1);
  const document = { type: "rotation", id: from.id, generation: before.generation, seq: before.seq + 1, prev: await signedDigest(provider, before), keys: clone(before.keys), recovery: clone(before.recovery) };
  await edit(document);
  const entry = await signDocument(provider, policy, { document, type: "identity-entry", issuer: document.id, key: signer ?? from.privateKeys[0], created: NOW });
  return encodeLog({ log: 1, id: from.id, entries: [...from.log.entries, entry] });
}

test("identity continues through a planned rotation", async () => {
  const id = await verify(r1.bytes, pin0);
  assert.deepEqual([id.id, id.change, id.pin.generation, id.pin.seq], [ID, "extended", 0, 1]);
  assert.ok(!id.keys.some((k) => base.keys.some((o) => o.kid === k.kid)), "old keys are no longer active");
  assert.equal((await verify(r1.bytes, pin1)).change, "none");
});

test("rollback, truncation and foreign logs are refused", async () => {
  await assert.rejects(verify(base.bytes, pin1), { code: "E_PIN_CONFLICT" });
  const other = await newIdentity();
  await assert.rejects(verify(other.bytes, pin0), { code: "E_PIN_CONFLICT" });
  const bob = await newIdentity("did:web:bob.example");
  await assert.rejects(verify(bob.bytes, pin0), { code: "E_ISSUER" });
});

test("rotation needs the previous admin key", async () => {
  for (const signer of [base.privateKeys[1], base.privateKeys[2]]) await assert.rejects(rotate(base, { signer }), { code: "E_PURPOSE" });
  const thief = await generateKey(provider, policy, "identity-admin");
  await assert.rejects(verify((await rotate(base, { signer: thief })).bytes, pin0), { code: "E_KEY_UNKNOWN" });
  await assert.rejects(verify((await rotate(r1, { signer: base.privateKeys[0] })).bytes, pin1), { code: "E_KEY_UNKNOWN" }, "retired admin key");
});

test("transition rules", async () => {
  const keyA = await generateKey(provider, policy, "node");
  const cases = [
    ["E_RECOVERY_CHANGED", (d) => { d.recovery = { alg: r1.recovery.alg, pub: keyA.pub.slice(0, 64) }; }],
    ["E_LOG_CHAIN", (d) => { d.seq = 7; }],
    ["E_LOG_CHAIN", (d) => { d.prev = `sha384:${"0".repeat(96)}`; }],
    ["E_LOG_CHAIN", (d) => { d.generation = 1; }],
    ["E_LOG_CHAIN", (d) => { d.type = "inception"; }],
    ["E_LOG_CHAIN", (d) => { d.type = "constructor"; }],
    ["E_KEY_REVOKED", (d) => { d.keys.push(publicRecord(base.privateKeys[1])); }],
    ["E_KEY_REUSE", (d) => { d.keys[1].purpose = "identity-admin"; }],
    ["E_KEY_REUSE", (d) => { d.keys.push(clone(d.keys[1])); }],
    ["E_KEY_ID", (d) => { d.keys[1].kid = d.keys[0].kid; }],
    ["E_FORMAT", (d) => { d.keys = d.keys.filter((k) => k.purpose !== "identity-admin"); }],
    ["E_FORMAT", (d) => { d.keys[1].purposes = ["node"]; }],
    ["E_PURPOSE", (d) => { d.keys[1].purpose = "recovery"; }],
    ["E_FORMAT", (d) => { d.note = "x"; }],
  ];
  for (const [code, edit] of cases) await assert.rejects(verify(await forge(r1, edit), pin1), { code }, String(edit));
});

test("a composite key that reuses one stolen half is refused", async () => {
  const fresh = await generateKey(provider, policy, "node"), old = base.privateKeys[1];
  for (const cut of [1952]) for (const [a, b] of [[old, fresh], [fresh, old]]) {
    const pub = Buffer.concat([Buffer.from(a.pub, "base64url").subarray(0, cut), Buffer.from(b.pub, "base64url").subarray(cut)]).toString("base64url");
    const { keyId } = await import("../src/index.mjs");
    const key = { alg: fresh.alg, pub, purpose: "node" }; key.kid = await keyId(provider, key);
    await assert.rejects(verify(await forge(r1, (d) => { d.keys[1] = key; }), pin1), { code: "E_KEY_REUSE" });
  }
});

test("signing the same entry again does not fork the log", async () => {
  const entry = r1.log.entries[1], { proof, ...document } = entry;
  const again = await signDocument(provider, policy, { document, type: "identity-entry", issuer: ID, key: base.privateKeys[0], created: NOW });
  assert.notEqual(again.proof.value, proof.value);
  assert.equal(comparePins((await verify(encodeLog({ ...r1.log, entries: [r1.log.entries[0], again] }), pin0)).pin, pin1), 0);
});

test("the log can be recovered when it is full", async () => {
  let full = base;
  while (full.log.entries.length < 64) full = { ...(await rotate(full, { keys: base.privateKeys })) };
  const { pin } = await verify(full.bytes, pin0);
  assert.equal(pin.seq, 63);
  await assert.rejects(verify((await rotate(full, { keys: base.privateKeys })).bytes, pin), { code: "E_FORMAT" }, "entry 65");
  const back = await recover({ ...base, log: { ...full.log, entries: full.log.entries.slice(0, 1) } });
  const moved = await verify(back.bytes, pin);
  assert.deepEqual([moved.change, moved.pin.generation, moved.pin.seq], ["recovered", 1, 1]);
});

test("pins: progress persists, stale writes lose, anchors expire", async () => {
  const anchor = { ...pin0, expires: "2027-03-26T00:00:00Z" }, store = createMemoryPinStore();
  let served = r1.bytes;
  const resolve = (over = {}) => resolveIdentity(provider, policy, { anchor, store, fetchLog: async () => served, now: () => NOW, ...over });
  assert.equal((await resolve()).pin.seq, 1);
  served = base.bytes;
  await assert.rejects(resolve(), { code: "E_PIN_CONFLICT" }, "a reload does not fall back to the shipped anchor");
  await assert.rejects(resolve({ now: () => Date.parse("2027-03-26T00:00:00Z") }), { code: "E_ANCHOR_EXPIRED" });
  await assert.rejects(resolve({ anchor: pin0 }), { code: "E_FORMAT" }, "anchor without expiry");

  // Another tab stores a newer pin while this one is still verifying an older log.
  const racing = createMemoryPinStore();
  const r2 = await rotate(r1);
  let calls = 0;
  const outcome = resolve({ store: racing, fetchLog: async () => {
    if (calls++ === 0) { await resolve({ store: racing, fetchLog: async () => r2.bytes }); return r1.bytes; }
    return r1.bytes;
  } });
  await assert.rejects(outcome, { code: "E_PIN_CONFLICT" });
  assert.equal((await racing.get(ID)).seq, 2);
});

test("an operator re-anchor (higher epoch) replaces a pin; the same epoch does not", async () => {
  const fresh = await newIdentity(), store = createMemoryPinStore({ [ID]: { ...pin1, epoch: 0 } });
  const go = (epoch) => resolveIdentity(provider, policy, { anchor: { ...fresh.pin, epoch, expires: "2027-03-26T00:00:00Z" }, store, fetchLog: async () => fresh.bytes, now: () => NOW });
  await assert.rejects(go(0), { code: "E_PIN_CONFLICT" });
  assert.equal((await go(1)).pin.head, fresh.pin.head);
  assert.equal((await store.get(ID)).epoch, 1);
  // An older client on the same store must not undo the decision.
  const old = (bytes) => resolveIdentity(provider, policy, { anchor: { ...pin1, epoch: 0, expires: "2027-03-26T00:00:00Z" }, store, fetchLog: async () => bytes, now: () => NOW });
  await old(fresh.bytes);
  assert.equal((await store.get(ID)).epoch, 1);
  await assert.rejects(old(r1.bytes), { code: "E_PIN_CONFLICT" });
});

test("inspection checks signatures from inception", async () => {
  const broken = clone(base.log); broken.entries[0].proof.value = `B${broken.entries[0].proof.value.slice(1)}`;
  if (broken.entries[0].proof.value === base.log.entries[0].proof.value) broken.entries[0].proof.value = `C${broken.entries[0].proof.value.slice(1)}`;
  await assert.rejects(inspectIdentity(provider, policy, encodeLog(broken), ID, NOW), { code: "E_SIGNATURE_INVALID" });
});
