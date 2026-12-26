# P0 实现状态（2026-11-07）

> 范围：**P0-1**（两个世界 + 运行时）、**P0-2**（真实双节点 HTTPS 握手 + 加固）、**P0-3**（统一一致性报告）、**P0-4**（外部复现 runbook；外部执行仍待完成）。
> **P0 验收（外部复现 + LAN/公网性能证据）尚未达成**，G0 仍未授予，目标日期 **2027-01-25**。工程实现已完成；RC/验收分离见 [`p0-rc.md`](p0-rc.md)。候选 tag：`p0-rc6`（运行时基线 `ea158ea`，SHP v0.2）。
> English (primary): [`en/p0-status.md`](en/p0-status.md)

## 已实现

| 构件 | 位置 | 状态 |
|---|---|---|
| 两个确定性手搭世界 | `worlds/*`、`scripts/build-p0-worlds.mjs` | 完成 |
| Babylon.js 9.x 查看器（WebGL2）、第一人称 | `apps/playground/` | 完成 |
| 门户确认 → arrive token → 原子切换 → 回滚 | `apps/playground/src/main.js` | 完成 |
| SHP v0.2 安全层：混合签名、身份日志、加密的密钥存储 | `packages/crypto/`、[`09`](09-shp-v0.2-security.md) | 完成 |
| 两个独立 HTTPS 节点、签名描述符、仅 TLS 1.3 与 X25519MLKEM768 | `scripts/serve-node.mjs`、`scripts/tls-fixture.mjs` | 完成 |
| 编译进 live 客户端、带有效期的信任锚 | `.p0-tls/trust.json`（生成）、`apps/playground/vite.config.js` | 完成 |
| 一次性 `arrive` token（世界/会话/nonce/有效期，并绑定客户端秘密） | `scripts/serve-node.mjs` | 完成 |
| 限流、会话配额、room-full、私有世界 | `scripts/serve-node.mjs`（`P0_RATE_LIMIT`、`P0_SESSION_QUOTA`、`--room-full`、`--private`） | 完成 |
| 身份工具：创建、轮换、恢复、发布世界 | `scripts/identity.mjs` | 完成 |
| 一键启动双节点 | `scripts/p0-up.mjs`（`pnpm p0:up`） | 完成 |
| Mock 一致性（22 条 × 2 世界） | `packages/check/` | 完成 |
| Live 节点 / 加固 / 浏览器套件 | `scripts/live-conformance.mjs`、`node-hardening.mjs`、`e2e-p0.mjs` | 完成 |
| 统一一致性报告 | `scripts/p0-report.mjs`、`artifacts/p0-conformance.{json,md}` | 完成 |
| 覆盖矩阵（22 条 × 层级） | `fixtures/p0/coverage.json` | 完成 |
| 外部复现 runbook + 预检 | `docs/en/reproduce-p0.md`、`scripts/repro-check.mjs` | 就绪 |
| CI：密码门禁与向量 + mock + live + 加固 + 浏览器 E2E + 报告 | `.github/workflows/p0.yml` | 完成 |

## 复现

```bash
pnpm install && pnpm run worlds:build && pnpm build && pnpm tls:fixture
mkdir -p .p0-reports
pnpm crypto:gate && pnpm test:crypto           # 53/53，向量 108/108
pnpm test:p0                                   # mock 44/44
node scripts/live-conformance.mjs --json-out .p0-reports/live-node.json
node scripts/node-hardening.mjs --json-out .p0-reports/live-hardening.json
P0_LIVE=1 P0_REPORT_OUT=.p0-reports/live-browser.json node scripts/e2e-p0.mjs
node scripts/p0-report.mjs                     # 统一 mock/live 报告
# 手工检查：pnpm p0:up
```

完整外部复现步骤：[`reproduce-p0.md`](reproduce-p0.md)。

## 工程完成 vs G0 验收

| 状态 | 含义 |
|---|---|
| **工程：完成** | P0-1…P0-4 工具已实现；CI 绿；mock/live 分层套件通过 |
| **G0 验收：未授予** | 缺外部复现；LAN/公网性能档案未测；冷启动证据仅 loopback |

## 结果（`p0-rc6` 候选，`ea158ea`，本地）

| 套件 | 结果 | 层级 |
|---|---|---|
| `pnpm test:p0` | **44/44**（2 世界 × 22） | mock |
| `test:crypto` | **53/53**；向量 JavaScript **108/108**，Rust **134/134** | unit / 跨语言 |
| `live-conformance` | **25/25** | live（严格 CA） |
| `node-hardening` | **23/23**（各项限制、私有世界、恶意请求、轮换、恢复、停滞连接） | live |
| `P0_LIVE=1 e2e-p0` | **28/28**（10 次穿越、6 项行为检查、12 项安全检查） | live 浏览器 |
| 统一报告 | PASS | mock + live，分层标注 |
| 性能（headed，Metal，采样，strict） | 冷 p50 **0.24s** / p95 **0.25s**；热 p50 **47ms** / p95 **62ms**；strict PASS；重启恢复 PASS | loopback，冷 10 / 热 20 次 |
| 性能（headless SwiftShader，采样，strict） | 冷 p50 **2.50s** / p95 **2.65s**；热 p50 **292ms** / p95 **492ms**；strict PASS；重启恢复 PASS | loopback，冷 10 / 热 20 次 |

冷启动为**每个样本全新浏览器进程**；热切换为同一页面、真实门户 UI。**`--strict` 在超预算/重启失败时返回非零**：本机 headed 与 headless loopback 均通过；与 2026-11-07 旧数字的差异来自环境，见 [`p0-rc.md`](p0-rc.md) §2。LAN/公网档案**未测**；需 `P0_PERF_REMOTE=1` 与真实非 loopback 部署，脚本会校验（public 拒绝私有/loopback 主机）。历史基线（2026-11-07）：`fixtures/p0/perf-baseline.json`；工具：`pnpm perf:p0 --strict`。

## 覆盖：mock vs live

[`fixtures/p0/coverage.json`](../fixtures/p0/coverage.json) 把 22 条用例映射到各套件。当前 live 覆盖：
- live-node：身份日志、描述符、已签名清单、场景摘要、token 签发/消费/重放/过期与秘密绑定、错误世界、不可达、超时、信任不匹配、混合 TLS 组、拒绝降级。
- live-hardening：限流、会话配额、连接限制、room-full、私有世界、恶意请求、密钥轮换、被盗后恢复。
- live-browser：UI 确认、10 次穿越、回滚、手势守卫、room-full 回退、预取预算、白名单，拒绝伪造的清单、场景、节点与授权，跟随轮换。
- 仅 mock：未知字段容忍、id/URL 不匹配、无门户查看器、未签名世界、版本不匹配、转义、环路守卫。

**不要把 "22/22" 读成 22 条 live 用例**；22 条是 mock 权威套件，统一报告会明确标注层级。

## 安全/信任说明

- 夹具证书、身份与 `trust.json` 均为一次性测试材料，生产不可复用；见 [`deploy-real.md`](deploy-real.md)。
- 浏览器 E2E 对两张夹具叶子证书做 Chrome SPKI pin，**没有**使用 `--ignore-certificate-errors`；Node 套件严格校验 CA 链。
- 生产仍阻止公网世界 URL 解析到 localhost/私有网段（SSRF / DNS 重绑定）；`.example` + loopback 是显式测试例外。
- 节点具备按客户端限流（默认 60/10s；IPv6 按 /64）、连接限制、按会话 token 配额（默认 3/10min）与一次性 token；滥用分析属于后续工作。
- 已知局限见 [`RESIDUAL-RISKS.md`](../security/RESIDUAL-RISKS.md)。没有做过独立审计。TLS 证书与客户端首次加载仍依赖经典签名。
- 测试基础设施：strict 性能门禁（冷/热预算 + 回滚**与**重试）；远程 LAN/公网档案采样前校验客户端 + 两节点的 DNS/TLS 并记录地址/TLS；端口冲突只检测报错，不杀无关进程。CI 只跑功能套件，不跑 headed strict 性能门禁。

## P0-4 剩余

1. 由**未参与开发**的开发者完成外部复现（runbook 已就绪，跟踪 issue [#1](https://github.com/haeliotang/choroweave/issues/1)；执行待完成）。
2. 在规定的硬件/网络档案上补测 **LAN 与公网性能**；loopback 采样已满足冷/热目标与重启恢复，但不能替代这些档案。
3. 然后冻结 SHP v0.2，复核覆盖矩阵并评估 G0。
