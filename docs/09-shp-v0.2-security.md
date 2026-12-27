# SHP v0.2 安全修订

> 状态：**v0.2 release candidate**（`p0-rc6`，候选冻结；2026-12-26，[ADR-17](decisions/ADR-0017-crypto-agility-and-hybrid-signatures.md)）。规范许可证：CC-BY-4.0。
> SHP v0.1 作为历史规范保留。v0.2 实现拒绝 v0.1 文档。v0.1 的签名和验收证据不沿用到 v0.2。
> 英文版：[`en/09-shp-v0.2-security.md`](en/09-shp-v0.2-security.md)。本页为中文版，两者不一致时以英文版为准。

MUST、SHOULD 和 MAY 的含义同 RFC 2119。

**本文替换 [`04-spatial-hyperlink-protocol.md`](04-spatial-hyperlink-protocol.md) 的以下内容：** §4.1（URL 规范化、查询串、端口）、§4.2、§5.1（`signature`、`author.jwk`、`bundleDigest`、`entry.sha256`）、§5.4 和 §6.1（`target.sha256`）、§7.5（arrive 的绑定方式）、§6.4 落点顺序中使用 arrive `spawn` 的那一步、§8.1、§8.2、§8.3 中关于未签名世界和可选签名的全部内容、§9.3（描述符有效期）、§9.4（按 `target.sha256` 查找）、§10，以及一致性用例 WC-SHP-003、004、005、009、012、018 和 019。04 允许在没有节点文档或没有签名时继续进入，v0.2 不允许。

## 1. 套件与策略

只有验证方自己的策略针对某一用途列出了某个算法，该算法才能用于该用途。文档只指明密钥，从不选择算法。

| 套件 id | 构造 | 标准 | 用途 |
|---|---|---|---|
| `MLDSA65-Ed25519-SHA512` | 复合签名；**两个**组件都必须验证通过 | FIPS 204、RFC 8032、RFC 10073（`id-MLDSA65-Ed25519-SHA512`） | `identity-admin`、`node`、`author` |
| `SLH-DSA-SHA2-192s` | 无状态哈希签名，pure 模式 | FIPS 205 | 仅 `recovery` |
| `X25519MLKEM768` | TLS 1.3 密钥协商，码点 0x11EC | FIPS 203、RFC 10024 | 传输 |
| `SHA-384`、`SHA-256` | 由字段固定，见 §2 | FIPS 180-4 | 摘要 |

策略状态有 `allowed`（允许）、`verify-only`（已弃用，仅可验证）和 `forbidden`（禁止）。未列出的一律禁止。现行策略见 [`CRYPTO-POLICY.md`](../security/CRYPTO-POLICY.md)。

RFC 10073 是为 X.509 编写的。SHP 原样采用它的签名构造以及原始密钥和签名编码，但不使用它的证书。SHP 不自行定义任何签名组合方式。

## 2. 编码

- **签名文档**以 RFC 8785（JCS）形式提供。验证方严格解码 UTF-8，解析后重新规范化；如果结果与收到的字节不同，MUST 拒绝该文档。孤立代理项（lone surrogate）、非有限数值、`-0`、数值为整数且超出 ±(2^53−1) 的数（无论写法）、超过 64 层的数组和对象嵌套，以及成员名 `__proto__`，都是错误。
- **大小上限。** 身份日志 1 MiB；描述符和清单 64 KiB；场景 64 MiB。上限在读取过程中就生效。
- **base64url** 不带填充，不含其他字符，尾部多余位为零，长度与预期完全一致。
- **摘要**写作 `<算法名>:<小写十六进制>`。算法由字段固定：`entry.digest` 和 `proofHash` 用 SHA-256；`kid`、`prev`、`head` 和 `worlds[].digest` 用 SHA-384。出现其他前缀即为错误。
- **时间戳**的格式必须是 `YYYY-MM-DDTHH:MM:SSZ`，并且是真实存在的日历时间。没有闰秒 `:60`。
- **原始公钥与签名。** 复合：先是 ML-DSA-65 部分，后接 Ed25519 部分；公钥 1952 + 32 字节，签名 3309 + 64 字节。SLH-DSA-SHA2-192s：公钥 48 字节，签名 16 224 字节。
- **`kid`** 是 `{"alg","pub"}` 的 JCS 形式的 SHA-384 摘要。算法是 id 的一部分，因此一把密钥不能被当作另一种算法的密钥来解读。验证方 MUST 重新计算它。

## 3. 签名文档

```json
"proof": { "kid": "sha384:…", "issuer": "did:web:alice.example", "created": "…Z", "expires": "…Z", "value": "base64url" }
```

- **被签名的字节：** 整份文档的 JCS，包含去掉 `value` 成员后的 `proof`。因此 `proof` 的每个字段都受到认证。
- **上下文（context）**是一个 ASCII 字符串，作为 RFC 10073 的 `ctx` 传入；使用 SLH-DSA 时则作为 FIPS 205 的 context 传入：

| 类型 | 上下文 | 密钥用途 | `expires` |
|---|---|---|---|
| `node-descriptor` | `SHP/0.2/node-descriptor` | `node` | 必填，最多比 `created` 晚 15 分钟 |
| `world-manifest` | `SHP/0.2/world-manifest` | `author` | 可选，最长 400 天 |
| `identity-entry` | `SHP/identity-entry/1` | `identity-admin` 或 `recovery` | 不允许 |

- **类型和预期签发者由调用方提供。** 查找任何密钥之前，`proof.issuer` MUST 等于预期签发者。对描述符和清单，密钥按 `kid` 在该身份的当前密钥（§4）中查找，文档内部的密钥一律不使用。身份条目由哪把密钥签名，见 §4.2。
- `created` 与当前时间相比 MUST NOT 超前 120 秒以上。`expires` MUST 晚于 `created`。从 `expires` 时刻起，文档失效；清单的 `expires` 为可选。
- `proof` 中出现未知成员即为错误。
- 结果要么是验证通过的文档，要么是错误。不存在"有效但不可信"这种成功值。缺少 `proof` 即为错误。

## 4. 逻辑身份

身份是源（origin）的名称：`did:web:<host>`；端口不是 443 时为 `did:web:<host>%3A<port>`。host 是至少有两段标签的小写 ASCII（A-label）DNS 名称，末尾不带点，最后一段以字母开头。带路径的 DID、IP 地址和其他任何写法都会被拒绝，因此源与其身份一一对应。

身份不是密钥，不是密钥哈希，也不是算法。它的当前密钥通过重放其**身份日志**得出。身份日志位于 `https://<host>[:port]/.well-known/weave-identity.json`，形式为 `{"log":1,"id","entries":[…]}`，没有其他成员。日志有自己的版本号和上下文：§10 不适用于它，因此 SHP 版本变化时身份仍然有效。

### 4.1 条目

所有成员均为必填，且不允许出现其他成员。

| 成员 | 含义 |
|---|---|
| `type` | `inception`（创建）、`rotation`（轮换）或 `recovery`（恢复） |
| `id` | 身份；与日志的 `id` 相同 |
| `generation` | 创建时为 0，轮换时不变，恢复时 +1 |
| `seq` | 在 `entries` 中的序号，从 0 开始 |
| `prev` | 上一条目的条目摘要；创建条目为 `null` |
| `keys[]` | 当前密钥的完整集合，1 到 16 把：`{kid, alg, pub, purpose}`；purpose 为 `identity-admin`、`node` 或 `author` |
| `recovery` | `{alg, pub}`，可以签署下一次恢复的离线密钥 |
| `proof` | 同 §3 |

**条目摘要：** 条目中被签名的字节（§3）的 SHA-384。签名值不计入，因此对同一条目重新签名不会使日志分叉。

### 4.2 规则

1. **创建条目**由它自己引入的一把 `identity-admin` 密钥签名。它不能证明谁拥有该名称，这一点由信任锚（§5）提供。持有 pin 的验证方从不验证这个签名；为信任锚导出 pin 的工具 MUST 从这里起验证每个签名。如果策略已不再允许某个旧条目的套件，只有运营者的明确决定才能用上次变更时存储的 pin 代替这项检查。
2. **轮换**由上一条目的一把 `identity-admin` 密钥签名。它 MUST 保持 `recovery` 不变，这样被盗的管理密钥就无法把所有者锁在外面。
3. **恢复**由上一条目的 `recovery` 密钥签名。不需要也不考虑其他任何旧密钥。它 MUST NOT 保留任何先前的密钥，并且 MUST 指定一把该日志从未用过的恢复密钥。
4. **只有最新一条已接受条目中的密钥才能验证文档。** 文档的签名密钥离开密钥集合时，该文档必须重新签名；日志增长时，描述符也必须重新签名。需要新旧交叠时，让两把密钥同时在列一段时间。
5. 已离开密钥集合的 `kid` MUST NOT 再次出现。
6. 一把密钥只有一种用途。任何密钥以及复合密钥的任何组件，都不得出现在两个 `kid` 或两种用途之下，恢复密钥也包括在内，范围是整份日志（RFC 10073 §9.3）。复合密钥的两个组件 MUST 都是新生成的。
7. 每个条目至少有一把 `identity-admin` 密钥，无论验证方是否认识它的套件。
8. 最多 64 个条目。恢复条目可以接在当前 generation 的任何条目之后，其后的条目被丢弃。它 SHOULD 接在第一个条目之后，这样日志保持简短，窃取者写入的条目也被移除。这样一份日志最多经历 63 次恢复，之后需要重新锚定（§5）。
9. 以日志中的顺序为准；`proof.created` 不决定先后，只受"不得过于超前"这一限制。
10. 如果验证方不认识或不允许某把密钥的套件，该密钥不能用于任何验证，但它的存在不算错误。第 5、6 条对它仍然适用；未知套件的密钥材料按文本比较。只有为条目授权的那把密钥必须可用。

### 4.3 Pin 与日志取舍

验证方为每个身份保存一个 **pin**：`{id, epoch, generation, seq, head, recovery}`。`epoch` 缺省为 0（§5）。`head` 是 `seq` 处条目的条目摘要；`recovery` 是该条目恢复密钥的 `kid`。验证方首先对整份日志检查 §4.2 的所有结构规则、所有 `prev` 链接，以及每个 `proof` 格式正确、不来自未来、指明的签署者有相应权限。然后：

- **延伸。** `pin.seq` 处条目的摘要等于 `pin.head`。它的 generation 和恢复密钥 MUST 与 pin 一致。验证其后各条目的签名。
- **恢复。** 否则，日志 MUST 包含一个 generation 为 `pin.generation + 1` 的 `recovery` 条目，且签署它的密钥是 `pin.recovery`。从该条目起验证签名。这也能让客户端从窃取者的分支回到所有者的分支。
- **其他情况一律拒绝**，包括更短的日志。

起点之前的 `proof.value` 不予查看。那些条目由 `prev` 链认证，链的起点是被 pin 的条目，或由 `pin.recovery` 签署的恢复条目。这样，禁用某个套件也不会使已经不再使用它的身份失效。

无法验证 SLH-DSA 的验证方（目前所有浏览器都是如此），如果日志在起点之后含有恢复条目，MUST 拒绝该日志。此时要用能够验证它的工具更新其信任锚。

验证成功后 pin 前移。写入 MUST 采用比较并交换（compare-and-swap），比较对象是本次验证开始时所用的 pin；写入失败则重新验证。pin 要持久保存。实际生效的 pin 是已存储的 pin 与随客户端分发的 pin 中按 `(epoch, generation, seq)` 比较较高的一个；位置相同而内容不同即为错误。

### 4.4 本设计的局限

- **尚未看到的撤销可以被隐瞒。** 如果有人窃取了节点密钥，同时又控制网络路径，就可以一直向尚未见过新日志的客户端提供旧日志。描述符有效期在这里不起作用，因为窃取者可以签署新的描述符。信任锚的 `expires`（§5）限定了这种情况能持续多久。
- **恢复密钥丢失或被盗，无法在协议内部补救。** SHA-2 被攻破也是如此，因为每个部分都依赖它。补救办法是显式重新锚定（§5）。

## 5. 信任锚

仅靠签名无法让首次接触具备后量子安全性。信任库保存来自协议之外的信任锚：一个 pin，加上 `expires`（必填）和 `epoch`（默认 0）。

- 没有自动的首次使用即信任（TOFU）。没有信任锚的身份会被拒绝。
- 过了 `expires`，该身份会被拒绝，直到信任锚更新。
- 信任库随客户端交付或由用户提供。MUST NOT 从要用它来验证的节点获取信任库。
- `epoch` 更高的信任锚总是替换已存储的 pin，即使日志不再延续它。只有运营者的明确决定才能提高它。

## 6. 节点描述符

`/.well-known/weave-node.json`：`{type:"node-descriptor", schemaVersion:"0.2", protocol:{name:"SHP", versions:["0.2"]}, node:{id, origin}, identity:{generation, seq, head}, capabilities, worlds:[{url, title, digest}], proof}`。

- 预期签发者是所访问的源的身份。`node.id` 和 `node.origin` MUST 与之匹配。
- `identity` MUST 等于刚刚验证过的日志的位置。
- `capabilities` 是一个仅供参考的提示对象，例如 `{arrive, maxPlayers, roomFull}`。任何安全判断都不得依赖它。04 §4.2 的其他成员（`name`、`operator`、`endpoints`、撤销列表）均已取消；身份日志取代了撤销列表。
- `worlds` 最多 256 个条目，每个条目恰好为 `{url, title, digest}`。`digest` 是该 `world.json` 确切字节的 SHA-384 摘要。`protocol`、`node` 和 `identity` 除上面列出的成员外不得有其他成员。
- 私有世界不列出，它的所有 URL 以及 `/arrive` 给出的应答与未知世界完全相同。v0.2 没有进入私有世界的方式。

## 7. 世界清单

在 live 模式下，只有以下条件**全部**成立，世界才会被接受：

1. 它的源有一份已验证且未过期的描述符。描述符缺失或无效都会阻止进入。
2. 描述符中恰好列出一次该 URL，且收到的字节与其摘要相符。因此，只要节点密钥没有泄露，较旧的已签名清单就无法通过。窃取节点密钥的人可以重新列出旧清单，前提是它的作者密钥仍为当前密钥；遇到这种情况，作者密钥也要一并轮换。
3. 清单由预期签发者签名：经门户进入时为 `portals[].target.issuer`，否则为该世界所在源的身份。
4. `id` 等于获取它的 URL；`author.did` 等于 `proof.issuer`；`schemaVersion` 和 `protocol.version` 均为 `"0.2"`。
5. 场景字节与 `entry.digest` 相符。客户端在解析前检查，并把同一份字节交给加载器。场景 MUST 是一个格式正确、只含一个 JSON 块的 GLB，并且自包含：除 `data:` 外不得有其他 `uri`。

其他规则：

- `portals[].target` 为 `{url, issuer}`，两者均为必填。它取代 `target.sha256`；后者曾有三种定义，而且两个世界互相链接时无法计算。门户目标和策略只以已签名的清单为准。场景中的 `CHW_portal` 只标记门所在的节点；它的扩展版本仍为 `0.1`，其中的目标字段会被忽略。
- 世界 URL 是规范形式的 `https` URL，使用公共 DNS 名称，不含凭据、查询串、fragment、百分号转义、空路径段或点路径段。路径段只使用 `A-Z a-z 0-9 . _ -`，且不以点开头；URL 最长 2048 个字符。允许带端口。IP 地址会被拒绝。
- 服务器 MUST 原样提供已签名的字节。清单中的所有 URL 在签名时即为最终值；使用其他主机名的部署要签署自己的清单。
- `bundleDigest` 已取消。`entry.digest` 覆盖唯一的场景文件，其余内容由签名覆盖。
- 摘要或位置不匹配时，客户端 MAY 将全部内容重新获取一次，因为此时可能正在发布。再不匹配则失败。
- 未签名世界只用于本地创作。客户端是否处于 live 模式在构建或部署时就已确定，绝不由 URL 或文档决定。

## 8. Arrive token

路径为目标世界所在源的 `/arrive` 和 `/arrive/consume`，取代 `/portal/arrive`。

1. 客户端生成 32 个随机字节，发送 `POST /arrive`，内容为 `{targetWorld, sessionId, nonce, proofHash}`。`proofHash` 是这 32 个原始字节的 SHA-256 摘要。`nonce` 为 16 到 64 个 base64url 字符；节点拒绝最近 10 分钟内见过的 nonce。
2. 节点应答 `{token, expiresAt, world, sessionId}`，并且 MAY 加上 `node`（它的源），仅供参考。`expiresAt` 是自 1970 年起的毫秒数，最多比当前时间晚 60 秒。应答中没有 `spawn`；04 §6.4 落点顺序的第 1 步不适用。
3. 客户端发送 `POST /arrive/consume`，内容为 `{token, secret}`，其中 `secret` 是这 32 个字节的 base64url 形式。
4. 节点先比较 secret。secret 错误不会消耗 token。接着检查是否重复使用和是否过期，在同一步中把 token 标记为已使用，并返回 `{world, sessionId}`，由客户端比对。

请求为 `application/json`，最多 4096 字节。错误为 JSON `{error}`：400 `E_BAD_REQUEST`、`E_BAD_SESSION`、`E_BAD_NONCE`、`E_BAD_PROOF`；403 `E_TOKEN_PROOF`；404 `E_NOT_FOUND`、`E_TOKEN_UNKNOWN`；409 `E_NONCE_REPLAY`、`E_TOKEN_REPLAY`、`E_ROOM_FULL`；410 `E_TOKEN_EXPIRED`；413 `E_TOO_LARGE`；415 `E_CONTENT_TYPE`；429 `E_RATE_LIMITED`、`E_SESSION_QUOTA`；503 `E_BUSY`。其他方法得到 405 `E_METHOD`；内部故障得到 500 `E_INTERNAL`，不含细节。

这样可以在 token 单独泄露、而 consume 请求没有泄露时提供保护。它防不住能够读到该请求的人。

## 9. 传输

- **公共 TLS 端点**只接受使用 `X25519MLKEM768` 的 TLS 1.3，不提供任何回退组。
- **非浏览器客户端**只提供该组。
- **浏览器**还会提供 X25519，而页面无法得知实际使用了哪个组。因此从外部检查一致性：只提供 X25519 或 TLS 1.2 的客户端 MUST 被拒绝。
- 证书和主机名检查保持开启。所有 SHP 请求都拒绝重定向。
- **保护范围：** 被录制的流量在到达 TLS 端点之前的部分，可防止日后被解密。服务器证书仍使用经典签名，因此，如果攻击者能在连接建立时伪造这种签名，TLS 挡不住他。`/arrive` 响应没有其他认证手段。
- **内容认证**（§3 至 §7）不依赖证书，前提是客户端及其信任库通过可信渠道安装。如果客户端本身是通过 HTTPS 从节点加载的（P0 playground 就是如此），它自身只受到经典密码学的认证。

## 10. 版本

`major` 为 0 时，每个 `minor` 都相互独立：v0.2 读者以 `E_VERSION_UNSUPPORTED` 拒绝其他任何版本。对于 0.x，这取代了 04 §10 的"同 major"规则和两个 minor 的窗口规则。增加或移除套件需要新的策略版本，不需要新的协议版本。

## 11. 测试向量

[`fixtures/shp-0.2/vectors.json`](../fixtures/shp-0.2/vectors.json) 包含身份日志、文档和编码及其预期结果。[`fixtures/shp-0.2/kat/`](../fixtures/shp-0.2/kat/) 包含测试所用的官方密码原语向量。[`conformance/rust-verifier/`](../conformance/rust-verifier/) 是一个独立验证器，两者都会运行。向量覆盖 §2 至 §4；§5 至 §8 的规则只由 JavaScript 测试覆盖。
