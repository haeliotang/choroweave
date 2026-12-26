// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
import { POLICY, appendEntry, encodeLog, generateKeyMaterial, inspectIdentity, keyId, toBase64url } from "../src/index.mjs";
import { createNodeProvider, generateKey, publicRecord } from "../src/node.mjs";

export const provider = createNodeProvider();
export const policy = POLICY;
export const NOW = Date.parse("2026-12-26T12:00:00Z");
export const ID = "did:web:alice.example";
export const clone = (v) => JSON.parse(JSON.stringify(v));
export const makeKeys = async (p = policy) => Promise.all(["identity-admin", "node", "author"].map((x) => generateKey(provider, p, x)));

/** The self-test in generateKey costs an extra SLH-DSA signature; storage.test.mjs covers it. */
async function recoveryKey() {
  const alg = "SLH-DSA-SHA2-192s", { pub, secret } = await generateKeyMaterial(provider, alg), key = { alg, pub: toBase64url(pub), purpose: "recovery", secret };
  return { ...key, kid: await keyId(provider, key) };
}

/** Small driver around appendEntry that keeps the private keys. */
export async function newIdentity(id = ID, p = policy) {
  const recovery = await recoveryKey(), keys = await makeKeys(p);
  const log = await appendEntry(provider, p, { id, type: "inception", keys: keys.map(publicRecord), recovery, signer: keys[0], now: NOW });
  return { id, log, privateKeys: keys, recovery, bytes: encodeLog(log), ...(await inspectIdentity(provider, p, encodeLog(log), id, NOW)) };
}
export async function rotate(from, { keys, signer = from.privateKeys[0], recovery = from.recovery, p = policy } = {}) {
  const next = keys ?? (await makeKeys(p));
  const log = await appendEntry(provider, p, { id: from.id, log: from.log, type: "rotation", keys: next.map(publicRecord), recovery, signer, now: NOW });
  return { id: from.id, log, privateKeys: next, recovery, bytes: encodeLog(log) };
}
export async function recover(from, { signer = from.recovery, recovery, p = policy } = {}) {
  const next = await makeKeys(p), nextRecovery = recovery ?? (await recoveryKey());
  const log = await appendEntry(provider, p, { id: from.id, log: from.log, type: "recovery", keys: next.map(publicRecord), recovery: nextRecovery, signer, now: NOW });
  return { id: from.id, log, privateKeys: next, recovery: nextRecovery, bytes: encodeLog(log) };
}
