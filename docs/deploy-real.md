# 在真实主机上运行双节点（SHP v0.2）

> 范围：如何在 LAN 或公网主机上运行双节点握手。
> English (primary): [`en/deploy-real.md`](en/deploy-real.md)
> **尚未实际执行。** 这些步骤只在本机回环上测试过，代理配置是未经测试的示例。RC5（SHP v0.1）的流程请查看 tag `p0-rc5` 中的本文件；其证据不适用于 v0.2。

## 1. 谁持有哪把密钥

| 主机 | 得到 | 绝不得到 |
|---|---|---|
| 所有者机器 | `identity.mjs` 的状态目录；恢复密钥放到离线存储 | – |
| 节点 | 仅 `current/server/`：节点密钥、身份日志、pin、已签名的世界 | 管理、作者或恢复密钥；其他节点的密钥；CA 密钥 |
| 浏览器 | 编译进信任锚的客户端 | 任何私钥 |

不要把 `.p0-tls/` 复制到主机上，它只是回环测试夹具。

## 2. 创建身份（所有者机器）

每个世界目录需要一份 `world.json`，其中的 `id`、`author.did` 和 `portals[].target` 已写入最终主机名。签名后的字节不会再被改写。

```bash
umask 077; for f in owner node recovery; do openssl rand -base64 32 > $f.pass; done
```

```bash
node scripts/identity.mjs init --state ./alice-state --id did:web:alice.example.org \
  --recovery-out /Volumes/offline/alice.recovery.key.json \
  --world pixel-rooftop=./bundles/pixel-rooftop --passphrase-file owner.pass \
  --node-passphrase-file node.pass --recovery-passphrase-file recovery.pass
```

只有 `node.pass` 会放到节点上。节点口令如果与另外两个相同，工具会拒绝。`recovery.pass` 要与恢复密钥分开存放。

导出给客户端用的信任锚：

```bash
node scripts/identity.mjs export-pin --state ./alice-state --days 90
```

把所有身份的信任锚放进一个文件 `{"trust":1,"anchors":[…]}`，并用它构建客户端：

```bash
CHOROWEAVE_TRUST_FILE=./trust.json pnpm build
```

产物在 `apps/playground/dist-live`。信任锚到期之前以及每次恢复之后都要重新构建。

## 3. 启动节点

把 `alice-state/current/server/` 的内容复制到节点，只允许服务用户读取。提供客户端的节点还需要 `apps/playground/dist-live`。然后用 Node 24.24.0 或更新版本运行：

```bash
node scripts/serve-node.mjs --state /srv/choroweave/server --host 0.0.0.0 --port 443 \
  --cert /etc/tls/fullchain.pem --key /etc/tls/privkey.pem --passphrase-file /run/secrets/node \
  --client-dist apps/playground/dist-live
```

这是最简单的安全方案：节点自己终止 TLS，只接受使用 X25519MLKEM768 的 TLS 1.3。轮换、发布或更换证书后要重启节点。

## 4. 放在反向代理后面

此时代理是 TLS 端点，因此**必须由代理**强制使用该组，否则被录制的流量无法抵御量子计算机。上游证书校验要保持开启。

nginx，使用 OpenSSL 3.5 或更新版本构建：

```nginx
server {
  listen 443 ssl;
  server_name alice.example.org;
  ssl_certificate     /etc/tls/fullchain.pem;
  ssl_certificate_key /etc/tls/privkey.pem;
  ssl_protocols       TLSv1.3;
  ssl_ecdh_curve      X25519MLKEM768;
  location / {
    proxy_pass https://127.0.0.1:9443;
    proxy_ssl_protocols TLSv1.3;
    proxy_ssl_conf_command Groups X25519MLKEM768;
    proxy_ssl_server_name on;
    proxy_ssl_name alice.example.org;
    proxy_ssl_verify on;
    proxy_ssl_trusted_certificate /etc/tls/upstream-ca.pem;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

Caddy 2.10 或更新版本：站点使用 `tls … { protocols tls1.3; curves x25519mlkem768 }`，上游使用 `tls_server_name` 和 `tls_trust_pool`。绝不要使用 `tls_insecure_skip_verify`。

节点以 `--port 9443 --trusted-proxy 127.0.0.1` 启动。不加该参数时，所有访客会共用一份限流额度。代理不得压缩、改写或缓存响应。

## 5. 从外部检查

第一条命令必须成功，后两条必须失败。它们需要 OpenSSL 3.5 的命令行；macOS 自带的 `openssl` 是 LibreSSL，做不到。

```bash
openssl s_client -connect alice.example.org:443 -tls1_3 -groups X25519MLKEM768 </dev/null
```

```bash
openssl s_client -connect alice.example.org:443 -tls1_3 -groups X25519 </dev/null
```

```bash
openssl s_client -connect alice.example.org:443 -tls1_2 </dev/null
```

然后用 `P0_PERF_REMOTE=1` 运行浏览器测量，变量见 [`scripts/perf-p0.mjs`](../scripts/perf-p0.mjs)。使用私有 CA 时还要把 `P0_PERF_CA` 设为其证书。校验使用本机的 DNS 或 hosts 文件；`P0_HOST_RESOLVER` 只影响 Chrome。`--validate-only` 只证明 DNS 与 TLS 可用。

## 6. 公网主机的已知限制

P0 查看器仍然只打开两个固定世界（`apps/playground/src/main.js` 中的 `LIVE`：`alice.example:8443` 和 `hana.example:8444`）。因此 LAN 测试必须用这些名称和端口代替 §2 与 §3 中的：身份为 `did:web:alice.example%3A8443` 和 `did:web:hana.example%3A8444`，所有清单的 URL 与 issuer 使用同样的端口，证书来自浏览器信任的私有 CA，并把两个名字映射到主机。公网域名需要对查看器做一处小改动来选择起始世界，这不属于本次安全工作。

## 7. 检查清单

- [ ] 恢复密钥已离线保存，并有第二份副本。
- [ ] 没有任何主机持有 `owner/` 目录或 CA 密钥。
- [ ] 只开放 TLS 端口；内部节点端口只监听回环。
- [ ] 时钟已同步。描述符允许 120 秒偏差。
- [ ] 信任锚的到期日已记入日历。
- [ ] 日志中不含 arrive token 或 secret。
- [ ] 已设置限额：`P0_RATE_LIMIT`（每 10 秒 60 次）、`P0_SESSION_QUOTA`（每 10 分钟 3 次）、`P0_TOKEN_TTL_MS`（5000）。

作为 G0 证据时，按 [`g0-evidence.md`](g0-evidence.md) 记录拓扑、证书签发者、TLS 组、提交和结果。
