# 验证报告

对象：SHP v0.2 迁移，已合并到 `main` 的 `ea158ea`，即候选版本 `p0-rc6` 的运行时基线。受测代码提交为 `9e70f12`；它与 `ea158ea` 之间只有本报告不同。日期：2026-12-26，2026-12-27 更新。
本机环境：macOS（Darwin 27.3.0）、Apple M1 Pro、Node 24.11.0 / OpenSSL 3.5.4、Chrome 159、Rust 1.94。
CI 环境：Ubuntu 24.04、Node 24.24.0、Chrome 159，[在 `ea158ea` 上的运行](https://github.com/haeliotang/choroweave/actions/runs/51978308236)。

安全门编号为 CG-0 至 CG-9，与项目自己的“G0 决策门”无关。状态含义：**VERIFIED** 指范围内的检查都已实际运行并通过；**PARTIAL** 指一部分没有验证；**BLOCKED** 指需要外部条件。

## 1. 总体结论

**ESTABLISHED (SCOPED)**

范围是：同一台机器上的两个 P0 节点、Chrome 客户端、`weave-check` 和所有者工具，在 macOS 和 Linux 上各自运行。在这个范围内，内容认证和传输机密性使用后量子算法，密钥和算法都可以更换而不改变身份。浏览器能自动跟随轮换；恢复或更换算法之后需要新版客户端。

范围之外：首次通过 HTTPS 加载客户端、真实网络部署，以及 Chrome 以外的浏览器。见 [`RESIDUAL-RISKS.md`](RESIDUAL-RISKS.md)。

## 2. 安全门

| 门 | 状态 | 证据 | 缺少的部分 |
|---|---|---|---|
| CG-0 资产审计与威胁模型 | VERIFIED | [`CRYPTO-AUDIT.md`](CRYPTO-AUDIT.md)、[`CRYPTO-INVENTORY.json`](CRYPTO-INVENTORY.json)、[`THREAT-MODEL.md`](THREAT-MODEL.md) | 没有第三方审计 |
| CG-1 原语、依赖与策略 | VERIFIED | 签名、ML-KEM-768、AES-256-GCM 和 Argon2id 通过官方向量；门禁核对策略、清单和文件 | 没有使用经 FIPS 140 验证的模块 |
| CG-2 敏捷性与密钥生命周期 | PARTIAL | `agility`、`identity`、`recovery`、`state`、`storage`、`crash` 测试；LIVE-15、24、25；Chrome 实测跟随一次轮换 | 浏览器不能验证恢复，需要新的信任锚（实测会拒绝）；算法更换只在 Node 中测试；没有硬件密钥保护 |
| CG-3 后量子密钥建立与通信 | PARTIAL | LIVE-16、17 直接读取 ServerHello；Chrome 报告 `TLS 1.3 X25519MLKEM768` | 真实部署和反向代理没有测试 |
| CG-4 后量子身份认证与签名 | PARTIAL | 清单、描述符、身份日志和场景的伪造都被拒绝 | 服务器证书和客户端首次加载仍为经典认证，需要外部条件 |
| CG-5 协议、数据与历史连续性 | VERIFIED | v0.1 文档原样保留，并有测试确认它被拒绝；场景文件逐字节不变；身份在轮换和恢复后不变 | – |
| CG-6 对抗验证 | VERIFIED | 三轮对抗复核，确认的问题已修复或列为剩余风险；浏览器测试替换真实响应；六处变异全部被测试发现 | 没有持续模糊测试，没有侧信道测量 |
| CG-7 跨平台、跨语言与性能 | PARTIAL | macOS（Node 24.11.0）与 Linux（Node 24.24.0）结果一致；JavaScript 与 Rust 对同一批向量结论一致；性能见迁移报告 | Firefox 和 Safari 没有运行；只有一台设备的性能数据；用候选版本内的脚本测量，无界面冷启动 7 轮中有 2 轮超出预算（RR-31） |
| CG-8 供应链与持续门禁 | PARTIAL | 门禁在本机和 GitHub CI 通过，文本规则和依赖名称规则先用植入的违规自检；`pnpm audit` 没有已知漏洞 | 没有验证 npm 注册表签名 |
| CG-9 干净环境复现与最终审计 | VERIFIED | 见第 4 节 | CI 是另一台机器，但由本项目配置；没有外部人员复现 |

没有任何一道门标为 NOT APPLICABLE。不适用的单项领域（口令登录、数据库加密、端到端加密、蓝牙、P2P 等）及理由见威胁模型。

## 3. 验收要求对应的测试

| 要求 | 测试 |
|---|---|
| 官方向量 | RFC 10073 附录 E 的 2 个签名；NIST ACVP：ML-DSA-65 15 个、SLH-DSA-SHA2-192s 8 个、ML-KEM-768 20 个，含应当失败的；RFC 9106 §5.3 的 Argon2id；AES-256-GCM 测试用例 14 |
| 两个组件缺一不可 | 分别破坏每个组件的首尾字节；只持有其中一半密钥的伪造 |
| 降级与剥离 | 删除 `proof`、更换算法名、v0.1 文档、只支持 X25519 或 TLS 1.2 的客户端 |
| 重放与回滚 | 旧描述符、旧日志、旧清单、重复的 nonce 和 token、重定向 |
| 密钥被盗与恢复 | 管理密钥被盗后用恢复密钥取回；窃取者的分支被拒绝 |
| 算法更换 | 加入新套件、停用旧套件，身份不变 |
| 崩溃与并发 | 轮换的五个位置上 SIGKILL；四个进程同时争用一个过期的锁 |
| 失败时拒绝 | 平台缺少算法、随机源失败、口令错误、文件权限过宽 |
| 跨语言 | Rust 验证器只依据规范和向量编写 |
| 资源限制 | LIVE-26：64 个连接各请求 8 MB 而不读取，节点内存增长不超过 150 MB（实测 14 MB）；连接数受限，停滞的连接会被关闭 |

## 4. 运行结果

先从仓库克隆到空目录，用 `pnpm install --frozen-lockfile` 安装，再运行全部检查：

| 检查 | 结果 |
|---|---|
| 锁文件安装 | 完成 |
| 密码与供应链门禁 | PASS |
| `pnpm audit` | 没有已知漏洞 |
| 许可证检查、REUSE | 通过 |
| 重新生成世界 | 与提交的文件逐字节相同 |
| 密码层测试 | 53/53 |
| 协议向量，JavaScript | 108/108 |
| 协议向量，Rust | 134/134 |
| `weave-check` 测试 | 14/14；两个世界各 22/22 |
| 节点协议（真实 HTTPS） | 25/25 |
| 节点加固 | 23/23 |
| 源代码链接检查 | PASS |
| 仓库校验 `--strict` | PASS |
| 浏览器，live | PASS：10 次穿越和全部安全检查，汇总为 28/28 |
| 浏览器，本地演示 | PASS：10 次穿越、落点和回滚 |
| 汇总报告 | PASS：44/44、25/25、23/23、28/28 |

**CI（Linux）。** [在 `ea158ea` 上的运行](https://github.com/haeliotang/choroweave/actions/runs/51978308236) 全部通过，各项数目与上表相同。CI 不运行本地演示的浏览器测试，也不运行性能门禁。

**复现手册。** 2026-12-27 在本机另一个全新克隆（提交 `45c39a5`，运行时文件与 `ea158ea` 相同）中按 [`docs/reproduce-p0.md`](../docs/reproduce-p0.md) 逐条执行，功能与安全检查全部通过，数目与上表相同。性能另行测量：有界面通过；无界面用候选版本内的脚本 7 轮中 5 轮通过，用修改后的脚本（关闭 GPU 光栅化）3 轮全部通过，见 [`docs/p0-rc.md`](../docs/p0-rc.md) §2。

**变异验证**（在较早的提交 `0acba1b` 上，被破坏的六处检查此后只有描述符检查变严）**。** 在另一个副本中故意破坏客户端的六处检查：签名结果、场景摘要、发送请求前验证节点、授权应答核对、预取预算、用户手势。浏览器测试对这六处各报告一次失败，其他检查照常通过。

**失败过的运行。** 机器负载很高，此前有三次浏览器测试失败：一次页面加载超过 25 秒，一次测试脚本自身出错，一次两个浏览器测试同时运行（没有保存具体的失败项；单独重跑通过）。为此修正了脚本，并把页面加载的等待上限从 25 秒改为 60 秒。安全断言没有放宽。

Rust 的项数更多，因为它把一条向量中的多项断言分别计数。有三条向量两者都拒绝，但错误码不同（Rust / JavaScript：`E_LOG`/`E_FORMAT`、`E_LOG`/`E_LOG_CHAIN`、`E_ISSUER`/`E_LOG_CHAIN`）。规范没有规定检查顺序，因此不影响结论。

## 5. 如何重现

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm crypto:gate && pnpm test:crypto && pnpm test:p0 && pnpm validate
```

```bash
cargo run --locked --release --manifest-path conformance/rust-verifier/Cargo.toml -- fixtures/shp-0.2
```

```bash
pnpm build && pnpm tls:fixture && pnpm test:live && pnpm test:hardening && pnpm test:source && P0_LIVE=1 pnpm test:e2e
```

浏览器测试需要 Chrome，以及空闲的 8443 和 8444 端口。

## 6. 这些结果不能证明什么

- 测试通过不是安全证明，也不能发现所有实现错误。
- 审计和复核由 AI 代理完成，不能代替独立的安全审计。
- 浏览器测试允许测试证书，因此不能证明证书检查；该检查由 LIVE-18 和 LIVE-19 证明。
- 官方向量测试的是 Node 中的 OpenSSL。Chrome 的实现只通过浏览器测试间接验证。
