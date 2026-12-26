// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/**
 * Signature suites, written in terms of a provider that supplies the primitives.
 * No cryptographic primitive is implemented here. The composite construction is
 * RFC 10073 section 3 (id-MLDSA65-Ed25519-SHA512) without modification.
 *
 * Provider interface (all async):
 *   digest(name, bytes)                         "SHA-256" | "SHA-384" | "SHA-512"
 *   random(length)
 *   verify(primitive, pub, message, sig, ctx)   -> boolean
 *   sign(primitive, secret, message, ctx)       -> bytes        (optional)
 *   generate(primitive)                         -> {pub, secret} (optional)
 *   supports(primitive)                         -> boolean
 */
import { concat, fromBase64url, toBase64url, toUtf8 } from "./encoding.mjs";
import { fail } from "./errors.mjs";

const PREFIX = toUtf8("CompositeAlgorithmSignatures2025");
const LABEL = toUtf8("COMPSIG-MLDSA65-Ed25519-SHA512");
const SIZES = {
  "ML-DSA-65": { pub: 1952, secret: 32, sig: 3309 },
  Ed25519: { pub: 32, secret: 32, sig: 64 },
  "SLH-DSA-SHA2-192s": { pub: 48, secret: 96, sig: 16224 },
};
const NONE = new Uint8Array(0);

function composite(first, second) {
  const a = SIZES[first], b = SIZES[second];
  const split = (bytes, kind) => [bytes.subarray(0, a[kind]), bytes.subarray(a[kind])];
  const representative = async (provider, message, ctx) => concat(PREFIX, LABEL, Uint8Array.of(ctx.length), ctx, await provider.digest("SHA-512", message));
  return {
    pub: a.pub + b.pub, secret: a.secret + b.secret, sig: a.sig + b.sig, primitives: [first, second],
    async verify(provider, pub, message, sig, ctx) {
      const m = await representative(provider, message, ctx);
      const [pubA, pubB] = split(pub, "pub"), [sigA, sigB] = split(sig, "sig");
      // Both components are always evaluated and both must hold.
      const [okA, okB] = [await provider.verify(first, pubA, m, sigA, LABEL), await provider.verify(second, pubB, m, sigB, NONE)];
      return okA === true && okB === true;
    },
    async sign(provider, secret, message, ctx) {
      const m = await representative(provider, message, ctx);
      const [secretA, secretB] = split(secret, "secret");
      return concat(await provider.sign(first, secretA, m, LABEL), await provider.sign(second, secretB, m, NONE));
    },
    async generate(provider) {
      const x = await provider.generate(first), y = await provider.generate(second);
      return { pub: concat(x.pub, y.pub), secret: concat(x.secret, y.secret) };
    },
  };
}

const single = (name) => ({
  ...SIZES[name], primitives: [name],
  verify: (provider, pub, message, sig, ctx) => provider.verify(name, pub, message, sig, ctx),
  sign: (provider, secret, message, ctx) => provider.sign(name, secret, message, ctx),
  generate: (provider) => provider.generate(name),
});

const SUITES = new Map([
  ["MLDSA65-Ed25519-SHA512", composite("ML-DSA-65", "Ed25519")],
  ["SLH-DSA-SHA2-192s", single("SLH-DSA-SHA2-192s")],
]);

export function suite(alg) {
  return (typeof alg === "string" && SUITES.get(alg)) || fail("E_ALG_UNKNOWN", "unknown signature suite");
}
/** Primitives without which this platform cannot verify what the policy prefers for these purposes. */
export const missingPrimitives = (provider, policy, purposes) =>
  [...new Set(purposes.flatMap((p) => suite(policy.preferred[p]).primitives))].filter((p) => !provider.supports(p));
export const suiteNames = () => [...SUITES.keys()];

function checkInputs(s, ctx, sizes) {
  // A string would be copied as zero bytes and lose the domain separation.
  if (!(ctx instanceof Uint8Array) || ctx.length > 255) fail("E_CONTEXT", "context must be at most 255 bytes");
  for (const [bytes, kind] of sizes) if (!(bytes instanceof Uint8Array) || bytes.length !== s[kind]) fail("E_LENGTH", `${kind} has the wrong length`);
}

/** Resolves on success and throws otherwise; there is no boolean to forget to check. */
export async function verifySignature(provider, { alg, pub, message, sig, ctx }) {
  const s = suite(alg);
  checkInputs(s, ctx, [[pub, "pub"], [sig, "sig"]]);
  for (const p of s.primitives) if (!provider.supports(p)) fail("E_ALG_UNAVAILABLE", `this platform cannot verify ${p}`);
  let ok = false;
  try { ok = await s.verify(provider, pub, message, sig, ctx); } catch { ok = false; }
  if (ok !== true) fail("E_SIGNATURE_INVALID", "signature verification failed");
}

export async function createSignature(provider, { alg, secret, message, ctx }) {
  const s = suite(alg);
  checkInputs(s, ctx, [[secret, "secret"]]);
  return s.sign(provider, secret, message, ctx);
}

export const generateKeyMaterial = async (provider, alg) => suite(alg).generate(provider);

/** Public key parts that must never be shared between keys (RFC 10073 section 9.3). */
export function componentsOf(alg, pub) {
  const s = SUITES.get(alg);
  if (!s) return [`?:${pub}`]; // unknown suite: the policy refuses to use it, but it does not break the log
  const bytes = fromBase64url(pub, s.pub);
  let at = 0;
  return s.primitives.map((p) => `${p}:${toBase64url(bytes.subarray(at, (at += SIZES[p].pub)))}`);
}
