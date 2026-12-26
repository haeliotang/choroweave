# ADR-17 — Crypto agility, hybrid signatures and key-independent identity

- **Status:** accepted on branch `security/pqc-migration` (2026-12-26); takes effect when merged
- **Decide before:** the first external node is deployed
- **Replaces:** the parts of [`docs/04`](../04-spatial-hyperlink-protocol.md) listed at the top of [`docs/09`](../09-shp-v0.2-security.md); the signature clauses of ADR-05 and ADR-08 (`did:web` stays)
- **Requires:** a new RC. Runtime, schemas and signed worlds change, so `p0-rc5` and its evidence do not cover this version

## Context

The pre-change audit ([`security/CRYPTO-AUDIT.md`](../../security/CRYPTO-AUDIT.md)) found two kinds of problem.

- **Defects that need no quantum computer.** The browser did not verify world signatures or scene digests. A signature could be verified with a key taken from the document itself. A descriptor could be verified with an anchor served by the same node. Removing a signature was accepted.
- **Fixed algorithms.** Ed25519 was written into the manifest, the schema and the verifier. An identity could change keys only with the old key, so losing or breaking that key ended the identity.

NIST IR 8547 (final, 2026-10-27) deprecates Ed25519 and classical key agreement after 2030 and disallows them after 2035. There are no external users, so a breaking change is as cheap now as it will ever be.

## Options

| | A. Keep Ed25519, add an `alg` field | B. ML-DSA only | **C. Composite ML-DSA-65 + Ed25519, hash-based recovery, key log (chosen)** |
|---|---|---|---|
| Quantum forgery | possible | needs a lattice break | needs a lattice break |
| Flaw in ML-DSA or in a young implementation | – | forgery | Ed25519 still holds until quantum computers exist |
| Both signature algorithms of daily use fail | identity lost | identity lost | recovery with SLH-DSA, which rests on hash functions only |
| Standard | RFC 8032 | FIPS 204 | FIPS 204 + RFC 10073; FIPS 205 |
| Browser support today | all | Chrome | Chrome |
| Signature size | 64 B | 3309 B | 3373 B; a recovery entry 16 224 B |

Also considered:

- **Path-independent identity (key hash as name).** Refused: it ties the name to an algorithm.
- **Certificate-based identity (X.509 or C2PA).** Refused: public CAs issue classical certificates only.
- **Encrypting world content.** Not applicable: worlds are public and v0.2 has no private content.
- **A JavaScript implementation of ML-DSA for Firefox and Safari.** Refused: no independently audited one was found. These browsers fail closed.

## Decision

1. Signatures use the composite suite. Recovery uses SLH-DSA-SHA2-192s. TLS is 1.3 with X25519MLKEM768 only.
2. The verifier's versioned policy chooses algorithms. Documents name keys.
3. An identity is an origin name with a hash-linked log of key sets. A pin holds the position and the recovery key.
4. Trust anchors are compiled into the client and expire. There is no trust on first use.
5. A live client refuses anything unsigned or unlisted.
6. SHP is raised to 0.2. A v0.2 reader refuses v0.1. The original v0.1 signed example stays under `fixtures/shp-0.1/`.

The normative text is [`docs/09`](../09-shp-v0.2-security.md).

## Long-term rules

These bind every later change. [`AGENTS.md`](../../AGENTS.md) repeats them for automated contributors.

1. No single algorithm may become impossible to replace.
2. Logical identity and data ownership are never tied to one key or algorithm.
3. Changing an algorithm does not change what a world, portal or identity means.
4. The policy is explicit, versioned and checked in CI.
5. Nothing falls back silently to weaker protection.
6. Use final standards and maintained implementations. Do not design primitives or combiners.
7. Claims match the evidence. Dependencies outside the project's control are listed, not hidden.

## Impact

- **Implementers:** must implement the composite suite and the identity log. An independent Rust verifier written from the specification is in [`conformance/rust-verifier`](../../conformance/rust-verifier/).
- **Browsers:** live mode works where WebCrypto has ML-DSA (Chrome). Firefox and Safari are refused with `E_ALG_UNAVAILABLE`. No browser verifies SLH-DSA, so after a recovery the client needs a new trust anchor.
- **Operators:** need Node 24.8 or newer, a TLS stack with X25519MLKEM768, and an offline place for the recovery key.
- **Worlds:** `target.issuer` and `entry.digest` are required; `signature`, `jwk`, `bundleDigest`, `target.sha256` and `entry.sha256` are gone. Scenes are byte-identical.

## Evidence

| Claim | Grade |
|---|---|
| FIPS 203, 204, 205 final; RFC 10073, RFC 10024, NIST IR 8547 published: read on their publishers' sites on 2026-12-26 | A |
| Composite and SLH-DSA verification match official vectors: `packages/crypto/test/kat.test.mjs` | A |
| Chrome 159 verifies ML-DSA-65 with a context and negotiates X25519MLKEM768: observed in the live browser test | A |
| Security of the lattice and hash assumptions, and that the two families will not fail together | C |

## Review signals

- FIPS 206 or an ML-DSA certificate from a public CA becomes available.
- Firefox or Safari ships ML-DSA, or a browser ships SLH-DSA.
- A published attack lowers ML-DSA-65 below category 3: set it to `verify-only` or remove it, and recover identities.
- 2030, when Ed25519 is deprecated: decide whether the classical component still earns its place.
