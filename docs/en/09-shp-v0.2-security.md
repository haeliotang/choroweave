# SHP v0.2 security revision

> Status: **v0.2 release candidate** (`p0-rc6`, candidate freeze; 2026-12-26, [ADR-17](../decisions/ADR-0017-crypto-agility-and-hybrid-signatures.md)). Specification licence: CC-BY-4.0.
> SHP v0.1 stays as a historical specification. v0.2 implementations reject v0.1 documents. v0.1 signatures and acceptance evidence do not carry over.
> Chinese version: [`../09-shp-v0.2-security.md`](../09-shp-v0.2-security.md). If the two differ, this English text decides.

MUST, SHOULD and MAY are used as in RFC 2119.

**What this replaces in [`04-spatial-hyperlink-protocol.md`](04-spatial-hyperlink-protocol.md):** §4.1 (URL normalisation, query, ports), §4.2, §5.1 (`signature`, `author.jwk`, `bundleDigest`, `entry.sha256`), §5.4 and §6.1 (`target.sha256`), §7.5 (arrive binding), the landing order step that uses an arrive `spawn` (§6.4), §8.1, §8.2, everything in §8.3 about unsigned worlds and optional signatures, §9.3 (descriptor lifetime), §9.4 (lookup by `target.sha256`), §10, and conformance cases WC-SHP-003, 004, 005, 009, 012, 018 and 019. Where 04 lets entry continue without a node document or without a signature, v0.2 does not.

## 1. Suites and policy

An algorithm is usable only if the verifier's own policy lists it for that purpose. A document names a key; it never chooses an algorithm.

| Suite id | Construction | Standard | Used for |
|---|---|---|---|
| `MLDSA65-Ed25519-SHA512` | Composite signature; **both** components must verify | FIPS 204, RFC 8032, RFC 10073 (`id-MLDSA65-Ed25519-SHA512`) | `identity-admin`, `node`, `author` |
| `SLH-DSA-SHA2-192s` | Stateless hash-based signature, pure mode | FIPS 205 | `recovery` only |
| `X25519MLKEM768` | TLS 1.3 key agreement, code point 0x11EC | FIPS 203, RFC 10024 | transport |
| `SHA-384`, `SHA-256` | Fixed per field, see §2 | FIPS 180-4 | digests |

Policy states are `allowed`, `verify-only` (deprecated) and `forbidden`. Anything not listed is forbidden. The current policy is in [`CRYPTO-POLICY.md`](../../security/CRYPTO-POLICY.md).

RFC 10073 is written for X.509. SHP uses its signature construction and its raw key and signature encodings without change, but not its certificates. SHP defines no signature combiner of its own.

## 2. Encodings

- **Signed documents** are served in RFC 8785 (JCS) form. A verifier decodes UTF-8 strictly, parses, canonicalises and MUST refuse the document if the result differs from the received bytes. Lone surrogates, non-finite numbers, `-0`, numbers with an integer value outside ±(2^53−1) in any notation, more than 64 nested arrays and objects, and the member name `__proto__` are errors.
- **Size limits.** Identity log 1 MiB; descriptor and manifest 64 KiB; scene 64 MiB. They apply while reading.
- **base64url** has no padding, no other characters, zero trailing bits and exactly the expected length.
- **Digests** are `<name>:<lowercase hex>`. The field fixes the algorithm: SHA-256 for `entry.digest` and `proofHash`; SHA-384 for `kid`, `prev`, `head` and `worlds[].digest`. Another prefix is an error.
- **Timestamps** are exactly `YYYY-MM-DDTHH:MM:SSZ` and real calendar times. There is no leap second `:60`.
- **Raw public keys and signatures.** Composite: ML-DSA-65 part, then Ed25519 part; key 1952 + 32 bytes, signature 3309 + 64 bytes. SLH-DSA-SHA2-192s: key 48 bytes, signature 16 224 bytes.
- **`kid`** is the SHA-384 digest of the JCS form of `{"alg","pub"}`. The algorithm is part of the id, so a key cannot be reread as another algorithm. A verifier MUST recompute it.

## 3. Signed documents

```json
"proof": { "kid": "sha384:…", "issuer": "did:web:alice.example", "created": "…Z", "expires": "…Z", "value": "base64url" }
```

- **Signed bytes:** JCS of the whole document, including `proof` without its `value` member. So every proof field is authenticated.
- **Context** is an ASCII string passed as the RFC 10073 `ctx`, or as the FIPS 205 context for SLH-DSA:

| Type | Context | Key purpose | `expires` |
|---|---|---|---|
| `node-descriptor` | `SHP/0.2/node-descriptor` | `node` | required, at most 15 minutes after `created` |
| `world-manifest` | `SHP/0.2/world-manifest` | `author` | optional, at most 400 days |
| `identity-entry` | `SHP/identity-entry/1` | `identity-admin` or `recovery` | not allowed |

- **The caller supplies the type and the expected issuer.** `proof.issuer` MUST equal the expected issuer before any key is looked up. For descriptors and manifests the key is found by `kid` in the current keys of that identity (§4); keys inside the document are never used. For identity entries §4.2 says which key signs.
- `created` MUST NOT be more than 120 s in the future. `expires` MUST be later than `created`. A document is invalid from `expires` on.
- Unknown members of `proof` are errors.
- The result is the verified document or an error. There is no "valid but untrusted" success value. A missing `proof` is an error.

## 4. Logical identity

An identity is an origin name: `did:web:<host>`, or `did:web:<host>%3A<port>` for a port other than 443. The host is a lowercase ASCII (A-label) DNS name of at least two labels, without trailing dot; the last label starts with a letter. Path DIDs, IP addresses and any other spelling are refused, so an origin and its identity map one to one.

The identity is not a key, a key hash or an algorithm. Its current keys come from replaying its **identity log**, served at `https://<host>[:port]/.well-known/weave-identity.json` as `{"log":1,"id","entries":[…]}`, with no other members. The log has its own version number and context: §10 does not apply to it, so identities survive SHP version changes.

### 4.1 Entries

All members are required and no others are allowed.

| Member | Meaning |
|---|---|
| `type` | `inception`, `rotation` or `recovery` |
| `id` | The identity; equal to the log's `id` |
| `generation` | 0 for inception, unchanged by a rotation, +1 for a recovery |
| `seq` | Index in `entries`, from 0 |
| `prev` | Entry digest of the previous entry; `null` for inception |
| `keys[]` | The complete set of current keys, 1 to 16: `{kid, alg, pub, purpose}`; purpose is `identity-admin`, `node` or `author` |
| `recovery` | `{alg, pub}`, the offline key that may sign the next recovery |
| `proof` | As in §3 |

**Entry digest:** SHA-384 of the signed bytes of the entry (§3). The signature value is not included, so signing the same entry again does not fork the log.

### 4.2 Rules

1. **Inception** is signed by an `identity-admin` key it introduces. It proves nothing about who owns the name; that comes from a trust anchor (§5). A verifier with a pin never evaluates this signature; the tool that exports a pin for a trust anchor MUST evaluate every signature from here on. If the policy no longer allows a suite of an old entry, only an explicit decision of the operator can replace this check by the pin stored at the last change.
2. **Rotation** is signed by an `identity-admin` key of the previous entry. It MUST keep `recovery` unchanged, so that a stolen admin key cannot lock the owner out.
3. **Recovery** is signed by the `recovery` key of the previous entry. No other older key is needed or considered. It MUST NOT keep any earlier key, and MUST name a recovery key that the log has not used before.
4. **Only the keys of the latest accepted entry verify documents.** A document must be signed again when its key leaves the set; a descriptor also when the log grows. Overlap is made by keeping both keys listed for a while.
5. A `kid` that left the key set MUST NOT return.
6. A key has one purpose. No key, and no component of a composite key, may appear under two `kid`s or two purposes, recovery included, anywhere in the log (RFC 10073 §9.3). Both components of a composite key MUST be generated fresh.
7. Every entry has at least one `identity-admin` key, whether or not the verifier knows its suite.
8. At most 64 entries. A recovery may follow any entry of the current generation; later entries are dropped. It SHOULD follow the first one, which keeps the log short and removes a thief's entries. A log can so take 63 recoveries; then a re-anchor (§5) is needed.
9. Order in the log has authority; `proof.created` does not, apart from the bound on future times.
10. A key whose suite the verifier does not know or allow cannot verify anything, but its presence is not an error. Rules 5 and 6 still apply to it; the material of an unknown suite is compared as text. Only the key that authorises an entry must be usable.

### 4.3 Pins and which log wins

A verifier keeps one **pin** per identity: `{id, epoch, generation, seq, head, recovery}`. `epoch` is 0 if absent (§5). `head` is the entry digest at `seq`; `recovery` is the `kid` of that entry's recovery key. For the whole log, a verifier checks all structural rules of §4.2, all `prev` links, and that each `proof` is well-formed, not from the future, and names a signer with authority. Then:

- **Extension.** The entry at `pin.seq` has digest `pin.head`. Its generation and recovery key MUST match the pin. Signatures are verified for the entries after it.
- **Recovery.** Otherwise, the log MUST contain a `recovery` entry of generation `pin.generation + 1` whose signing key is `pin.recovery`. Signatures are verified from that entry on. This also moves a client from a thief's branch back to the owner.
- **Anything else is refused,** including a shorter log.

`proof.value` before the starting point is not looked at. Those entries are authenticated by the `prev` chain from the pinned entry, or from the recovery entry that `pin.recovery` signed. So a suite can become forbidden without invalidating identities that have moved past it.

A verifier that cannot verify SLH-DSA (all browsers today) MUST refuse a log with a recovery after its starting point. Its trust anchor is then renewed with a tool that can verify it.

After success the pin advances. The write MUST be a compare-and-swap against the pin that verification started from; if it fails, verify again. Pins are persistent. The effective pin is the higher of the stored and the shipped one by `(epoch, generation, seq)`; equal positions with different contents are an error.

### 4.4 Limits of this design

- **An unseen revocation can be hidden.** Someone with a stolen node key who also controls the network path can keep serving the old log to a client that has not seen the new one. Descriptor lifetime does not help, because the thief can sign new descriptors. The trust anchor's `expires` (§5) bounds this.
- **Losing the recovery key, or its theft, cannot be repaired inside the protocol.** Neither can a break of SHA-2, on which every part depends. The remedy is an explicit re-anchor (§5).

## 5. Trust anchors

First contact cannot be made post-quantum by a signature. A trust store holds anchors that came from outside the protocol: a pin plus `expires` (required) and `epoch` (default 0).

- There is no automatic trust on first use. An identity without an anchor is refused.
- After `expires` the identity is refused until the anchor is renewed.
- The trust store is delivered with the client or by the user. It MUST NOT be fetched from a node that it is used to verify.
- An anchor with a higher `epoch` always replaces the stored pin, even if the log does not continue it. Only an operator's explicit decision may raise it.

## 6. Node descriptor

`/.well-known/weave-node.json`: `{type:"node-descriptor", schemaVersion:"0.2", protocol:{name:"SHP", versions:["0.2"]}, node:{id, origin}, identity:{generation, seq, head}, capabilities, worlds:[{url, title, digest}], proof}`.

- The expected issuer is the identity of the origin contacted. `node.id` and `node.origin` MUST match it.
- `identity` MUST equal the position of the log that was just verified.
- `capabilities` is an object of informative hints, for example `{arrive, maxPlayers, roomFull}`. No security decision may depend on it. The other members of 04 §4.2 (`name`, `operator`, `endpoints`, revocation list) are gone; the identity log replaces revocation lists.
- `worlds` has at most 256 entries of exactly `{url, title, digest}`. `digest` is the SHA-384 digest of the exact bytes of that `world.json`. `protocol`, `node` and `identity` have no other members than those shown.
- A private world is not listed, and all its URLs and `/arrive` answer exactly like an unknown world. v0.2 has no way to enter one.

## 7. World manifest

In live mode a world is accepted only if **all** of these hold:

1. Its origin has a verified, unexpired descriptor. A missing or invalid descriptor blocks entry.
2. The descriptor lists the exact URL once, and the received bytes match its digest. An older signed manifest therefore does not pass while the node key is safe. A thief of the node key can list an older manifest again if its author key is still current; rotate the author key too in that case.
3. The manifest is signed by the expected issuer: `portals[].target.issuer` when entered through a portal, otherwise the identity of the world's origin.
4. `id` equals the URL it was fetched from; `author.did` equals `proof.issuer`; `schemaVersion` and `protocol.version` are `"0.2"`.
5. The scene bytes match `entry.digest`. The client checks them before parsing and hands the same bytes to the loader. The scene MUST be one well-formed GLB with a single JSON chunk, and self-contained: no `uri` other than `data:`.

Further rules:

- `portals[].target` is `{url, issuer}`, both required. It replaces `target.sha256`, which had three definitions and could not be computed for two worlds that link to each other. The signed manifest is the only source of portal targets and policy. `CHW_portal` in the scene only marks the door node; it stays at extension version `0.1`, and its target fields are ignored.
- A world URL is canonical `https` with a public DNS name and no credentials, query, fragment, percent-escape, empty segment or dot segment. Path segments use only `A-Z a-z 0-9 . _ -` and do not start with a dot; the URL has at most 2048 characters. A port is allowed. IP addresses are refused.
- Servers MUST serve the signed bytes unchanged. All URLs in a manifest are final when it is signed; a deployment with other host names signs its own manifest.
- `bundleDigest` is removed. `entry.digest` covers the one scene file, and the signature covers the rest.
- On a digest or position mismatch a client MAY fetch everything once more, because a publication may be in progress. Then it fails.
- Unsigned worlds are for local authoring. Whether a client is live is fixed when it is built or deployed, never by a URL or document.

## 8. Arrive token

The paths are `/arrive` and `/arrive/consume` at the origin of the target world. They replace `/portal/arrive`.

1. The client creates 32 random bytes and sends `POST /arrive` with `{targetWorld, sessionId, nonce, proofHash}`. `proofHash` is the SHA-256 digest of the 32 raw bytes. `nonce` is 16 to 64 base64url characters; a node refuses one it has seen in the last 10 minutes.
2. The node answers `{token, expiresAt, world, sessionId}`, and MAY add `node`, its origin, as a hint. `expiresAt` is in milliseconds since 1970 and at most 60 s ahead. There is no `spawn`; step 1 of the landing order in 04 §6.4 does not apply.
3. The client sends `POST /arrive/consume` with `{token, secret}`, where `secret` is the base64url form of the 32 bytes.
4. The node compares the secret first. A wrong secret does not use up the token. Then it checks for reuse and expiry, marks the token used in the same step and returns `{world, sessionId}`, which the client compares.

Requests are `application/json` of at most 4096 bytes. Errors are JSON `{error}`: 400 `E_BAD_REQUEST`, `E_BAD_SESSION`, `E_BAD_NONCE`, `E_BAD_PROOF`; 403 `E_TOKEN_PROOF`; 404 `E_NOT_FOUND`, `E_TOKEN_UNKNOWN`; 409 `E_NONCE_REPLAY`, `E_TOKEN_REPLAY`, `E_ROOM_FULL`; 410 `E_TOKEN_EXPIRED`; 413 `E_TOO_LARGE`; 415 `E_CONTENT_TYPE`; 429 `E_RATE_LIMITED`, `E_SESSION_QUOTA`; 503 `E_BUSY`. Another method gets 405 `E_METHOD`; an internal fault gets 500 `E_INTERNAL` without details.

This protects a token that leaks separately from the consume request. It does not protect against someone who can read that request.

## 9. Transport

- **Public TLS endpoints** accept only TLS 1.3 with `X25519MLKEM768`. They offer no fallback group.
- **Non-browser clients** offer only that group.
- **Browsers** also offer X25519, and a page cannot see which group was used. Conformance is therefore checked from outside: a client that offers only X25519 or TLS 1.2 MUST be refused.
- Certificate and host name checks stay on. Redirects are refused for every SHP request.
- **Scope:** recorded traffic is protected against later decryption, up to the TLS endpoint. Server certificates still use classical signatures, so an attacker who can forge one while the connection is made is not stopped by TLS. `/arrive` responses have no other authentication.
- **Content authentication** (§3 to §7) does not depend on the certificate, provided the client and its trust store were installed through a trusted channel. A client loaded over HTTPS from a node, as in the P0 playground, is itself only classically authenticated.

## 10. Versions

While `major` is 0, each `minor` is separate: a v0.2 reader refuses any other with `E_VERSION_UNSUPPORTED`. This replaces the "same major" and two-minor window rules of 04 §10 for 0.x. Adding or removing a suite needs a new policy version, not a new protocol version.

## 11. Test vectors

[`fixtures/shp-0.2/vectors.json`](../../fixtures/shp-0.2/vectors.json) has identity logs, documents and encodings with expected results. [`fixtures/shp-0.2/kat/`](../../fixtures/shp-0.2/kat/) has the official primitive vectors used by the tests. [`conformance/rust-verifier/`](../../conformance/rust-verifier/) is an independent verifier that runs both. The vectors cover §2 to §4; the rules of §5 to §8 are covered by the JavaScript tests only.
