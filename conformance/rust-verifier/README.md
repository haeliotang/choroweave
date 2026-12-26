# Independent Rust verifier

Checks [`fixtures/shp-0.2`](../../fixtures/shp-0.2/) against the [SHP v0.2 security specification](../../docs/en/09-shp-v0.2-security.md). It was written from the specification and the vectors, without reading the JavaScript code, and uses other cryptographic libraries (RustCrypto, ed25519-dalek).

```bash
cargo run --release --locked --manifest-path conformance/rust-verifier/Cargo.toml -- fixtures/shp-0.2
```

It covers encodings, signed documents and the identity log (§2 to §4), plus the official ACVP and RFC 10073 signature vectors. It does not cover trust anchors, descriptors, worlds, arrive tokens or TLS (§5 to §9).

This is a test tool. The RustCrypto post-quantum crates have had no independent audit, so do not use it as a security boundary.
