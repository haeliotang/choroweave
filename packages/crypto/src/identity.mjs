// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/**
 * Logical identity: a name whose current keys come from a hash-linked log.
 * No key or algorithm is the identity. See SHP v0.2 security, section 4.
 */
import { canonicalBytes, parseCanonical, parseTimestamp, requireMembers } from "./encoding.mjs";
import { CLOCK_SKEW_MS, keyId, signDocument, signedDigest, verifyParsed } from "./document.mjs";
import { CryptoError, fail } from "./errors.mjs";
import { originForDid } from "./shp.mjs";
import { componentsOf } from "./suites.mjs";

export const MAX_ENTRIES = 64;
export const MAX_LOG_BYTES = 1024 * 1024;
const PURPOSES = ["identity-admin", "node", "author"];
const DIGEST = /^sha384:[0-9a-f]{96}$/;

async function checkKey(provider, key, seen) {
  requireMembers(key, ["kid", "alg", "pub", "purpose"], "key");
  if (!PURPOSES.includes(key.purpose)) fail("E_PURPOSE", "unknown key purpose");
  await checkMaterial(provider, key, key.kid, key.purpose, seen);
}
/** `seen` maps every key and every component of a composite key to the one record that may use it. */
async function checkMaterial(provider, { alg, pub }, kid, purpose, seen) {
  if (typeof alg !== "string" || typeof pub !== "string") fail("E_FORMAT", "malformed public key");
  if ((await keyId(provider, { alg, pub })) !== kid) fail("E_KEY_ID", "key id does not match the key");
  for (const part of componentsOf(alg, pub)) {
    const owner = `${kid}/${purpose}`;
    if ((seen.get(part) ?? owner) !== owner) fail("E_KEY_REUSE", "key material is shared between keys or purposes");
    seen.set(part, owner);
  }
}

/** Check structure, hash links and transition rules of the whole log. Signatures are checked separately. */
async function checkStructure(provider, log, id, now) {
  originForDid(id);
  requireMembers(log, ["log", "id", "entries"], "identity log");
  if (log.log !== 1) fail("E_VERSION_UNSUPPORTED", "unknown identity log format");
  if (log.id !== id) fail("E_ISSUER", "log belongs to another identity");
  if (!Array.isArray(log.entries) || !log.entries.length || log.entries.length > MAX_ENTRIES) fail("E_FORMAT", `log must have 1 to ${MAX_ENTRIES} entries`);
  const seen = new Map(), retired = new Set(), digests = [], recoveryIds = [];
  for (const [i, e] of log.entries.entries()) {
    const before = log.entries[i - 1];
    requireMembers(e, ["type", "id", "generation", "seq", "prev", "keys", "recovery", "proof"], "log entry");
    if (e.id !== id || e.seq !== i || e.prev !== (before ? digests[i - 1] : null)) fail("E_LOG_CHAIN", `entry ${i} is not linked to its predecessor`);
    const step = { inception: 0, rotation: 0, recovery: 1 }[e.type];
    if (step === undefined || (e.type === "inception") !== (i === 0) || e.generation !== (before ? before.generation + step : 0)) fail("E_LOG_CHAIN", `entry ${i} has an invalid type or generation`);
    requireMembers(e.proof, ["kid", "issuer", "created", "value"], "proof");
    if (e.proof.issuer !== id) fail("E_ISSUER", "entry is signed for another identity");
    if (parseTimestamp(e.proof.created) > now + CLOCK_SKEW_MS) fail("E_NOT_YET_VALID", "created is in the future");
    requireMembers(e.recovery, ["alg", "pub"], "recovery key");
    const recoveryId = await keyId(provider, e.recovery);
    await checkMaterial(provider, e.recovery, recoveryId, "recovery", seen);
    if (e.type === "rotation" && recoveryId !== recoveryIds[i - 1]) fail("E_RECOVERY_CHANGED", "a rotation cannot change the recovery key");
    if (e.type === "recovery" && recoveryIds.includes(recoveryId)) fail("E_KEY_REUSE", "a recovery must commit to a new recovery key");
    if (!Array.isArray(e.keys) || e.keys.length < 1 || e.keys.length > 16) fail("E_FORMAT", "an entry needs 1 to 16 keys");
    const current = new Set();
    for (const k of e.keys) {
      await checkKey(provider, k, seen);
      if (current.has(k.kid)) fail("E_KEY_REUSE", "duplicate key");
      if (retired.has(k.kid)) fail("E_KEY_REVOKED", "a retired key cannot return");
      current.add(k.kid);
    }
    if (!e.keys.some((k) => k.purpose === "identity-admin")) fail("E_FORMAT", "an entry needs an identity-admin key");
    for (const k of before?.keys ?? []) {
      if (e.type === "recovery" && current.has(k.kid)) fail("E_KEY_REVOKED", "a recovery cannot keep an older key");
      if (!current.has(k.kid)) retired.add(k.kid);
    }
    // The named signer must be the right key even where the signature itself is not evaluated.
    if (!authorities(e, before, recoveryIds[i - 1]).some((k) => k.kid === e.proof.kid)) fail("E_KEY_UNKNOWN", `entry ${i} names a signer without authority`);
    digests.push(await signedDigest(provider, e));
    recoveryIds.push(recoveryId);
  }
  return { digests, recoveryIds };
}

const authorities = (e, before, recoveryId) => e.type === "recovery"
  ? [{ ...before.recovery, kid: recoveryId, purpose: "recovery" }]
  : (before ?? e).keys.filter((k) => k.purpose === "identity-admin");

async function replay(provider, policy, log, id, now, startOf) {
  const { digests, recoveryIds } = await checkStructure(provider, log, id, now);
  const { start, change } = startOf(log.entries, digests, recoveryIds);
  for (let i = start; i < log.entries.length; i++) {
    const e = log.entries[i], before = log.entries[i - 1];
    try {
      await verifyParsed(provider, policy, e, { type: "identity-entry", issuer: id, keys: authorities(e, before, recoveryIds[i - 1]), now });
    } catch (err) {
      if (err instanceof CryptoError && err.code === "E_ALG_UNAVAILABLE" && e.type === "recovery") fail("E_RECOVERY_UNVERIFIABLE", "this platform cannot verify a recovery; the trust anchor must be renewed");
      throw err;
    }
  }
  const last = log.entries.length - 1, entry = log.entries[last];
  return { id, change, keys: entry.keys, entry, pin: { id, generation: entry.generation, seq: last, head: digests[last], recovery: recoveryIds[last] } };
}
const parseLog = (bytes) => parseCanonical(bytes, MAX_LOG_BYTES);

/**
 * Verify a log against a pin obtained outside the protocol.
 * Signatures are evaluated only after the point the pin authenticates, so a
 * suite can be forbidden without invalidating identities that moved past it.
 */
export async function verifyIdentity(provider, policy, bytes, { pin, now = Date.now() }) {
  checkPin(pin);
  return replay(provider, policy, parseLog(bytes), pin.id, now, (entries, digests, recoveryIds) => {
    if (digests[pin.seq] === pin.head) {
      if (recoveryIds[pin.seq] !== pin.recovery || entries[pin.seq].generation !== pin.generation) fail("E_PIN_CONFLICT", "pin is inconsistent with the log");
      return { start: pin.seq + 1, change: entries.length > pin.seq + 1 ? "extended" : "none" };
    }
    // Not an extension. Only the pinned recovery key can move the identity to another branch.
    const at = entries.findIndex((e) => e.type === "recovery" && e.generation === pin.generation + 1);
    if (at < 1 || recoveryIds[at - 1] !== pin.recovery) fail("E_PIN_CONFLICT", "log neither extends the pinned entry nor recovers from it");
    return { start: at, change: "recovered" };
  });
}

/** Self-consistency only. The result is not trusted until its pin is distributed outside the protocol. */
export const inspectIdentity = async (provider, policy, bytes, id, now = Date.now()) =>
  replay(provider, policy, parseLog(bytes), id, now, () => ({ start: 0, change: "none" }));

export async function appendEntry(provider, policy, { id, log = null, type, keys, recovery, signer, now = Date.now() }) {
  const before = log?.entries.at(-1);
  const document = {
    type, id, keys, recovery: { alg: recovery.alg, pub: recovery.pub },
    generation: before ? before.generation + (type === "recovery" ? 1 : 0) : 0,
    seq: before ? before.seq + 1 : 0,
    prev: before ? await signedDigest(provider, before) : null,
  };
  const entry = await signDocument(provider, policy, { document, type: "identity-entry", issuer: id, key: signer, created: now });
  return { log: 1, id, entries: [...(log?.entries ?? []), entry] };
}
export const encodeLog = (log) => canonicalBytes(log);

// ------------------------------------------------------------------ pins

export function checkPin(pin) {
  requireMembers(pin, ["id", "epoch?", "generation", "seq", "head", "recovery", "expires?"], "pin");
  for (const n of [pin.epoch ?? 0, pin.generation, pin.seq]) if (!Number.isSafeInteger(n) || n < 0) fail("E_FORMAT", "malformed pin");
  if (!DIGEST.test(pin.head) || !DIGEST.test(pin.recovery)) fail("E_FORMAT", "malformed pin");
  return pin;
}
const rank = (p) => [p.epoch ?? 0, p.generation, p.seq];
export function comparePins(a, b) {
  const x = rank(a), y = rank(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  if (a.head !== b.head || a.recovery !== b.recovery) fail("E_PIN_CONFLICT", "two different histories for one identity");
  return 0;
}

/**
 * Resolve the current keys of an identity and remember progress.
 * `store` is {get(id), compareAndSet(id, expected, next)}; the write succeeds only
 * if the stored pin is still the one this verification started from.
 */
export async function resolveIdentity(provider, policy, { anchor, store, fetchLog, now = Date.now }) {
  checkPin(anchor);
  if (anchor.expires === undefined) fail("E_FORMAT", "a trust anchor needs an expiry");
  if (now() >= parseTimestamp(anchor.expires)) fail("E_ANCHOR_EXPIRED", "trust anchor must be renewed");
  for (let attempt = 0; attempt < 5; attempt++) {
    const stored = await store.get(anchor.id);
    if (stored) checkPin(stored);
    const { expires, ...shipped } = anchor;
    const pin = stored && comparePins(stored, shipped) >= 0 ? stored : shipped;
    const identity = await verifyIdentity(provider, policy, await fetchLog(), { pin, now: now() });
    const next = { ...identity.pin, epoch: pin.epoch ?? 0 }; // never below the pin that was used
    if (stored && comparePins(stored, next) === 0) return identity;
    if (await store.compareAndSet(anchor.id, stored ?? null, next)) return identity;
  }
  return fail("E_PIN_CONFLICT", "pin kept changing during verification");
}
export function createMemoryPinStore(initial = {}) {
  const pins = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    get: async (id) => (pins.has(id) ? JSON.parse(pins.get(id)) : null),
    async compareAndSet(id, expected, next) {
      if ((pins.get(id) ?? "null") !== JSON.stringify(expected)) return false;
      pins.set(id, JSON.stringify(next));
      return true;
    },
  };
}
