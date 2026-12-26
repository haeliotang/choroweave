# Reproduce P0 (external reproduction runbook)

> Audience: a developer who has **never worked on choroweave**. Goal: run the two-node live handshake and report the result, within ~30 minutes. This is the P0-4 gate; G0 is not granted until at least one external reproduction is recorded.
> Chinese: [`../reproduce-p0.md`](../reproduce-p0.md)

## 1. Preflight (2 min)

```bash
git clone https://github.com/haeliotang/choroweave.git
cd choroweave
git checkout p0-rc6
node scripts/repro-check.mjs
```

Requires Node ≥ 24.8 (24.24.0 recommended), pnpm 10.x, `openssl`, free ports 8443/8444 and a Chrome whose Web Crypto supports ML-DSA (tested with Chrome 159). Firefox and Safari are not supported yet. On a fresh clone the lines "TLS fixture present" and "built client" fail; run the check again after step 2, when all lines must pass.

## 2. Install & build (3–5 min)

```bash
pnpm install
pnpm run worlds:build
pnpm build
pnpm tls:fixture
```

`tls:fixture` creates a disposable local CA, certificates for `alice.example`/`hana.example` (valid 3 days; run it again to renew), test identities and `trust.json` under `.p0-tls/` (gitignored). **Never use these keys outside this test.**

## 3. Automated verification (5–10 min)

> Candidate runtime baseline: `ea158ea` (tag `p0-rc6`). Record the exact commit you test.

On Linux, first set the browser path, for example `export CHROME_PATH=/usr/bin/google-chrome`.

```bash
mkdir -p .p0-reports
pnpm crypto:gate             # crypto and supply-chain rules
pnpm test:crypto             # crypto layer 53/53, protocol vectors 108/108
pnpm test:p0                 # mock conformance: 44/44 (2 worlds × 22)
node scripts/live-conformance.mjs --json-out .p0-reports/live-node.json
node scripts/node-hardening.mjs --json-out .p0-reports/live-hardening.json
# optional, needs Rust: cargo run --locked --release --manifest-path conformance/rust-verifier/Cargo.toml -- fixtures/shp-0.2   # 134/134
P0_LIVE=1 P0_REPORT_OUT=.p0-reports/live-browser.json node scripts/e2e-p0.mjs
node scripts/p0-report.mjs
pnpm perf:p0 --strict        # sampled cold/warm + restart recovery; exits non-zero on budget failure
# with a display: P0_HEADED=1 pnpm perf:p0 --strict   (close other heavy programs first)
# LAN/public (requires real deployment; validates DNS + TLS for client/A/B; public rejects private/loopback):
# P0_PERF_REMOTE=1 P0_PERF_PROFILE=lan P0_URL=https://... P0_NODE_A_ORIGIN=https://... P0_NODE_B_ORIGIN=https://... node scripts/perf-p0.mjs --validate-only
```

Expected:

| Suite | Expected |
|---|---|
| crypto gate | `CRYPTO GATE: PASS` |
| crypto layer / vectors | 53/53 / 108/108 |
| mock | 44/44 |
| live-node | 25/25 |
| live-hardening | 23/23 |
| live-browser | 28/28 in the unified report (the suite itself prints `10/10 jumps`) |
| report | `REPORT: PASS` |

The browser suite builds the live client with the fixture's trust anchors and starts both HTTPS nodes itself. It maps `alice.example`/`hana.example` to 127.0.0.1 and **pins the two fixture leaf keys via Chrome SPKI** (no global `--ignore-certificate-errors`). Node-side checks validate the CA chain strictly.

## 4. Real deployment (LAN / public)

See [`deploy-real.md`](deploy-real.md). These steps have not been run on real hosts yet. A **LAN** run needs the fixed host names, ports and identities listed there. A **public** domain needs a small viewer change and so a new RC, because the viewer opens two fixed worlds.

## 5. Manual inspection (optional, 5 min)

```bash
pnpm p0:up
# In another terminal, with hosts mapping + trusted/pinned certs, or reuse the automated browser args.
# Client: https://alice.example:8443/
# needs a curl built with OpenSSL 3.5 or newer; the curl of macOS cannot negotiate X25519MLKEM768
curl --cacert .p0-tls/ca.crt --resolve alice.example:8443:127.0.0.1 \
  https://alice.example:8443/.well-known/weave-node.json
```

Controls: `WASD`, mouse drag, `E` to inspect/enter a portal, `Esc` cancel.

## 6. Report back

Open the **External reproduction (P0)** issue form and include (or comment on the tracking issue: <https://github.com/haeliotang/choroweave/issues/1>):
- commit hash and date;
- OS/Node/Chrome versions;
- suite outputs (pass/fail counts) and any error text;
- wall-clock time spent;
- documentation gaps.

If a command fails, quote the exact command and output — that is the most useful contribution.

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| `EADDRINUSE` on 8443/8444 | stop the existing P0 nodes and run one suite at a time; test tooling detects conflicts and never kills unrelated processes |
| certificate errors | run `pnpm tls:fixture`; it renews expired certificates and keeps the identities |
| `repro-check` reports a missing built client | run `pnpm build` |
| `E_ALG_UNAVAILABLE` | the browser has no ML-DSA; use a current Chrome |
| browser E2E can't find Chrome | set `CHROME_PATH=/path/to/chrome` |
| the test identities in `.p0-tls/` are damaged | `pnpm tls:fixture --reset` creates new ones; then run the suite again |

> The `.example` names and the loopback mapping are for tests only. The client refuses IP addresses and local host names in world URLs, but it does not check which address a public name resolves to (RR-12 in [`RESIDUAL-RISKS.md`](../../security/RESIDUAL-RISKS.md)).
