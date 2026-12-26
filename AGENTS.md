# AGENTS.md

Rules for people and coding agents working in this repository. The reasons are in [ADR-17](docs/decisions/ADR-0017-crypto-agility-and-hybrid-signatures.md).

## Security invariants

1. **No irreplaceable algorithm.** Every algorithm has a suite id and a policy entry in `packages/crypto/src/policy.mjs`. Do not name an algorithm in application code.
2. **Identity is a name, not a key.** Do not store a key, key hash or algorithm as the identity of a node, author or world.
3. **Verify, then use.** Get documents only from `verifyDocument`, `verifyDescriptor`, `verifyWorld` and `verifyScene`. Pass the expected type and issuer from the caller, never from the document.
4. **Fail closed.** No fallback to an unsigned document, a classical-only suite, an older protocol version or another TLS group. A missing signature is an error.
5. **Trust anchors come from outside the protocol.** Never fetch them from the node they verify, and never accept a first contact automatically.
6. **No own cryptography.** No new primitive, combiner or signing format. Use the platform's implementation of a final standard.
7. **Claims match evidence.** Do not claim FIPS validation, an independent audit or absolute post-quantum security. State what was run. List external limits in `security/RESIDUAL-RISKS.md`.

## Changing cryptography

- Update the policy version, `security/CRYPTO-POLICY.md` and `security/CRYPTO-INVENTORY.json` in the same change.
- Change `docs/en/09-shp-v0.2-security.md` and `docs/09-shp-v0.2-security.md` together. The English text is normative.
- If signed bytes change, rebuild the vectors with `node scripts/shp-vectors.mjs --write`, and check that the Rust verifier still agrees with every one of them.
- Add a test that fails without the change.

## Keys and data

- Never commit, print or upload a private key or passphrase. Unencrypted key files exist only for `.example` test identities.
- Never delete `fixtures/shp-0.1/`, a recovery key or an identity directory. Do not edit frozen or signed bytes by hand.
- Do not remove a test, loosen an assertion or skip a check to make CI pass.

## Checks before a pull request

```bash
pnpm crypto:gate
```

```bash
pnpm test:crypto && pnpm test:p0 && pnpm validate
```

```bash
pnpm build && pnpm tls:fixture && pnpm test:live && pnpm test:hardening && pnpm test:source && P0_LIVE=1 pnpm test:e2e
```
