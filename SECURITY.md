# Security policy

## Scope

choroweave is a **P0 prototype**: a browser viewer, an HTTPS node, a conformance checker and the SHP v0.2 security layer. There is no compiler and no hosted service yet. The threat model, policy and known limits are in [`security/`](security/THREAT-MODEL.md). There has been no independent audit.

In scope:

- SHP protocol design: `world.json` validation bypass, signature, identity log, trust anchor and canonicalization issues ([SHP v0.2 security](docs/en/09-shp-v0.2-security.md)), portal target spoofing, traversal rollback invariants, token replay, prefetch amplification/DoS.
- `CHW_portal` / `CHW_collider` / `CHW_logic` extension semantics and capability negotiation.
- Schema weaknesses that let a malicious bundle pass `weave-check` (or make a safe bundle fail).
- Example fixtures exposing secrets or unsafe defaults.
- Supply-chain or licence violations in the repository.

Out of scope: GitHub platform vulnerabilities; issues only reproducible on unsupported browsers without a clear security impact.

## Reporting

**Please do not open a public issue for a security report.**

Use GitHub's private vulnerability reporting:

1. Go to the repository's **Security** tab → **Report a vulnerability** (GitHub Security Advisories).
2. Include: affected file/section, threat model, reproduction or proof-of-concept, impact, and suggested mitigation.
3. If private reporting is unavailable, contact the maintainers through GitHub (open a minimal issue asking for a private channel — **without exploit details**).

## What to expect

| Stage | Target |
|---|---|
| Acknowledgement | within 3 business days |
| Initial triage and severity | within 7 business days |
| Fix or documented mitigation | depends on severity; coordinated disclosure default 90 days |

We will credit reporters in the advisory unless you prefer to remain anonymous.

## Safe harbour

We will not pursue legal action for good-faith research that follows this policy, avoids privacy violations and service disruption, and gives us reasonable time to fix the issue before disclosure.

## Secrets and keys

This repository contains **no production secrets or private keys**. The examples and test vectors were signed with throwaway keys that were discarded; never use them as a production identity. Do not commit keys, tokens or personal data — `pnpm crypto:gate` rejects private keys in CI.
