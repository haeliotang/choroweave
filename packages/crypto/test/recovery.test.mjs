// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { appendEntry, verifyIdentity } from "../src/index.mjs";
import { publicRecord } from "../src/node.mjs";
import { ID, NOW, newIdentity, policy, provider, recover, rotate } from "./helpers.mjs";

const verify = (bytes, pin, over = {}) => verifyIdentity(over.provider ?? provider, over.policy ?? policy, bytes, { pin, now: NOW });
const base = await newIdentity(), pin0 = base.pin;
const r1 = await rotate(base), { pin: pin1 } = await verify(r1.bytes, pin0);

test("recovery works without any older operational key and beats a thief's branch", async () => {
  const stolen = await rotate(await rotate(base)); // thief holds the admin key and rotated twice
  const { pin: onThief } = await verify(stolen.bytes, pin0);
  const recovered = await recover(base); // owner branches off before the theft
  const id = await verify(recovered.bytes, onThief);
  assert.deepEqual([id.change, id.pin.generation, id.pin.seq], ["recovered", 1, 1]);
  assert.ok(!id.keys.some((k) => stolen.log.entries.at(-1).keys.some((t) => t.kid === k.kid)));
  await assert.rejects(verify(stolen.bytes, id.pin), { code: "E_PIN_CONFLICT" }, "thief's branch is dead afterwards");
  await assert.rejects(verify((await rotate(stolen)).bytes, id.pin), { code: "E_PIN_CONFLICT" });
  assert.equal((await verify(recovered.bytes, pin0)).change, "extended", "honest clients just extend");
});

test("a forged inception with its own recovery key cannot take over a pin", async () => {
  const evil = await recover(await newIdentity());
  await assert.rejects(verify(evil.bytes, pin0), { code: "E_PIN_CONFLICT" });
  // Copy the real recovery public key into the forged branch, but sign with another key.
  const fake = await newIdentity();
  const log = await appendEntry(provider, policy, { id: ID, type: "inception", keys: fake.privateKeys.map(publicRecord), recovery: base.recovery, signer: fake.privateKeys[0], now: NOW });
  const forged = await recover({ id: ID, log, recovery: { ...base.recovery, secret: fake.recovery.secret } });
  await assert.rejects(verify(forged.bytes, pin0), { code: "E_SIGNATURE_INVALID" });
});

test("a verifier without SLH-DSA refuses new recoveries but accepts already pinned ones", async () => {
  const browser = { ...provider, supports: (p) => p !== "SLH-DSA-SHA2-192s" };
  const recovered = await recover(r1);
  await assert.rejects(verify(recovered.bytes, pin1, { provider: browser }), { code: "E_RECOVERY_UNVERIFIABLE" });
  const { pin } = await verify(recovered.bytes, pin1);
  const later = await rotate(recovered);
  assert.equal((await verify(later.bytes, pin, { provider: browser })).change, "extended");
});

