// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/**
 * Versioned crypto policy. The verifier's policy decides which suite is usable
 * for which purpose; documents only name a key. Anything not listed is forbidden.
 *   allowed      sign and verify
 *   verify-only  deprecated: existing signatures verify, new ones are refused
 */
import { fail } from "./errors.mjs";

const freeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === "object") freeze(v); return Object.freeze(o); };

export const POLICY = freeze({
  version: "2026-12-26.1",
  signatures: {
    "MLDSA65-Ed25519-SHA512": { "identity-admin": "allowed", node: "allowed", author: "allowed" },
    "SLH-DSA-SHA2-192s": { recovery: "allowed" },
  },
  preferred: { "identity-admin": "MLDSA65-Ed25519-SHA512", node: "MLDSA65-Ed25519-SHA512", author: "MLDSA65-Ed25519-SHA512", recovery: "SLH-DSA-SHA2-192s" },
  digests: { identity: "SHA-384", document: "SHA-384", asset: "SHA-256" },
  tls: { minVersion: "TLSv1.3", groups: ["X25519MLKEM768"] },
  keyWrap: { kdf: "argon2id", aead: "AES-256-GCM", memoryKiB: [65536, 1048576], passes: [3, 10], parallelism: 4 },
});

export function suiteState(policy, alg, purpose) {
  const uses = Object.hasOwn(policy.signatures, String(alg)) ? policy.signatures[alg] : {};
  return Object.hasOwn(uses, purpose) ? uses[purpose] : "forbidden";
}

export function requireSuite(policy, alg, purpose, operation) {
  const state = suiteState(policy, alg, purpose);
  if (state === "allowed" || (state === "verify-only" && operation === "verify")) return;
  fail("E_ALG_FORBIDDEN", `policy ${policy.version} does not allow this suite to ${operation} as ${purpose}`);
}
