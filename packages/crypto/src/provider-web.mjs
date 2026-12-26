// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/**
 * Verification primitives from WebCrypto. The browser never holds long-term
 * signing keys. There is no JavaScript fallback: a browser without native
 * ML-DSA fails closed instead of using an unaudited implementation.
 */
import { fail } from "./errors.mjs";

const NAMES = ["ML-DSA-65", "Ed25519"];

export async function createWebProvider(crypto = globalThis.crypto) {
  if (!crypto?.subtle) fail("E_ALG_UNAVAILABLE", "WebCrypto needs a secure context");
  const available = new Set();
  for (const name of NAMES) {
    // Probe with a real key import; feature strings alone are not evidence.
    try { await crypto.subtle.generateKey(name, false, ["sign", "verify"]); available.add(name); } catch { /* unsupported */ }
  }
  return {
    name: "WebCrypto",
    supports: (name) => available.has(name),
    digest: async (name, bytes) => new Uint8Array(await crypto.subtle.digest(name, bytes)),
    async random(length) {
      try { return crypto.getRandomValues(new Uint8Array(length)); } catch { return fail("E_RANDOM", "random source failed"); }
    },
    async verify(name, pub, message, sig, ctx) {
      const algorithm = name === "Ed25519" ? "Ed25519" : { name, context: ctx };
      if (name === "Ed25519" && ctx.length) fail("E_CONTEXT", "Ed25519 has no context parameter");
      const key = await crypto.subtle.importKey(name === "Ed25519" ? "raw" : "raw-public", pub, name, false, ["verify"]);
      return crypto.subtle.verify(algorithm, key, sig, message);
    },
  };
}
