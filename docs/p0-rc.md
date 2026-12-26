# P0 Release Candidate 与外部验证（2026-11-07）

> **运行时基线：** `f8d19a0`（2026-12-24，ADR-15）。**RC tag：** `p0-rc5`（指向 `0a01a55`）。它取代 `p0-rc4`（基线 `854f114`），原因是 [ADR-15](decisions/ADR-0015-portal-anchor-and-spawn-facing.md) 改了查看器、P0 世界与 schema 说明。用 `git diff f8d19a0..p0-rc5 -- apps packages scripts/serve-node.mjs scripts/tls-fixture.mjs worlds schemas` 核对，结果必须为空；`p0-rc4` 及更早 tag 保留为历史 RC。
> **SHP v0.1：** 候选冻结——外部验证完成前**不是最终冻结**。
> G0：**未授予**。目标日期 **2027-01-25**。
> English (primary): [`en/p0-rc.md`](en/p0-rc.md)
> **SHP v0.2（分支 `security/pqc-migration`，[ADR-17](decisions/ADR-0017-crypto-agility-and-hybrid-signatures.md)）改变了运行时。** 本页的结果与命令描述的是 `p0-rc5`。当前代码见 [`VERIFICATION-REPORT.md`](../security/VERIFICATION-REPORT.md)。外部验证之前需要新的 RC。

## 1. 状态拆分

| 状态 | 含义 |
|---|---|
| **工程：完成** | P0-1…P0-4 实现与工具完成；mock/live 套件通过；[CI 绿](https://github.com/haeliotang/choroweave/actions/runs/51425238380)（测试 `998904e`，与 tag 内容一致） |
| **RC：候选** | 运行时基线冻结在 `f8d19a0`；外部反馈前不加新功能 |
| **G0 验收：未授予** | 缺外部复现；缺 LAN/公网性能档案 |

P0 现在处于 **Release Candidate / External Validation**，不是功能开发阶段。范围冻结：不接生成模型、不做多人同步、不做 Agent、不做中心化发现。

## 2. 证据台账

| 证据 | 结果 | 层级 | 位置 |
|---|---|---|---|
| Mock 一致性 | **44/44**（2 世界 × 22） | mock | `pnpm test:p0` |
| Live 节点协议 | **12/12** | live | `scripts/live-conformance.mjs` |
| Live 加固 | **5/5**（限流、配额、room-full、私有、密钥轮换） | live | `scripts/node-hardening.mjs` |
| Live 浏览器 E2E | **16/16**（10 穿越 + 出生/门位姿 + 回滚 + 手势 + room-full + 预算 + 白名单） | live-browser | `scripts/e2e-p0.mjs` |
| 统一报告 | PASS，层级分离 | mock + live | `pnpm report:p0` |
| 覆盖矩阵 | 22 条 × 层级；8 条 mock-only 已披露 | — | `fixtures/p0/coverage.json` |
| 性能 — headed loopback（strict） | 冷 p50 **0.24s** / p95 **0.25s**；热 p50 **47ms** / p95 **62ms**；strict PASS | loopback | `scripts/perf-p0.mjs --strict` |
| 性能 — headless loopback（strict） | 冷 p50 **2.50s** / p95 **2.65s**；热 p50 **292ms** / p95 **492ms**；strict PASS | loopback | `scripts/perf-p0.mjs --strict` |
| 目标重启恢复 | 重启前回滚 + 重启后重试成功 | loopback | `scripts/perf-p0.mjs` |
| CI | mock + live + 加固 + 浏览器 E2E + 报告 + artifacts | — | GitHub Actions |

性能口径：冷启动**每个样本全新浏览器进程**；热切换同页真实门户 UI。`--strict` 超预算返回非零，且现在要求**重启前回滚与重启后重试同时为真**。远程档案在采样前校验**客户端 + 两个节点的 DNS 解析与 TLS**，并把地址/TLS 明细写入报告；`--validate-only` 可只做拓扑验证。public 拒绝任何私有/loopback 解析，LAN 拒绝 loopback。仅 loopback：本机 headed 与 headless 均通过。**CI 不跑 headed strict 性能门禁，LAN/公网档案仍未测。**

以上结果于 2026-12-24 在运行时基线 `f8d19a0` 上本地测得（Apple M1 Pro、macOS 27.3、Node 24.11、Chrome 159），未沿用 `p0-rc4` 的数字。**冷启动变快来自环境，不是 rc5 的改进**：同机复测 `p0-rc4` headed 得冷 p50 0.21s / p95 0.23s；2026-11-07 的旧记录（headed 冷 p95 3.44s，headless 冷 p95 5.02s、strict FAIL）来自 Chrome 156。冷启动对环境敏感，不能外推到其他设备。

## 3. 外部验证必须记录

1. 检出 RC tag，记录 commit。
2. 按 runbook 执行：[`reproduce-p0.md`](reproduce-p0.md)。
3. 记录：环境（OS/Node/Chrome）、各套件通过数、耗时、commit、失败输出。
4. 性能：运行 `pnpm perf:p0`（有显示环境时可用 headed），记录 N、冷/热 p50/p95、重启恢复。
5. 条件允许时补测 LAN（第二台主机）与公网（部署节点）档案，并标注档案名。
6. 在跟踪 issue [#1](https://github.com/haeliotang/choroweave/issues/1) 评论，或使用外部复现 issue 表单。

## 4. G0 验收清单

| 条件 | 状态 |
|---|---|
| 两个独立 HTTPS 节点 | ✅ |
| 真实双向穿越 10/10 | ✅ loopback |
| 真实 arrive token、重放/过期拒绝 | ✅ |
| 回滚保留源世界 | ✅ |
| mock 22/22 + live 分层报告 | ✅ |
| CI 自动跑双节点 + 浏览器 E2E | ✅ |
| **外部独立复现** | ⬜ 待完成 |
| **LAN + 公网性能档案** | ⬜ 待完成 |
| **规定档案上冷 p95 <5s / 热 p95 <1.5s** | ✅ loopback headed；⬜ LAN/公网 |
| SHP v0.1 最终冻结 | ⬜ 外部反馈后 |
| G0 评审 | ⬜ 目标 2027-01-25 |

## 5. G0 证据包

提议 G0 时使用 [`g0-evidence.md`](g0-evidence.md)：RC 身份、部署信息、外部功能复现、环境相关性能复现、`remoteTopology`、浏览器性能报告、统一一致性报告。**仅 `--validate-only PASS` 不等于性能通过，也不等于端点提供正确的 SHP 服务。** 外部复现必须把功能与性能分开记录。

拓扑验证只证明配置端点的 DNS/TLS 可达与地址分类；不证明浏览器走了预期网络路径，也不证明端点提供正确的 Choroweave 世界。

## 6. 冻结策略

- 运行时与协议文件冻结在 RC 基线；G0 前只允许验证工具、文档与测试修复。
- RC 后任何运行时改动都必须打新 RC tag、重跑全部套件，并在外部复现 issue 中明确说明。
- SHP v0.1 是**候选冻结**；最终冻结在外部反馈之后。G0 前的破坏性变更必须附 ADR 与迁移说明。
- **`p0-rc5` 之后的协议文字澄清：** [ADR-16](decisions/ADR-0016-landing-precedence.md)（2026-12-24）明确了 §6.4 的落点顺序。运行时、schema 与清单均不变，P0 查看器已符合，因此不需要新 RC。
