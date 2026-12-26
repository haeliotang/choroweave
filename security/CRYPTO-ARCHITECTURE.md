# Crypto architecture

This file maps the design to the code. The protocol rules are in [`docs/en/09-shp-v0.2-security.md`](../docs/en/09-shp-v0.2-security.md); algorithms are in [`CRYPTO-POLICY.md`](CRYPTO-POLICY.md).

```mermaid
flowchart LR
  subgraph Owner machine
    R[recovery key<br/>offline] -.recovery entry.-> L
    A[identity-admin key] --rotation entry--> L[identity log]
    W[author key] --signs--> M[world.json]
    M --SHA-256--> S[scene]
  end
  subgraph Node
    N[node key] --signs, 15 min--> D[descriptor]
    D --SHA-384--> M
    D --position--> L
  end
  subgraph Client
    T[trust anchor<br/>compiled in] --> P[pin store]
    P --verifies--> L
  end
```

## Chain of verification in the client

1. The trust anchor names an identity, a log position, a recovery key and an expiry.
2. The log is replayed from the pin. The result is the current key set.
3. The descriptor is verified with a `node` key and must state the same log position.
4. The manifest must have the digest that the descriptor lists, and a valid signature by an `author` key of the expected issuer.
5. The scene must have the digest in the manifest. The same bytes go to the renderer.

Any failure stops before the visitor leaves the current world.

## Layers

| Layer | Files | Knows algorithms? |
|---|---|---|
| Primitives | OpenSSL in Node, BoringSSL in Chrome | yes, implements them |
| Provider | `provider-node.mjs`, `provider-web.mjs` | names of primitives |
| Suites | `suites.mjs` | how primitives are combined |
| Policy | `policy.mjs` | which suite may be used for what |
| Documents | `encoding.mjs`, `document.mjs` | no |
| Identity | `identity.mjs`, `state.mjs`, `keystore.mjs` | `keystore.mjs` only, for key files |
| SHP | `shp.mjs`, `arrive.mjs` | no |
| Applications | `serve-node.mjs`, `trust.js`, `weave-check` | no |

All project files are in `packages/crypto/src/` unless noted. Adding a suite touches the first four rows only.

## Diversity

| If this fails | What still holds |
|---|---|
| Ed25519 (quantum computer) | ML-DSA-65 in the same signature |
| ML-DSA-65, or its implementation | Ed25519 in the same signature, until quantum computers exist |
| Both | Recovery by SLH-DSA. Forgery is possible until clients have the new policy and anchors |
| X25519 or ML-KEM-768 | The other one keeps recorded traffic confidential |
| SHA-2 | Nothing in this design. A new protocol version and new anchors are needed |

The two components of a signature run in the same library, so a fault in OpenSSL or BoringSSL itself can affect both. The Rust verifier uses different code, but it is a test tool and not part of the runtime.

## Published state

A change to an identity is built as a complete new revision, checked with the normal verifier, and made current by replacing one symbolic link. Readers see the old or the new revision and never a mixture. See [`KEY-LIFECYCLE.md`](KEY-LIFECYCLE.md).
