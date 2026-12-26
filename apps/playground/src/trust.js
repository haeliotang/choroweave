// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Live-mode trust: every node, world and scene is verified before use.
 * Anchors are compiled into the client; they are never fetched from a node.
 */
import {
  CryptoError, DESCRIPTOR_PATH, IDENTITY_PATH, LIMITS, POLICY, didForOrigin, digest, isWorldUrl, missingPrimitives, originForDid,
  resolveIdentity, toBase64url, verifyDescriptor, verifyScene, verifyWorld,
} from "@choroweave/crypto";
import { createWebProvider } from "@choroweave/crypto/web";

const NODE_CACHE_MS = 60_000;
const TIMEOUT_MS = 15_000;
const fail = (code, message) => { throw new CryptoError(code, message); };

/** Reads at most `max` bytes and never follows a redirect. `budget` is {used, limit}. */
export async function fetchBytes(url, max, budget) {
  const res = await fetch(url, { cache: "no-store", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) { await res.body?.cancel(); fail("E_HTTP", `${new URL(url).pathname} returned HTTP ${res.status}`); }
  const reader = res.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (budget) budget.used += value.length;
    const over = size > max ? "E_TOO_LARGE" : budget && budget.used > budget.limit ? "E_PREFETCH_BUDGET" : null;
    if (over) { await reader.cancel(); fail(over, "response exceeds its byte limit"); }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** Highest verified pin per identity. Survives reloads, so an old log cannot come back. */
const pinStore = {
  key: (id) => `choroweave.pin.1:${id}`,
  async get(id) {
    const text = localStorage.getItem(this.key(id));
    return text === null ? null : JSON.parse(text);
  },
  compareAndSet(id, expected, next) {
    return navigator.locks.request(this.key(id), () => {
      if ((localStorage.getItem(this.key(id)) ?? "null") !== JSON.stringify(expected)) return false;
      localStorage.setItem(this.key(id), JSON.stringify(next));
      return true;
    });
  },
};

export async function createTrust(trustFile) {
  const provider = await createWebProvider();
  const missing = missingPrimitives(provider, POLICY, ["identity-admin", "node", "author"]);
  if (missing.length) fail("E_ALG_UNAVAILABLE", `this browser has no native ${missing.join(" and ")}; live worlds cannot be verified`);
  const anchors = new Map(trustFile.anchors.map((a) => [a.id, a]));
  const nodes = new Map();

  async function identityOf(id, budget) {
    const anchor = anchors.get(id) ?? fail("E_UNTRUSTED", `${id} is not in this client's trust store`);
    return resolveIdentity(provider, POLICY, { anchor, store: pinStore, fetchLog: () => fetchBytes(originForDid(id) + IDENTITY_PATH, LIMITS.identity, budget) });
  }
  async function openNode(origin, { fresh = false, budget } = {}) {
    const id = didForOrigin(origin);
    if (!anchors.has(id)) fail("E_UNTRUSTED", `${origin} is not in this client's trust store`);
    const cached = nodes.get(origin);
    if (!fresh && cached && cached.until > Date.now()) return cached;
    const attempt = async () => {
      const [identity, bytes] = await Promise.all([identityOf(id, budget), fetchBytes(origin + DESCRIPTOR_PATH, LIMITS.descriptor, budget)]);
      const descriptor = await verifyDescriptor(provider, POLICY, bytes, { origin, identity, now: Date.now() });
      return { identity, descriptor, until: Math.min(Date.now() + NODE_CACHE_MS, Date.parse(descriptor.proof.expires), Date.parse(anchors.get(id).expires)) };
    };
    // A publication between two requests looks like a mismatch once.
    const node = await attempt().catch((err) => (err.code === "E_IDENTITY_STALE" ? attempt() : Promise.reject(err)));
    nodes.set(origin, node);
    return node;
  }
  async function openWorld(url, { issuer, budget } = {}) {
    if (!isWorldUrl(url)) fail("E_TARGET", "not an enterable world URL");
    const { origin } = new URL(url), expected = issuer ?? didForOrigin(origin);
    const attempt = async (fresh) => {
      const node = await openNode(origin, { fresh, budget });
      const identity = expected === node.identity.id ? node.identity : await identityOf(expected, budget);
      return verifyWorld(provider, POLICY, await fetchBytes(url, LIMITS.manifest, budget), { url, descriptor: node.descriptor, issuer: expected, identity, now: Date.now() });
    };
    return attempt(false).catch((err) => (["E_WORLD_MISMATCH", "E_WORLD_UNLISTED", "E_KEY_UNKNOWN"].includes(err.code) ? attempt(true) : Promise.reject(err)));
  }
  return { anchors: [...anchors.keys()].map(originForDid), openNode, openWorld };
}

/** The loader gets exactly the bytes that were checked; it never fetches the scene itself. */
export async function openScene(url, expected, budget) {
  return verifyScene(webDigest, await fetchBytes(url, LIMITS.scene, budget), expected);
}
const webDigest = { digest: async (name, bytes) => new Uint8Array(await crypto.subtle.digest(name, bytes)) };

export async function newArriveProof() {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  return { secret: toBase64url(secret), proofHash: await digest(webDigest, "SHA-256", secret) };
}
export const randomId = () => toBase64url(crypto.getRandomValues(new Uint8Array(18)));
