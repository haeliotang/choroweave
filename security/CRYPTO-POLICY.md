# Crypto policy

Policy version **`2026-12-26.1`**. The machine-readable form is [`packages/crypto/src/policy.mjs`](../packages/crypto/src/policy.mjs); `pnpm crypto:gate` fails if the two or the [inventory](CRYPTO-INVENTORY.json) name different versions.

## Approved

| Use | Algorithm | Standard | Strength |
|---|---|---|---|
| Sign identity changes, descriptors, worlds | `MLDSA65-Ed25519-SHA512`, both parts required | FIPS 204, RFC 8032, RFC 10073 | NIST category 3; Ed25519 adds about 128 classical bits |
| Sign a recovery | `SLH-DSA-SHA2-192s` | FIPS 205 | category 3, hash functions only |
| TLS key agreement | `X25519MLKEM768`, TLS 1.3 only | FIPS 203, RFC 10024, RFC 9846 | category 3 |
| Digests of keys, log and worlds | SHA-384 | FIPS 180-4 | 192-bit collision resistance |
| Digest of scenes and arrive secrets | SHA-256 | FIPS 180-4 | 128-bit collision resistance |
| Encrypt key files | AES-256-GCM | FIPS 197, SP 800-38D | 256-bit key |
| Passphrase to key | Argon2id, 64 MiB to 1 GiB, 3 to 10 passes, 4 lanes | RFC 9106 | limited by the passphrase, at least 12 bytes |

## Classical boundary, not under project control

| Use | Algorithm | Why it stays |
|---|---|---|
| Server certificates | ECDSA P-256 or what the CA issues | No public CA issues post-quantum certificates |
| Git objects, action pins | SHA-1 | Defined by Git and GitHub |
| Package integrity | SHA-512, npm registry signatures | Defined by the registry |

## Forbidden

Everything else. In particular: Ed25519 or ECDSA alone for SHP documents, RSA, finite-field DH, MD5, SHA-1, CBC or ECB modes, PBKDF2 for key files, TLS 1.2 and older, classical-only TLS groups, SHP 0.1 documents, and cryptography from a package that is not in the inventory.

## States

- `allowed` – sign and verify.
- `verify-only` – existing signatures verify; new ones are refused. Set this first when an algorithm is being retired.
- not listed – forbidden for both. Set this at once when a practical attack exists.

A state applies per suite **and** per purpose.

## Replacing an algorithm

1. Add the suite and official test vectors. Give it `allowed` next to the old one and raise the policy version. Release verifiers.
2. Identities add new keys with a rotation, keep both sets listed, and sign with the new key.
3. Set the old suite to `verify-only`, then remove it. Identities whose pins are past the change stay valid, because signatures before a pin are not evaluated.
4. If the admin suite itself is broken, skip step 2 and use the recovery key.

`packages/crypto/test/agility.test.mjs` runs steps 2 to 4 through the library. `identity.mjs rotate` keeps one key per purpose and re-signs everything at once, so one identity needs no overlap; listing two keys for one purpose is possible only through the library.

## Runtime versions

- Node 24.8.0 is the oldest version that works. **Use 24.24.0 or newer:** the versions between have fixes in OpenSSL and TLS. The tools print a warning below it.
- Review this policy when a [review signal of ADR-17](../docs/decisions/ADR-0017-crypto-agility-and-hybrid-signatures.md#review-signals) occurs, and at least every 12 months. Next review: 2027-12-26.
