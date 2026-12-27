# P0 release candidate & external validation (2026-12-27)

> **Runtime baseline:** `ea158ea` (2026-12-26, ADR-17). **RC tag:** `p0-rc6`, on the merge commit of the change that prepared this page; `git rev-parse p0-rc6^{commit}` shows it. It supersedes `p0-rc5` (baseline `f8d19a0`) because [ADR-17](../decisions/ADR-0017-crypto-agility-and-hybrid-signatures.md) changed the protocol, viewer, node, schemas and signed worlds. Verify that `git diff ea158ea..p0-rc6 -- apps packages worlds schemas scripts/serve-node.mjs scripts/tls-fixture.mjs scripts/identity.mjs scripts/lib package.json pnpm-lock.yaml` is empty. `p0-rc5` and earlier tags remain historical RCs; their evidence does not cover this version.
> **SHP v0.2:** candidate freeze — **not final** until external validation completes. It consists of [`09`](09-shp-v0.2-security.md) and the parts of [`04`](04-spatial-hyperlink-protocol.md) that 09 does not replace.
> G0: **not granted**. Target date **2027-01-25**.
> Chinese: [`../p0-rc.md`](../p0-rc.md)

## 1. Status split

| Status | Meaning |
|---|---|
| **Engineering: complete** | P0-1…P0-4 implementation and tooling done; mock/live suites pass; [CI green](https://github.com/haeliotang/choroweave/actions/runs/51978308236) at `ea158ea` |
| **RC: candidate** | runtime baseline frozen at `ea158ea`; no new features before external feedback |
| **G0 acceptance: not granted** | external reproduction pending; LAN/public performance profiles pending |

P0 is now in **Release Candidate / External Validation**, not feature development. Scope is frozen: no generative models, no multiplayer sync, no agents, no hosted discovery.

## 2. Evidence ledger

| Evidence | Result | Layer | Location |
|---|---|---|---|
| Mock conformance | **44/44** (2 worlds × 22) | mock | `pnpm test:p0` |
| Live node protocol (identity log, descriptors, token binding, TLS groups, downgrade refusal) | **25/25** | live | `scripts/live-conformance.mjs` |
| Live hardening | **23/23** (limits, private world, hostile requests, key rotation, recovery, stalled connections) | live | `scripts/node-hardening.mjs` |
| Live browser E2E | **28/28** (10 jumps, 6 behaviour checks, 12 security checks such as refused forgeries) | live-browser | `scripts/e2e-p0.mjs` |
| Crypto layer tests | **53/53** | unit | `pnpm test:crypto` |
| Protocol vectors | JavaScript **108/108**, Rust **134/134** | cross-language | `fixtures/shp-0.2/`, `conformance/rust-verifier/` |
| Unified report | PASS, layers separated | mock + live | `pnpm report:p0` |
| Coverage matrix | 22 cases × layers; 7 mock-only disclosed | — | `fixtures/p0/coverage.json` |
| Performance — headed loopback (strict) | cold p50 **0.17 s** / p95 **0.21 s**; warm p50 **44 ms** / p95 **47 ms**; strict PASS (1 run) | loopback | `scripts/perf-p0.mjs --strict` |
| Performance — headless loopback, script in the tag (strict) | ⚠️ **2 of 4 runs pass**; cold p95 2.76 to **5.33 s**, over the 5 s budget twice; warm p95 0.38 to 0.87 s | loopback | `scripts/perf-p0.mjs --strict` at `p0-rc6` |
| Performance — headless loopback, script changed after the tag (strict) | **3 of 3 runs pass**; cold p95 0.70 to 0.83 s; warm p95 0.43 to 0.66 s. **Different condition: GPU raster off**, see below | loopback | `scripts/perf-p0.mjs --strict` on `main` |
| Target restart recovery | rollback before restart + successful retry after restart, in every run | loopback | `scripts/perf-p0.mjs` |
| CI (Ubuntu 24.04, Node 24.24.0, Chrome 159) | all functional suites above, plus the crypto gate and `pnpm audit`; **not** strict perf | — | GitHub Actions |

Performance notes: cold start uses a **fresh browser process** per sample; warm uses one page and the real portal UI. `--strict` exits non-zero on budget failure and now requires **both** rollback-before-restart and retry-after-restart. Remote profiles are only accepted after **DNS resolution + TLS verification of the client and both node endpoints**; the report records addresses/TLS details, and `--validate-only` performs just that check. Public rejects any private/loopback resolution; LAN rejects loopback. CI measures none of these profiles.

Measured on 2026-12-27 at runtime baseline `ea158ea` (Apple M1 Pro, macOS 27.3, Node 24.11, Chrome 159; 10 cold and 20 warm samples per run). After the first headless run failed, `p0-rc5` and `p0-rc6` were run alternately, three times each. The number of runs was fixed in advance and every run is listed. Values are p50 / p95:

| Headless run | `p0-rc5` cold (s) | `p0-rc5` warm (s) | `p0-rc6` cold (s) | `p0-rc6` warm (s) |
|---|---|---|---|---|
| first | – | – | 2.55 / **5.33**, FAIL | 0.27 / 0.38 |
| round 1 | 2.43 / 2.47 | 0.40 / 0.49 | 2.49 / **5.20**, FAIL | 0.60 / 0.87 |
| round 2 | 2.69 / 2.85 | 0.80 / 1.22 | 2.31 / 2.76 | 0.32 / 0.48 |
| round 3 | 2.53 / 2.95 | 0.32 / 0.49 | 2.60 / 2.84 | 0.43 / 0.52 |

**The headless cold-start budget is not met reliably, and the direct cause of the two failures was not captured (see the diagnosis below).** Headless Chrome renders in software on the CPU. Headless runs started at a load average below 7, but other programs were active and the load rose to between 5 and 16 during the runs. The headed run started at 11. A separate diagnostic of 40 cold starts per version, in alternating blocks, gave the same median (2.32 s for both). Its only sample over 5 s came from `p0-rc5` (9.4 s, at a load above 50); the slowest from `p0-rc6` was 2.98 s. So there is no sign of a slower typical start, but a longer tail in `p0-rc6` is not ruled out. Do not extrapolate to other devices.

**Diagnosis (2026-12-27, after the tag).** Most of the headless cold start is not spent in the client. With software GL, Chrome draws its own window on the CPU first. In two traces this kept the GPU main thread busy for 1.4 and 1.9 s before the first WebGL work of the page could run. Then the shaders compile. In 34 cold starts at normal priority the GPU process used 3.6 to 5.1 s of CPU time, and the page process, which includes signature checks, at most 0.5 s. A start can therefore exceed 5 s when Chrome does not get enough CPU: with Chrome held at the lowest priority, 3 of 3 starts took 10 to 13 s. The two failed runs kept no per-sample data, so this is the likely explanation for them, not a proven one.

**Script change.** `scripts/perf-p0.mjs` now turns GPU raster off in headless runs and records the browser flags, every sample and the load. The budgets are the same. Runtime files are the same as in `p0-rc6`, but the tag still has the old script. Results of the two conditions do not compare. `P0_PERF_GPU_RASTER=1` restores the old one. Both were run alternately, three times each, with the number of runs fixed in advance; values are p50 / p95 in seconds, at a load of 6 to 11:

| Headless run | GPU raster off: cold | warm | GPU raster on (old): cold | warm |
|---|---|---|---|---|
| 1 | 0.67 / 0.70 | 0.33 / 0.66 | 1.68 / 2.36 | 0.29 / 0.50 |
| 2 | 0.69 / 0.75 | 0.32 / 0.49 | 2.43 / 2.50 | 0.41 / 0.51 |
| 3 | 0.67 / 0.83 | 0.25 / 0.43 | 2.32 / 2.41 | 0.28 / 0.47 |

All six pass, so the old condition now stands at 5 of 7 runs for this runtime. One more headed run also passes: cold p95 0.24 s, warm p95 55 ms.

## 3. What external validation must record

1. Checkout the RC tag and confirm the commit hash.
2. Run the reproduction runbook: [`reproduce-p0.md`](reproduce-p0.md).
3. Record: environment (OS/Node/Chrome; Chrome must support ML-DSA in Web Crypto), pass/fail counts, wall-clock time, commit hash, any failure output.
4. For performance: run `pnpm perf:p0 --strict` (headed if a display is available) and record N, cold/warm p50/p95, restart recovery. For LAN/public: first run `P0_PERF_REMOTE=1 P0_PERF_PROFILE=lan P0_URL=... P0_NODE_A_ORIGIN=... P0_NODE_B_ORIGIN=... node scripts/perf-p0.mjs --validate-only`, then re-run without `--validate-only` (public rejects private/loopback resolutions).
5. If possible, run one LAN profile (second host) and one public profile (deployed nodes); label each run.
6. Comment on tracking issue [#1](https://github.com/haeliotang/choroweave/issues/1) or open the external reproduction issue form.

## 4. G0 acceptance checklist

| Criterion | Status |
|---|---|
| two independent HTTPS nodes | ✅ |
| real bidirectional traversal 10/10 | ✅ loopback |
| real arrive tokens, replay/expiry rejected | ✅ |
| rollback preserves source | ✅ |
| mock 22/22 + live layers separately reported | ✅ |
| CI auto-runs live nodes + browser E2E | ✅ |
| **external independent reproduction** | ⬜ pending |
| **LAN + public performance profiles** | ⬜ pending |
| **cold p95 < 5 s / warm p95 < 1.5 s on required profiles** | ✅ loopback headed; ✅ loopback headless with GPU raster off (3 of 3 runs); ⚠️ with it on (5 of 7); ⬜ LAN/public |
| SHP v0.2 final freeze | ⬜ after feedback |
| G0 review | ⬜ 2027-01-25 target |

## 5. G0 evidence bundle

Use [`g0-evidence.md`](g0-evidence.md) when proposing G0. Required artifacts: RC identity, deployment information, external functional reproduction, environment-specific performance reproduction, `remoteTopology`, browser perf report, unified conformance report. **`--validate-only PASS` alone is not evidence of performance or correct SHP service.** External reproduction records functionality and performance separately.

Topology validation proves DNS/TLS reachability and address classification for the configured endpoints; it does not prove the browser used the expected network path or that the endpoints serve the correct Choroweave worlds.

## 6. Freeze policy

- Runtime and protocol files are frozen at the RC baseline; only validation tooling, docs, and test fixes may land before G0.
- SHP trust anchors expire. The fixture creates its own (90 days) and certificates (3 days); they are not part of the RC.
- Any runtime change after the RC requires a new RC tag, re-running all suites, and an explicit note in the external reproduction issue.
- SHP v0.2 is a **candidate freeze**; final freeze follows external feedback. Breaking changes before G0 are allowed only with an ADR and a documented migration.
- `p0-rc6` includes the §6.4 landing order of [ADR-16](../decisions/ADR-0016-landing-precedence.md), which was written after `p0-rc5`.
