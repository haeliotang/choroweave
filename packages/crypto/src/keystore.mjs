// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/**
 * Versioned key envelope: Argon2id (RFC 9106) + AES-256-GCM. Everything except
 * the ciphertext is authenticated, so purpose, algorithm and KDF cost cannot be
 * edited. Unprotected envelopes exist for test identities under .example only.
 */
import { argon2Sync, createCipheriv, createDecipheriv } from "node:crypto";
import { canonicalBytes, formatTimestamp, fromBase64url, parseCanonical, requireMembers, toBase64url, toUtf8 } from "./encoding.mjs";
import { keyId } from "./document.mjs";
import { CryptoError, fail } from "./errors.mjs";
import { readPrivateFile, writeFileAtomic } from "./files.mjs";
import { requireSuite } from "./policy.mjs";
import { createSignature, generateKeyMaterial, suite, verifySignature } from "./suites.mjs";

const isTestIdentity = (id) => /^did:web:[a-z0-9.-]+\.example(?:%3A\d+)?$/.test(id);

function wrapKey(policy, passphrase, kdf) {
  const { memoryKiB: [minM, maxM], passes: [minT, maxT], parallelism } = policy.keyWrap;
  // Bounds stop both a weakened envelope and a memory-exhaustion envelope.
  if (kdf.name !== policy.keyWrap.kdf || !(kdf.memoryKiB >= minM && kdf.memoryKiB <= maxM) || !(kdf.passes >= minT && kdf.passes <= maxT) || kdf.parallelism !== parallelism) fail("E_KEYSTORE", "KDF parameters are outside the policy");
  if (typeof passphrase !== "string" || toUtf8(passphrase).length < 12) fail("E_PASSPHRASE", "a passphrase of at least 12 bytes is required");
  return argon2Sync("argon2id", { message: toUtf8(passphrase.normalize("NFC")), nonce: fromBase64url(kdf.salt, 16), parallelism, tagLength: 32, memory: kdf.memoryKiB, passes: kdf.passes });
}

export async function generateKey(provider, policy, purpose, alg = policy.preferred[purpose]) {
  requireSuite(policy, alg, purpose, "sign");
  const { pub, secret } = await generateKeyMaterial(provider, alg);
  const key = { alg, pub: toBase64url(pub), purpose, secret };
  key.kid = await keyId(provider, key);
  await selfTest(provider, key);
  return key;
}
export const publicRecord = ({ kid, alg, pub, purpose }) => ({ kid, alg, pub, purpose });

/** Proves that the private and public halves belong together before a key is published or used. */
export async function selfTest(provider, key) {
  const message = await provider.random(32), ctx = toUtf8("SHP/key-self-test/1");
  const sig = await createSignature(provider, { alg: key.alg, secret: key.secret, message, ctx });
  try { await verifySignature(provider, { alg: key.alg, pub: fromBase64url(key.pub, suite(key.alg).pub), message, sig, ctx }); } catch { fail("E_KEYSTORE", "private and public key do not match"); }
}

export async function sealKey(provider, policy, id, key, passphrase, { memoryKiB = 65536, passes = 3 } = {}) {
  const header = { keystore: 1, id, kid: key.kid, alg: key.alg, pub: key.pub, purpose: key.purpose, created: formatTimestamp(Date.now()) };
  if (passphrase === null) {
    if (!isTestIdentity(id)) fail("E_PLAINTEXT_KEY", "only .example test identities may store a key without a passphrase");
    return canonicalBytes({ ...header, protection: { name: "none-test-only" }, secret: toBase64url(key.secret) });
  }
  const kdf = { name: policy.keyWrap.kdf, memoryKiB, passes, parallelism: policy.keyWrap.parallelism, salt: toBase64url(await provider.random(16)) };
  const nonce = await provider.random(12);
  const authenticated = { ...header, protection: { name: "passphrase", kdf, aead: policy.keyWrap.aead, nonce: toBase64url(nonce) } };
  const wrap = wrapKey(policy, passphrase, kdf);
  const cipher = createCipheriv("aes-256-gcm", wrap, nonce, { authTagLength: 16 });
  cipher.setAAD(canonicalBytes(authenticated));
  const sealed = Buffer.concat([cipher.update(key.secret), cipher.final(), cipher.getAuthTag()]);
  wrap.fill(0);
  return canonicalBytes({ ...authenticated, secret: toBase64url(sealed) });
}

export async function openKey(provider, policy, bytes, { id, purpose, passphrase = null }) {
  const envelope = parseCanonical(bytes, 65536);
  requireMembers(envelope, ["keystore", "id", "kid", "alg", "pub", "purpose", "created", "protection", "secret"], "key file");
  const { secret: sealed, ...authenticated } = envelope;
  if (envelope.keystore !== 1) fail("E_VERSION_UNSUPPORTED", "unknown key file format");
  if (envelope.id !== id || envelope.purpose !== purpose) fail("E_PURPOSE", "key file is for another identity or purpose");
  const length = suite(envelope.alg).secret, p = envelope.protection;
  let secret;
  if (p?.name === "none-test-only") {
    if (!isTestIdentity(id)) fail("E_PLAINTEXT_KEY", "only .example test identities may store a key without a passphrase");
    secret = fromBase64url(sealed, length);
  } else {
    requireMembers(p, ["name", "kdf", "aead", "nonce"], "protection");
    requireMembers(p.kdf, ["name", "memoryKiB", "passes", "parallelism", "salt"], "kdf");
    if (p.name !== "passphrase" || p.aead !== policy.keyWrap.aead) fail("E_KEYSTORE", "unknown protection");
    const wrap = wrapKey(policy, passphrase, p.kdf), raw = fromBase64url(sealed, length + 16);
    try {
      const open = createDecipheriv("aes-256-gcm", wrap, fromBase64url(p.nonce, 12), { authTagLength: 16 });
      open.setAAD(canonicalBytes(authenticated));
      open.setAuthTag(raw.subarray(length));
      secret = new Uint8Array(Buffer.concat([open.update(raw.subarray(0, length)), open.final()]));
    } catch (err) {
      if (err instanceof CryptoError) throw err;
      fail("E_KEYSTORE_AUTH", "wrong passphrase or modified key file");
    } finally { wrap.fill(0); }
  }
  const key = { kid: envelope.kid, alg: envelope.alg, pub: envelope.pub, purpose, secret };
  if ((await keyId(provider, key)) !== key.kid) fail("E_KEY_ID", "key id does not match the key");
  await selfTest(provider, key);
  return key;
}

export const writeKeyFile = async (path, ...args) => writeFileAtomic(path, await sealKey(...args), 0o600);
/** Never replaces a file: an overwritten recovery key cannot be repaired. */
export const writeNewKeyFile = async (path, ...args) => writeFileAtomic(path, await sealKey(...args), 0o600, { exclusive: true });
export const readKeyFile = async (path, provider, policy, options) => openKey(provider, policy, readPrivateFile(path), options);
