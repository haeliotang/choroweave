# Threat model

Scope: the P0 viewer, the node, `weave-check`, the owner tools and SHP v0.2. Limits that remain are in [`RESIDUAL-RISKS.md`](RESIDUAL-RISKS.md).

## Assets

| Asset | Needs |
|---|---|
| Recovery, admin, author and node private keys | secrecy |
| Identity log, pins, trust anchors | integrity, no rollback |
| Worlds: manifest and scene | integrity, origin |
| Arrive token and secret | secrecy for some seconds, single use |
| Visitor's session id, IP address and visited worlds | confidentiality in transit |

World content is public. There are no accounts, stored visitor data or payment data.

## Attackers and answers

| Attacker | Can | Is stopped by | Not stopped |
|---|---|---|---|
| Network observer who records now and decrypts later | read all TLS traffic | X25519MLKEM768 as the only group | – |
| Active network attacker with a false certificate | replace every response | signatures checked against compiled-in anchors; descriptor lists the world digest | can answer `/arrive` itself and learn the session id; can block |
| Same, with a quantum computer | forge the TLS certificate and Ed25519 | ML-DSA-65 in every signature | as above; also replaces a client loaded over HTTPS |
| Malicious world author | any manifest and scene under an own identity | target rules, size limits, self-contained scenes, no redirect | offensive content; bugs in the renderer |
| Malicious or compromised node | all its own files; its node key | cannot sign as author or admin; cannot change anchors | can serve an old log and new descriptors to clients that have not seen the change, until the anchor expires; can list an older signed world again while its author key is current |
| Thief of the admin key | write rotations | recovery key wins over every later entry | until the owner notices and recovers |
| Thief of the recovery key | take over the identity | – | only a new anchor with a higher epoch helps |
| Attacker with a signature break of one family | forge half of a signature | the other half; recovery uses a third family | a break of SHA-2 |
| Visitor or bot | send any request to a node | strict parsing, bounded memory, rate and session limits | volume attacks need protection in front of the node |
| Malicious dependency or CI action | run code in build or CI | pinned commits, lockfile, no install scripts, read-only token | a malicious release that nobody has noticed |
| Local user on the owner machine | read files | 0600 files, passphrase encryption | malware running as the owner |

## Trust assumptions

1. The client build and its trust anchors reached the visitor unchanged.
2. The owner machine is not compromised while a key is in use.
3. OpenSSL (Node) and BoringSSL (Chrome) implement the primitives correctly. The official vectors in our tests are a check, not a proof.
4. The operating system's random generator works.
5. SHA-2 is collision-resistant.
6. Clocks are right within two minutes.

## Harvest now, decrypt later

Little here is worth recording: worlds are public, tokens expire in seconds, and private keys are never sent. The arrive secret is sent once inside TLS and is useless seconds later. What a recording can reveal is who visited which world and when. This is protected up to the TLS endpoint. If a proxy ends TLS, the proxy decides the protection.

## Not applicable

| Topic | Reason |
|---|---|
| Password storage, OIDC, JWT, passkeys | no accounts |
| Data-encryption keys, key-encryption keys, database encryption | no confidential data at rest except key files |
| End-to-end encryption, message ratchets | no private messages |
| BLE, P2P, WebSocket, WebRTC | not implemented |
| Mobile applications, firmware, hardware security modules | none in this repository |
| Release signing | nothing is published as a package or binary yet |
