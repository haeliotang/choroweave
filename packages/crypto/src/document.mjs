// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/** Signed documents (SHP v0.2 security, section 3). One rule for all three document types. */
import { canonicalBytes, formatTimestamp, fromBase64url, isObject, parseCanonical, parseTimestamp, requireMembers, toBase64url, toHex, toUtf8 } from "./encoding.mjs";
import { fail } from "./errors.mjs";
import { requireSuite } from "./policy.mjs";
import { createSignature, suite, verifySignature } from "./suites.mjs";

const MINUTE = 60_000, DAY = 86_400_000;
export const CLOCK_SKEW_MS = 2 * MINUTE;
export const TYPES = Object.freeze({
  "node-descriptor": { context: "SHP/0.2/node-descriptor", purposes: ["node"], maxBytes: 65536, maxLifetimeMs: 15 * MINUTE, expires: "required" },
  "world-manifest": { context: "SHP/0.2/world-manifest", purposes: ["author"], maxBytes: 65536, maxLifetimeMs: 400 * DAY, expires: "optional" },
  // The identity log outlives SHP versions, so its context carries its own version.
  "identity-entry": { context: "SHP/identity-entry/1", purposes: ["identity-admin", "recovery"], maxBytes: 65536, expires: "never" },
});
const typeOf = (type) => (Object.hasOwn(TYPES, type) && TYPES[type]) || fail("E_TYPE", "unknown document type");

export async function digest(provider, name, bytes) {
  return `${name.replace("-", "").toLowerCase()}:${toHex(await provider.digest(name, bytes))}`;
}
/** The algorithm is part of the id, so a key cannot be reinterpreted under another algorithm. */
export const keyId = (provider, { alg, pub }) => digest(provider, "SHA-384", canonicalBytes({ alg, pub }));

function signedBytes(document) {
  const { value, ...proof } = document.proof;
  return canonicalBytes({ ...document, proof });
}
/** Digest of what is signed. The signature value is left out, so signing again does not change it. */
export const signedDigest = (provider, document) => digest(provider, "SHA-384", signedBytes(document));

export async function signDocument(provider, policy, { document, type, issuer, key, created = Date.now(), expires }) {
  const t = typeOf(type);
  if (!t.purposes.includes(key.purpose)) fail("E_PURPOSE", `a ${key.purpose} key cannot sign a ${type}`);
  requireSuite(policy, key.alg, key.purpose, "sign");
  const proof = { kid: key.kid, issuer, created: formatTimestamp(created), ...(expires === undefined ? {} : { expires: formatTimestamp(expires) }) };
  const unsigned = { ...document, proof };
  checkTimes(t, proof, created);
  const value = await createSignature(provider, { alg: key.alg, secret: key.secret, message: signedBytes(unsigned), ctx: toUtf8(t.context) });
  return { ...unsigned, proof: { ...proof, value: toBase64url(value) } };
}

function checkTimes(t, proof, now) {
  const created = parseTimestamp(proof.created);
  if (created > now + CLOCK_SKEW_MS) fail("E_NOT_YET_VALID", "created is in the future");
  if (proof.expires === undefined) { if (t.expires === "required") fail("E_FORMAT", "proof lacks expires"); return; }
  if (t.expires === "never") fail("E_FORMAT", "this type has no expiry");
  const expires = parseTimestamp(proof.expires);
  if (expires <= created || expires - created > t.maxLifetimeMs) fail("E_FORMAT", "invalid validity period");
  if (now >= expires) fail("E_EXPIRED", "document has expired");
}

/**
 * Verify an already parsed document. `keys` is the caller's trusted key set for
 * `issuer`; nothing inside the document can add to it.
 */
export async function verifyParsed(provider, policy, document, { type, issuer, keys, now }) {
  const t = typeOf(type);
  if (!isObject(document) || document.proof === undefined) fail("E_UNSIGNED", "document has no proof");
  requireMembers(document.proof, ["kid", "issuer", "created", "expires?", "value"], "proof");
  if (typeof issuer !== "string" || document.proof.issuer !== issuer) fail("E_ISSUER", "document is signed by a different identity than expected");
  const key = keys.find((k) => k.kid === document.proof.kid) ?? fail("E_KEY_UNKNOWN", "signing key is not active for this identity");
  if (!t.purposes.includes(key.purpose)) fail("E_PURPOSE", `a ${key.purpose} key cannot sign a ${type}`);
  requireSuite(policy, key.alg, key.purpose, "verify");
  checkTimes(t, document.proof, now);
  const s = suite(key.alg);
  await verifySignature(provider, { alg: key.alg, pub: fromBase64url(key.pub, s.pub), message: signedBytes(document), sig: fromBase64url(document.proof.value, s.sig), ctx: toUtf8(t.context) });
  return document;
}

export async function verifyDocument(provider, policy, bytes, { type, issuer, keys, now = Date.now() }) {
  return verifyParsed(provider, policy, parseCanonical(bytes, typeOf(type).maxBytes), { type, issuer, keys, now });
}
