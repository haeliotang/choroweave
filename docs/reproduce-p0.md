# 复现 P0（外部复现 runbook）

> 读者：**从未参与 choroweave** 的开发者。目标：在约 30 分钟内跑通双节点 live 握手并回报结果。这是 P0-4 门禁；在记录至少 1 次外部复现之前，G0 不授予。
> English (primary): [`en/reproduce-p0.md`](en/reproduce-p0.md)

## 1. 预检（2 分钟）

```bash
git clone https://github.com/haeliotang/choroweave.git
cd choroweave
git checkout p0-rc6
node scripts/repro-check.mjs
```

需要 Node ≥ 24.8（推荐 24.24.0）、pnpm 10.x、`openssl`、空闲的 8443/8444 端口，以及 Web Crypto 支持 ML-DSA 的 Chrome（用 Chrome 159 测试过）。Firefox 与 Safari 暂不支持。全新克隆时，“TLS fixture present” 和 “built client” 两行会失败；完成第 2 步后再运行一次，此时各行都必须通过。

## 2. 安装与构建（3–5 分钟）

```bash
pnpm install
pnpm run worlds:build
pnpm build
pnpm tls:fixture
```

`tls:fixture` 在 `.p0-tls/`（gitignored）生成一次性本地 CA、`alice.example`/`hana.example` 证书（有效 3 天，再次运行即可续期）、测试身份与 `trust.json`。**这些密钥仅用于测试，不得用于生产。**

## 3. 自动化验证（5–10 分钟）

> 候选运行时基线：`ea158ea`（tag `p0-rc6`）。请记录实际测试的 commit。

在 Linux 上先设置浏览器路径，例如 `export CHROME_PATH=/usr/bin/google-chrome`。

```bash
mkdir -p .p0-reports
pnpm crypto:gate             # 密码与供应链规则
pnpm test:crypto             # 密码层 53/53，协议向量 108/108
pnpm test:p0                 # mock 一致性：44/44（2 个世界 × 22）
node scripts/live-conformance.mjs --json-out .p0-reports/live-node.json
node scripts/node-hardening.mjs --json-out .p0-reports/live-hardening.json
# 可选，需要 Rust：cargo run --locked --release --manifest-path conformance/rust-verifier/Cargo.toml -- fixtures/shp-0.2   # 134/134
P0_LIVE=1 P0_REPORT_OUT=.p0-reports/live-browser.json node scripts/e2e-p0.mjs
node scripts/p0-report.mjs
pnpm perf:p0 --strict        # 采样冷/热切换与目标重启恢复；超预算返回非零
# 有显示环境时：P0_HEADED=1 pnpm perf:p0 --strict   （先关闭其他高负载程序）
# LAN/公网（需真实部署；校验客户端 + 两节点 DNS/TLS；public 拒绝私有/loopback）：
# P0_PERF_REMOTE=1 P0_PERF_PROFILE=lan P0_URL=https://... P0_NODE_A_ORIGIN=https://... P0_NODE_B_ORIGIN=https://... node scripts/perf-p0.mjs --validate-only
```

预期：

| 套件 | 预期 |
|---|---|
| 密码门禁 | `CRYPTO GATE: PASS` |
| 密码层 / 向量 | 53/53 / 108/108 |
| mock | 44/44 |
| live-node | 25/25 |
| live-hardening | 23/23 |
| live-browser | 统一报告中为 28/28（套件自身输出 `10/10 jumps`） |
| report | `REPORT: PASS` |

浏览器套件会用夹具的信任锚构建 live 客户端，并自行启动两个 HTTPS 节点；通过 Chrome host-resolver 映射 `.example`，并对两张夹具叶子证书做 **SPKI pin**（不是全局 `--ignore-certificate-errors`）。Node 侧套件严格校验 CA 链。

## 4. 真实部署（LAN / 公网）

见 [`deploy-real.md`](deploy-real.md)。这些步骤还没有在真实主机上运行过。**LAN** 验证需要该文列出的固定主机名、端口与身份；**公网** 域名需要对查看器做小改动，因而需要新 RC，因为查看器打开的是两个固定世界。

## 5. 手工检查（可选，5 分钟）

```bash
pnpm p0:up
# 另一个终端：hosts 映射 + 信任/pin 证书，或复用自动化浏览器参数
# 客户端：https://alice.example:8443/
# 需要用 OpenSSL 3.5 或更新版本构建的 curl；macOS 自带的 curl 不能协商 X25519MLKEM768
curl --cacert .p0-tls/ca.crt --resolve alice.example:8443:127.0.0.1 \
  https://alice.example:8443/.well-known/weave-node.json
```

操作：`WASD`、鼠标拖拽、`E` 检查/进门、`Esc` 取消。

## 6. 回报

打开 **External reproduction (P0)** issue 表单（或直接在跟踪 issue <https://github.com/haeliotang/choroweave/issues/1> 下评论），附上：
- commit 与日期；
- OS/Node/Chrome 版本；
- 各套件通过数/失败数及错误文本；
- 实际耗时；
- 文档缺口。

如果某条命令失败，请贴出完整命令与输出——这是最有价值的贡献。

## 7. 故障排查

| 症状 | 处理 |
|---|---|
| 8443/8444 `EADDRINUSE` | 先停掉已有 P0 节点，每次只跑一个套件；测试工具只检测冲突，不会杀无关进程 |
| 证书错误 | 重新 `pnpm tls:fixture`；它会续期过期证书并保留身份 |
| `repro-check` 报告缺少构建好的客户端 | 运行 `pnpm build` |
| `E_ALG_UNAVAILABLE` | 浏览器没有 ML-DSA，请用当前版本的 Chrome |
| E2E 找不到 Chrome | 设置 `CHROME_PATH` |
| `.p0-tls/` 中的测试身份损坏 | `pnpm tls:fixture --reset` 生成新的测试身份，然后重跑套件 |

> `.example` 名称与 loopback 映射仅用于测试。客户端拒绝世界 URL 中的 IP 地址和本地主机名，但不检查公共名称解析到哪个地址（见 [`RESIDUAL-RISKS.md`](../security/RESIDUAL-RISKS.md) 的 RR-12）。
