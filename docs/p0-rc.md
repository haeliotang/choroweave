# P0 Release Candidate 与外部验证（2026-12-27）

> **运行时基线：** `ea158ea`（2026-12-26，ADR-17）。**RC tag：** `p0-rc6`，打在准备本页的那次改动的合并提交上，可用 `git rev-parse p0-rc6^{commit}` 查看。它取代 `p0-rc5`（基线 `f8d19a0`），原因是 [ADR-17](decisions/ADR-0017-crypto-agility-and-hybrid-signatures.md) 改了协议、查看器、节点、schema 与已签名的世界。用 `git diff ea158ea..p0-rc6 -- apps packages worlds schemas scripts/serve-node.mjs scripts/tls-fixture.mjs scripts/identity.mjs scripts/lib package.json pnpm-lock.yaml` 核对，结果必须为空。`p0-rc5` 及更早 tag 保留为历史 RC，其证据不覆盖本版本。
> **SHP v0.2：** 候选冻结——外部验证完成前**不是最终冻结**。它由 [`09`](09-shp-v0.2-security.md) 和 [`04`](04-spatial-hyperlink-protocol.md) 中未被 09 取代的部分组成。
> G0：**未授予**。目标日期 **2027-01-25**。
> English (primary): [`en/p0-rc.md`](en/p0-rc.md)

## 1. 状态拆分

| 状态 | 含义 |
|---|---|
| **工程：完成** | P0-1…P0-4 实现与工具完成；mock/live 套件通过；`ea158ea` 上 [CI 绿](https://github.com/haeliotang/choroweave/actions/runs/51978308236) |
| **RC：候选** | 运行时基线冻结在 `ea158ea`；外部反馈前不加新功能 |
| **G0 验收：未授予** | 缺外部复现；缺 LAN/公网性能档案 |

P0 现在处于 **Release Candidate / External Validation**，不是功能开发阶段。范围冻结：不接生成模型、不做多人同步、不做 Agent、不做中心化发现。

## 2. 证据台账

| 证据 | 结果 | 层级 | 位置 |
|---|---|---|---|
| Mock 一致性 | **44/44**（2 世界 × 22） | mock | `pnpm test:p0` |
| Live 节点协议（身份日志、描述符、token 绑定、TLS 组、拒绝降级） | **25/25** | live | `scripts/live-conformance.mjs` |
| Live 加固 | **23/23**（各项限制、私有世界、恶意请求、密钥轮换、恢复、停滞连接） | live | `scripts/node-hardening.mjs` |
| Live 浏览器 E2E | **28/28**（10 次穿越、6 项行为检查、12 项安全检查，例如拒绝伪造） | live-browser | `scripts/e2e-p0.mjs` |
| 密码层测试 | **53/53** | unit | `pnpm test:crypto` |
| 协议向量 | JavaScript **108/108**，Rust **134/134** | 跨语言 | `fixtures/shp-0.2/`、`conformance/rust-verifier/` |
| 统一报告 | PASS，层级分离 | mock + live | `pnpm report:p0` |
| 覆盖矩阵 | 22 条 × 层级；7 条 mock-only 已披露 | — | `fixtures/p0/coverage.json` |
| 性能 — headed loopback（strict） | 冷 p50 **0.17 s** / p95 **0.21 s**；热 p50 **44 ms** / p95 **47 ms**；strict PASS（1 轮） | loopback | `scripts/perf-p0.mjs --strict` |
| 性能 — headless loopback，标签内的脚本（strict） | ⚠️ **4 轮中 2 轮通过**；冷 p95 为 2.76 至 **5.33 s**，两次超出 5 s 预算；热 p95 为 0.38 至 0.87 s | loopback | `p0-rc6` 的 `scripts/perf-p0.mjs --strict` |
| 性能 — headless loopback，标签之后修改的脚本（strict） | **3 轮全部通过**；冷 p95 为 0.70 至 0.83 s；热 p95 为 0.43 至 0.66 s。**条件不同：关闭 GPU 光栅化**，见下文 | loopback | `main` 的 `scripts/perf-p0.mjs --strict` |
| 目标重启恢复 | 重启前回滚 + 重启后重试成功，每一轮都如此 | loopback | `scripts/perf-p0.mjs` |
| CI（Ubuntu 24.04、Node 24.24.0、Chrome 159） | 以上全部功能套件，加密码门禁与 `pnpm audit`；**不含** strict 性能 | — | GitHub Actions |

性能口径：冷启动**每个样本全新浏览器进程**；热切换同页真实门户 UI。`--strict` 超预算返回非零，且现在要求**重启前回滚与重启后重试同时为真**。远程档案在采样前校验**客户端 + 两个节点的 DNS 解析与 TLS**，并把地址/TLS 明细写入报告；`--validate-only` 可只做拓扑验证。public 拒绝任何私有/loopback 解析，LAN 拒绝 loopback。CI 不测量其中任何档案。

2026-12-27 在运行时基线 `ea158ea` 上测量（Apple M1 Pro、macOS 27.3、Node 24.11、Chrome 159；每轮冷 10 次、热 20 次）。首轮 headless 未通过后，`p0-rc5` 与 `p0-rc6` 交替运行，各三轮。轮数事先确定，每一轮都列在下面。数值为 p50 / p95：

| Headless 轮次 | `p0-rc5` 冷（s） | `p0-rc5` 热（s） | `p0-rc6` 冷（s） | `p0-rc6` 热（s） |
|---|---|---|---|---|
| 首轮 | – | – | 2.55 / **5.33**，未通过 | 0.27 / 0.38 |
| 第 1 轮 | 2.43 / 2.47 | 0.40 / 0.49 | 2.49 / **5.20**，未通过 | 0.60 / 0.87 |
| 第 2 轮 | 2.69 / 2.85 | 0.80 / 1.22 | 2.31 / 2.76 | 0.32 / 0.48 |
| 第 3 轮 | 2.53 / 2.95 | 0.32 / 0.49 | 2.60 / 2.84 | 0.43 / 0.52 |

**Headless 冷启动不能稳定达到预算，两次未通过的直接原因没有记录到（见下文的诊断）。** Headless Chrome 在 CPU 上做软件渲染。各轮 headless 开始时平均负载低于 7，但其他程序仍在活动，运行结束时负载为 5 至 16。headed 那一轮开始时负载为 11。另做了一次诊断，两个版本分块交替，各冷启动 40 次：中位数相同（均为 2.32 s）；唯一超过 5 s 的样本来自 `p0-rc5`（9.4 s，当时负载超过 50），`p0-rc6` 最慢为 2.98 s。因此没有迹象表明通常的启动变慢，但不能排除 `p0-rc6` 的慢样本更多。不要外推到其他设备。

**诊断（2026-12-27，打标签之后）。** Headless 冷启动的大部分时间不在客户端。使用软件 GL 时，Chrome 先在 CPU 上绘制自己的窗口。在两份 trace 中，这使 GPU 主线程先忙了 1.4 和 1.9 s，页面的第一项 WebGL 工作才开始；随后还要编译着色器。在正常优先级的 34 次冷启动中，GPU 进程用了 3.6 至 5.1 s 的 CPU 时间，页面进程（包括验证签名）最多用 0.5 s。因此 Chrome 得不到足够的 CPU 时，启动就可能超过 5 s：把 Chrome 固定在最低优先级，3 次启动都用了 10 至 13 s。未通过的两轮没有保存逐样本数据，所以这是对它们最可能的解释，没有得到证明。

**脚本修改。** `scripts/perf-p0.mjs` 现在于 headless 运行时关闭 GPU 光栅化，并记录浏览器参数、每个样本和负载。预算不变。运行时文件与 `p0-rc6` 相同，但标签内仍是旧脚本。两种条件的结果不能互相比较，`P0_PERF_GPU_RASTER=1` 恢复旧条件。两种条件交替运行，各三轮，轮数事先确定；数值为 p50 / p95，单位秒，负载为 6 至 11：

| Headless 轮次 | 关闭 GPU 光栅化：冷 | 热 | 开启（旧条件）：冷 | 热 |
|---|---|---|---|---|
| 1 | 0.67 / 0.70 | 0.33 / 0.66 | 1.68 / 2.36 | 0.29 / 0.50 |
| 2 | 0.69 / 0.75 | 0.32 / 0.49 | 2.43 / 2.50 | 0.41 / 0.51 |
| 3 | 0.67 / 0.83 | 0.25 / 0.43 | 2.32 / 2.41 | 0.28 / 0.47 |

六轮全部通过，因此旧条件对这一运行时累计为 7 轮中 5 轮通过。另有一轮 headed 也通过：冷 p95 0.24 s，热 p95 55 ms。

## 3. 外部验证必须记录

1. 检出 RC tag，记录 commit。
2. 按 runbook 执行：[`reproduce-p0.md`](reproduce-p0.md)。
3. 记录：环境（OS/Node/Chrome；Chrome 的 Web Crypto 必须支持 ML-DSA）、各套件通过数、耗时、commit、失败输出。
4. 性能：运行 `pnpm perf:p0 --strict`（有显示环境时加 `P0_HEADED=1`），记录 N、冷/热 p50/p95、重启恢复。LAN/公网先运行 `P0_PERF_REMOTE=1 P0_PERF_PROFILE=lan P0_URL=... P0_NODE_A_ORIGIN=... P0_NODE_B_ORIGIN=... node scripts/perf-p0.mjs --validate-only`，再去掉 `--validate-only` 重跑（public 拒绝私有/loopback 解析）。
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
| **规定档案上冷 p95 <5s / 热 p95 <1.5s** | ✅ loopback headed；✅ loopback headless，关闭 GPU 光栅化（3 轮中 3 轮）；⚠️ 开启时（7 轮中 5 轮）；⬜ LAN/公网 |
| SHP v0.2 最终冻结 | ⬜ 外部反馈后 |
| G0 评审 | ⬜ 目标 2027-01-25 |

## 5. G0 证据包

提议 G0 时使用 [`g0-evidence.md`](g0-evidence.md)：RC 身份、部署信息、外部功能复现、环境相关性能复现、`remoteTopology`、浏览器性能报告、统一一致性报告。**仅 `--validate-only PASS` 不等于性能通过，也不等于端点提供正确的 SHP 服务。** 外部复现必须把功能与性能分开记录。

拓扑验证只证明配置端点的 DNS/TLS 可达与地址分类；不证明浏览器走了预期网络路径，也不证明端点提供正确的 Choroweave 世界。

## 6. 冻结策略

- 运行时与协议文件冻结在 RC 基线；G0 前只允许验证工具、文档与测试修复。
- SHP 信任锚会过期。夹具自行生成信任锚（90 天）与证书（3 天），它们不属于 RC。
- RC 后任何运行时改动都必须打新 RC tag、重跑全部套件，并在外部复现 issue 中明确说明。
- SHP v0.2 是**候选冻结**；最终冻结在外部反馈之后。G0 前的破坏性变更必须附 ADR 与迁移说明。
- `p0-rc6` 已包含 [ADR-16](decisions/ADR-0016-landing-precedence.md) 明确的 §6.4 落点顺序；该文写于 `p0-rc5` 之后。
