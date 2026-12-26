// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { POLICY, canonicalBytes, createSignature, fromBase64url, keyId, signDocument, toBase64url, toUtf8, verifyDocument, verifySignature } from "../src/index.mjs";
import { createNodeProvider, generateKey, publicRecord } from "../src/node.mjs";
import { ID, NOW, clone, makeKeys, policy, provider } from "./helpers.mjs";

const [admin, node, author] = await makeKeys();
const keys = [admin, node, author].map(publicRecord);
const type = "node-descriptor", expires = NOW + 600_000;
const signed = await signDocument(provider, policy, { document: { type, n: 1 }, type, issuer: ID, key: node, created: NOW, expires });
const check = (doc, over = {}) => verifyDocument(provider, policy, canonicalBytes(doc), { type, issuer: ID, keys, now: NOW, ...over });

test("a valid document verifies; both signature components are required", async () => {
  await check(signed);
  const sig = fromBase64url(signed.proof.value, 3373);
  for (const at of [0, 3308, 3309, 3372]) { // first and last byte of the ML-DSA part, then of the Ed25519 part
    const broken = sig.slice(); broken[at] ^= 1;
    const doc = clone(signed); doc.proof.value = toBase64url(broken);
    await assert.rejects(check(doc), { code: "E_SIGNATURE_INVALID" }, `byte ${at}`);
  }
});

test("the context must be bytes", async () => {
  const input = { alg: node.alg, message: toUtf8("m"), ctx: "SHP/0.2/world-manifest" };
  await assert.rejects(createSignature(provider, { ...input, secret: node.secret }), { code: "E_CONTEXT" });
  await assert.rejects(verifySignature(provider, { ...input, pub: node.pub, sig: new Uint8Array(3373) }), { code: "E_CONTEXT" });
});

test("a suite cannot be reduced to one component", async () => {
  // Attacker holds one real component key and replaces the other half with their own.
  const other = await generateKey(provider, policy, "node");
  for (const [mine, theirs] of [[node, other], [other, node]]) {
    const secret = new Uint8Array(64); secret.set(mine.secret.subarray(0, 32)); secret.set(theirs.secret.subarray(32), 32);
    const forged = await signDocument(provider, policy, { document: { type, n: 2 }, type, issuer: ID, key: { ...node, secret }, created: NOW, expires });
    await assert.rejects(check(forged), { code: "E_SIGNATURE_INVALID" });
  }
});

test("every field, including the proof fields, is authenticated", async () => {
  const edits = [(d) => { d.n = 2; }, (d) => { d.extra = 1; }, (d) => { delete d.type; }, (d) => { d.proof.created = "2026-12-26T11:59:59Z"; }, (d) => { d.proof.expires = "2026-12-26T12:10:01Z"; }];
  for (const edit of edits) { const d = clone(signed); edit(d); await assert.rejects(check(d), { code: "E_SIGNATURE_INVALID" }, String(edit)); }
});

test("removing or renaming the proof is an error, never an unsigned success", async () => {
  const d = clone(signed); delete d.proof;
  await assert.rejects(check(d), { code: "E_UNSIGNED" });
  await assert.rejects(check({ ...d, signature: signed.proof }), { code: "E_UNSIGNED" });
  for (const proof of [null, [], "x", {}]) await assert.rejects(check({ ...d, proof }), { code: "E_FORMAT" });
});

test("documents cannot choose their issuer, key, algorithm or type", async () => {
  await assert.rejects(check(signed, { issuer: "did:web:bob.example" }), { code: "E_ISSUER" });
  await assert.rejects(check(signed, { keys: keys.filter((k) => k.kid !== node.kid) }), { code: "E_KEY_UNKNOWN" });
  const d = clone(signed); d.proof.alg = "none";
  await assert.rejects(check(d), { code: "E_FORMAT" });
  await assert.rejects(check(signed, { type: "world-manifest" }), { code: "E_PURPOSE" });
  await assert.rejects(check(signed, { type: "constructor" }), { code: "E_TYPE" });
  // Same key, message and suite but another context.
  const message = toUtf8("m"), pub = fromBase64url(node.pub, 1984);
  const sig = await createSignature(provider, { alg: node.alg, secret: node.secret, message, ctx: toUtf8("SHP/0.2/node-descriptor") });
  await assert.rejects(verifySignature(provider, { alg: node.alg, pub, message, sig, ctx: toUtf8("SHP/0.2/world-manifest") }), { code: "E_SIGNATURE_INVALID" });
});

test("purpose isolation holds for signing and verifying", async () => {
  for (const key of [admin, author]) await assert.rejects(signDocument(provider, policy, { document: { type }, type, issuer: ID, key, created: NOW, expires }), { code: "E_PURPOSE" });
  const mislabelled = await signDocument(provider, policy, { document: { type }, type, issuer: ID, key: { ...author, purpose: "node" }, created: NOW, expires });
  await assert.rejects(check(mislabelled), { code: "E_PURPOSE" });
});

test("validity window", async () => {
  await assert.rejects(check(signed, { now: expires }), { code: "E_EXPIRED" });
  await check(signed, { now: expires - 1000 });
  await assert.rejects(check(signed, { now: NOW - 121_000 }), { code: "E_NOT_YET_VALID" });
  const sign = (over) => signDocument(provider, policy, { document: { type }, type, issuer: ID, key: node, created: NOW, ...over });
  await assert.rejects(sign({}), { code: "E_FORMAT" }, "descriptor without expiry");
  await assert.rejects(sign({ expires: NOW + 901_000 }), { code: "E_FORMAT" }, "longer than 15 minutes");
});

test("policy: unknown, forbidden and verify-only suites", async () => {
  const withState = (state) => ({ ...POLICY, signatures: { "MLDSA65-Ed25519-SHA512": state ? { node: state } : {} } });
  const args = { document: { type }, type, issuer: ID, key: node, created: NOW, expires };
  await assert.rejects(signDocument(provider, withState(), args), { code: "E_ALG_FORBIDDEN" });
  await assert.rejects(signDocument(provider, withState("verify-only"), args), { code: "E_ALG_FORBIDDEN" });
  await verifyDocument(provider, withState("verify-only"), canonicalBytes(signed), { type, issuer: ID, keys, now: NOW });
  await assert.rejects(verifyDocument(provider, withState(), canonicalBytes(signed), { type, issuer: ID, keys, now: NOW }), { code: "E_ALG_FORBIDDEN" });
  for (const alg of ["none", "ed25519", "mldsa65-ed25519-sha512", "__proto__", "toString", null]) {
    await assert.rejects(check(signed, { keys: [{ ...keys[1], alg }] }), { code: "E_ALG_FORBIDDEN" }, String(alg));
  }
  assert.throws(() => { POLICY.signatures["SLH-DSA-SHA2-192s"].node = "allowed"; }, TypeError, "policy is immutable");
});

test("a platform without a primitive refuses instead of skipping it", async () => {
  const limited = { ...provider, supports: (p) => p !== "ML-DSA-65" };
  await assert.rejects(verifyDocument(limited, policy, canonicalBytes(signed), { type, issuer: ID, keys, now: NOW }), { code: "E_ALG_UNAVAILABLE" });
});

test("key ids bind the algorithm", async () => {
  assert.notEqual(await keyId(provider, { alg: "A", pub: node.pub }), await keyId(provider, { alg: "B", pub: node.pub }));
});

test("a failing or short random source stops key generation", async () => {
  for (const randomSource of [() => { throw new Error("x"); }, () => new Uint8Array(3), () => undefined]) {
    await assert.rejects(createNodeProvider({ randomSource }).random(32), { code: "E_RANDOM" });
    await assert.rejects(generateKey(createNodeProvider({ randomSource }), policy, "node"), { code: "E_RANDOM" });
  }
});

test("random byte changes never verify or crash", async () => {
  const bytes = canonicalBytes(signed);
  let seed = 0x5eed;
  const next = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  for (let i = 0; i < 3000; i++) {
    const m = bytes.slice();
    const at = next(m.length); m[at] ^= 1 << next(8);
    const input = i % 3 ? m : bytes.slice(0, next(bytes.length));
    await assert.rejects(verifyDocument(provider, policy, input, { type, issuer: ID, keys, now: NOW }), (e) => /^E_/.test(e.code ?? ""), `iteration ${i}`);
  }
});
