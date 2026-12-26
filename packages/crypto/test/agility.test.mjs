// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { POLICY, canonicalBytes, signDocument, verifyDocument, verifyIdentity } from "../src/index.mjs";
import { generateKey } from "../src/node.mjs";
import { ID, NOW, newIdentity, policy, provider, recover, rotate } from "./helpers.mjs";

const verify = (bytes, pin, over = {}) => verifyIdentity(over.provider ?? provider, over.policy ?? policy, bytes, { pin, now: NOW });
const base = await newIdentity(), pin0 = base.pin;

test("agility: the operational suite can be replaced and then forbidden; the identity stays", async () => {
  const both = { ...POLICY, version: "test-overlap", signatures: { ...POLICY.signatures, "SLH-DSA-SHA2-192s": { recovery: "allowed", node: "allowed", author: "allowed", "identity-admin": "allowed" } } };
  const prefer = { ...both, preferred: Object.fromEntries(Object.keys(POLICY.preferred).map((k) => [k, "SLH-DSA-SHA2-192s"])) };
  const newOnly = { ...prefer, version: "test-after-break", signatures: { "SLH-DSA-SHA2-192s": both.signatures["SLH-DSA-SHA2-192s"] } };

  // Overlap: old keys stay, one key of the new suite is added.
  const added = await generateKey(provider, both, "node", "SLH-DSA-SHA2-192s");
  const mixed = await rotate(base, { keys: [...base.privateKeys, added] });
  assert.ok((await verify(mixed.bytes, pin0)).keys.length === 4, "a verifier that does not allow the new suite keeps working with the old key");

  // Algorithm break: recovery to the new suite, then the old suite is forbidden.
  const moved = await recover(mixed, { p: prefer });
  const { pin: mixedPin } = await verify(mixed.bytes, pin0);
  const id = await verify(moved.bytes, mixedPin, { policy: newOnly });
  assert.equal(id.id, ID);
  assert.ok(id.keys.every((k) => k.alg === "SLH-DSA-SHA2-192s"));
  assert.equal((await verify(moved.bytes, pin0, { policy: newOnly }).catch((e) => e)).code, "E_ALG_FORBIDDEN", "a pin older than the last old-suite rotation needs a new anchor");
});


test("agility: planned replacement by overlap, verify-only and an ordinary rotation", async () => {
  const NEW = "SLH-DSA-SHA2-192s", OLD = "MLDSA65-Ed25519-SHA512", uses = POLICY.signatures[OLD];
  const both = { ...POLICY, version: "test-overlap", signatures: { [OLD]: uses, [NEW]: { ...POLICY.signatures[NEW], node: "allowed" } } };
  const retiring = { ...both, version: "test-verify-only", signatures: { ...both.signatures, [OLD]: { ...uses, node: "verify-only" } } };
  const gone = { ...both, version: "test-removed", signatures: { ...both.signatures, [OLD]: { "identity-admin": "allowed", author: "allowed" } } };
  const [admin, oldNode, author] = base.privateKeys, newNode = await generateKey(provider, both, "node", NEW);
  const document = { type: "node-descriptor", n: 1 }, about = { type: "node-descriptor", issuer: ID };
  const signWith = async (p, key) => canonicalBytes(await signDocument(provider, p, { document, ...about, key, created: NOW, expires: NOW + 600_000 }));
  const check = (p, bytes, keys) => verifyDocument(provider, p, bytes, { ...about, keys, now: NOW });

  const overlap = await rotate(base, { keys: [admin, oldNode, newNode, author] }), { keys, pin } = await verify(overlap.bytes, pin0, { policy: both });
  const byOld = await signWith(both, oldNode), byNew = await signWith(both, newNode);
  for (const bytes of [byOld, byNew]) await check(both, bytes, keys);
  await check(retiring, byOld, keys);
  await assert.rejects(signWith(retiring, oldNode), { code: "E_ALG_FORBIDDEN" });

  const after = await verify((await rotate(overlap, { keys: [admin, newNode, author] })).bytes, pin, { policy: gone });
  assert.equal(after.id, ID);
  await check(gone, byNew, after.keys);
  await assert.rejects(check(gone, byOld, after.keys), { code: "E_KEY_UNKNOWN" });
  await assert.rejects(check(gone, byOld, keys), { code: "E_ALG_FORBIDDEN" });
});
