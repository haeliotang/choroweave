// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/** Primitives from node:crypto (OpenSSL 3.5). Raw keys are framed as DER after an exact length check. */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { fail } from "./errors.mjs";

const hex = (s) => Buffer.from(s, "hex");
const PRIMITIVES = {
  "ML-DSA-65": { type: "ml-dsa-65", pub: 1952, secret: 32, context: true, spki: hex("308207b2300b0609608648016503040312038207a100"), pkcs8: hex("3034020100300b060960864801650304031204228020") },
  Ed25519: { type: "ed25519", pub: 32, secret: 32, context: false, spki: hex("302a300506032b6570032100"), pkcs8: hex("302e020100300506032b657004220420") },
  "SLH-DSA-SHA2-192s": { type: "slh-dsa-sha2-192s", pub: 48, secret: 96, context: true, spki: hex("3040300b0609608648016503040316033100"), pkcs8: hex("3072020100300b06096086480165030403160460") },
};
const DIGESTS = { "SHA-256": "sha256", "SHA-384": "sha384", "SHA-512": "sha512" };

function frame(name, bytes, part) {
  const p = PRIMITIVES[name];
  // OpenSSL ignores trailing bytes in an SPKI, so the raw length is checked here.
  if (bytes.length !== p[part]) fail("E_LENGTH", `${name} ${part} has the wrong length`);
  const der = Buffer.concat([part === "pub" ? p.spki : p.pkcs8, bytes]);
  const key = part === "pub" ? createPublicKey({ key: der, format: "der", type: "spki" }) : createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  if (key.asymmetricKeyType !== p.type) fail("E_ALG_MISMATCH", `not a ${name} key`);
  return key;
}
function options(name, key, ctx) {
  if (PRIMITIVES[name].context) return { key, context: ctx };
  if (ctx.length) fail("E_CONTEXT", `${name} has no context parameter`);
  return key;
}

export function createNodeProvider({ randomSource = randomBytes } = {}) {
  return {
    name: `node:crypto (OpenSSL ${process.versions.openssl})`,
    supports: (name) => Object.hasOwn(PRIMITIVES, name),
    digest: async (name, bytes) => new Uint8Array(createHash(DIGESTS[name] ?? fail("E_ALG_UNKNOWN", "unknown digest")).update(bytes).digest()),
    /** Any failure or short read of the random source aborts the operation. */
    async random(length) {
      let out;
      try { out = randomSource(length); } catch { fail("E_RANDOM", "random source failed"); }
      if (!(out instanceof Uint8Array) || out.length !== length) fail("E_RANDOM", "random source returned too few bytes");
      return new Uint8Array(out);
    },
    verify: async (name, pub, message, sig, ctx) => verify(null, message, options(name, frame(name, pub, "pub"), ctx), sig),
    sign: async (name, secret, message, ctx) => new Uint8Array(sign(null, message, options(name, frame(name, secret, "secret"), ctx))),
    async generate(name) {
      const p = PRIMITIVES[name];
      const { publicKey, privateKey } = generateKeyPairSync(p.type);
      const pub = new Uint8Array(publicKey.export({ type: "spki", format: "der" }).subarray(p.spki.length));
      const secret = name === "ML-DSA-65" ? Buffer.from(privateKey.export({ format: "jwk" }).priv, "base64url") : privateKey.export({ type: "pkcs8", format: "der" }).subarray(p.pkcs8.length);
      if (!createPublicKey(frame(name, new Uint8Array(secret), "secret")).equals(publicKey)) fail("E_KEYGEN", "generated key failed its consistency check");
      return { pub, secret: new Uint8Array(secret) };
    },
  };
}
