# P0 implementation status (2026-12-27)

> Scope: **P0-1** (two worlds + runtime), **P0-2** (real two-node HTTPS handshake + hardening), **P0-3** (unified conformance report), **P0-4** (external reproduction runbook; external run still pending).
> P0 acceptance (external reproduction + LAN/public performance evidence) is **not** met; G0 remains un-granted, target **2027-01-25**. Engineering implementation is complete; see [`p0-rc.md`](p0-rc.md) for the RC/validation split. Candidate tag: `p0-rc6` (runtime baseline `ea158ea`, SHP v0.2).
> Chinese: [`../p0-status.md`](../p0-status.md)

## What is implemented

| Piece | Location | Status |
|---|---|---|
| Two deterministic, hand-built worlds | `worlds/*`, `scripts/build-p0-worlds.mjs` | done |
| Babylon.js 9.x viewer (WebGL2), first-person | `apps/playground/` | done |
| Portal confirm → arrive token → atomic swap → rollback | `apps/playground/src/main.js` | done |
| SHP v0.2 security layer: hybrid signatures, identity log, encrypted key storage | `packages/crypto/`, [`09`](09-shp-v0.2-security.md) | done |
| Two independent HTTPS nodes, signed descriptors, TLS 1.3 with X25519MLKEM768 only | `scripts/serve-node.mjs`, `scripts/tls-fixture.mjs` | done |
| Trust anchors compiled into the live client, with expiry | `.p0-tls/trust.json` (generated), `apps/playground/vite.config.js` | done |
| One-time `arrive` tokens (world/session/nonce/expiry, bound to a client secret) | `scripts/serve-node.mjs` | done |
| Rate limit, session quota, room-full, private world | `scripts/serve-node.mjs` (`P0_RATE_LIMIT`, `P0_SESSION_QUOTA`, `--room-full`, `--private`) | done |
| Identity tool: create, rotate, recover, publish worlds | `scripts/identity.mjs` | done |
| One-click node launcher | `scripts/p0-up.mjs` (`pnpm p0:up`) | done |
| Mock conformance (22 cases × 2 worlds) | `packages/check/` | done |
| Live node / hardening / browser suites | `scripts/live-conformance.mjs`, `node-hardening.mjs`, `e2e-p0.mjs` | done |
| Unified conformance report | `scripts/p0-report.mjs`, `artifacts/p0-conformance.{json,md}` | done |
| Coverage matrix (22 cases × layers) | `fixtures/p0/coverage.json` | done |
| External reproduction runbook + preflight | `docs/en/reproduce-p0.md`, `scripts/repro-check.mjs` | ready |
| CI: crypto gate and vectors + mock + live + hardening + browser E2E + report | `.github/workflows/p0.yml` | done |

## Reproduce

```bash
pnpm install && pnpm run worlds:build && pnpm build && pnpm tls:fixture
mkdir -p .p0-reports
pnpm crypto:gate && pnpm test:crypto           # 53/53, vectors 108/108
pnpm test:p0                                   # mock 44/44
node scripts/live-conformance.mjs --json-out .p0-reports/live-node.json
node scripts/node-hardening.mjs --json-out .p0-reports/live-hardening.json
P0_LIVE=1 P0_REPORT_OUT=.p0-reports/live-browser.json node scripts/e2e-p0.mjs
node scripts/p0-report.mjs                     # unified mock/live report
# optional manual: pnpm p0:up
```

Full external runbook: [`reproduce-p0.md`](reproduce-p0.md).

## Engineering vs G0 acceptance

| Status | Meaning |
|---|---|
| **Engineering: complete** | P0-1…P0-4 tools implemented; CI green; mock/live layered suites pass |
| **G0 acceptance: not granted** | missing external reproduction; LAN/public performance profiles not measured; cold-start evidence is loopback only |

## Results (`p0-rc6` candidate at `ea158ea`, local)

| Suite | Result | Layer |
|---|---|---|
| `pnpm test:p0` | **44/44** (2 worlds × 22) | mock |
| `test:crypto` | **53/53**; vectors JavaScript **108/108**, Rust **134/134** | unit / cross-language |
| `live-conformance` | **25/25** | live (strict CA) |
| `node-hardening` | **23/23** (limits, private world, hostile requests, rotation, recovery, stalled connections) | live |
| `P0_LIVE=1 e2e-p0` | **28/28** (10 jumps, 6 behaviour checks, 12 security checks) | live browser |
| Unified report | PASS | mock + live, separately labelled |
| Performance (headed, Metal, sampled, strict) | cold p50 **0.24 s** / p95 **0.25 s**; warm p50 **47 ms** / p95 **62 ms**; strict PASS; restart recovery PASS | loopback, N=10 cold / 20 warm |
| Performance (headless SwiftShader, sampled, strict) | cold p50 **2.50 s** / p95 **2.65 s**; warm p50 **292 ms** / p95 **492 ms**; strict PASS; restart recovery PASS | loopback, N=10 cold / 20 warm |

Cold sampling uses a **fresh browser process per sample**; warm uses one page and the real portal UI. **`--strict` exits non-zero on budget/restart failure**: headed and headless loopback both pass on this machine; the change from the 2026-11-07 figures is environmental, see [`p0-rc.md`](p0-rc.md) §2. LAN/public profiles are **not measured**; they require `P0_PERF_REMOTE=1` with a real non-loopback deployment and are validated (public rejects private/loopback hosts). Historical baseline (2026-11-07): `fixtures/p0/perf-baseline.json`; harness: `pnpm perf:p0 --strict`.

## Coverage: mock vs live

[`fixtures/p0/coverage.json`](../../fixtures/p0/coverage.json) maps all 22 cases to suites. Current live coverage:
- live-node: identity log, descriptors, signed manifests, scene digest, token issue/consume/replay/expiry and secret binding, wrong world, unreachable, timeout, trust mismatch, hybrid TLS group, refused downgrades.
- live-hardening: rate limit, session quota, connection limits, room-full, private world, hostile requests, key rotation, recovery after theft.
- live-browser: UI confirm, 10 jumps, rollback, gesture guard, room-full fallback, prefetch budget, whitelist, refused forged manifests, scenes, nodes and grants, following a rotation.
- mock-only: unknown-field tolerance, id/URL mismatch, viewer-without-portal, avatar rule for unsigned worlds, version mismatch, escaping, cycle guard.

**Do not read "22/22" as 22 live cases**; the 22-case suite is the mock authority, and the unified report labels layers explicitly.

## Security / trust notes

- Fixture certificates, identities and `trust.json` are disposable test material. Never reuse them in production; see [`deploy-real.md`](deploy-real.md).
- Browser E2E pins the two fixture leaf keys with Chrome SPKI; it does **not** pass `--ignore-certificate-errors`. Node suites validate the CA chain strictly.
- The client refuses IP addresses and local host names in world URLs. It does not check which address a public name resolves to, so DNS rebinding is not covered (RR-12).
- Node has rate limiting per client (default 60/10 s; IPv6 per /64), connection limits, per-session token quotas (default 3/10 min) and one-time tokens; abuse analytics remains future work.
- Known limits are in [`RESIDUAL-RISKS.md`](../../security/RESIDUAL-RISKS.md). There has been no independent audit. TLS certificates and the first load of the client still rely on classical signatures.
- Test infrastructure: perf strict gate (cold/warm budgets + rollback **and** retry); remote LAN/public profiles require DNS+TLS validation of client/A/B and record addresses/TLS; port conflicts are detected and reported, never killed by test tooling. CI runs functional suites, not headed strict perf.

## Remaining P0-4 work

1. **External reproduction** by a developer not involved in the project — runbook ready, tracking issue [#1](https://github.com/haeliotang/choroweave/issues/1); run pending.
2. **LAN + public-network performance profiles** on the required hardware/network; loopback samples already pass cold/warm targets and restart recovery but do not substitute for them.
3. Then freeze SHP v0.2, review the coverage matrix, and evaluate G0.
