# Security

## 安全模型

本插件把 Orca 的完整移动访问能力开放给已配对设备。配对设备拥有与桌面 Orca 相同级别的本机访问能力（文件、Git、Agent 启动、插件安装等），因此请像保护电脑登录凭据一样保护配对二维码和手机。

### 配对

- 二维码/链接包含 32 字节一次性票据（base64url 43 字符）；票据只通过二维码/链接片段交给手机，不经过中继。
- 配对请求与回包都用 `pairKey = HKDF-SHA256(ticket, instanceId, "dsh-pair-v2")` 派生的 AES-256-GCM 密钥加密，AAD 为 `pair|v2|<instanceId>`。
- 配对成功后票据立即轮换；旧票据/旧协议形状全部拒绝。
- 同一 IP 每分钟最多 12 次配对尝试；可通过 `pairingPolicy = deny` 完全关闭新设备配对。
- 手输六位码已停用（与参考协议一致）。

### 设备凭据

- 每设备生成 `<instanceId>.<expiresAtMs>.<random>` 凭据；宿主只保存 `SHA-256(token)`。
- 默认 180 天过期；过期/吊销后下一次请求即返回明文 401（`device-expired` / `device-revoked`）。
- 任何已配对设备都可以在移动端「设备与连接」查看设备列表、吊销其他设备、全部解绑或自我解绑；桌面面板可吊销单个或全部设备。

### 传输加密（协议 v2）

- 会话密钥：HKDF-SHA256(`deviceKey`, 空 salt, `dsh-v2|up|down|sig`)。
- 请求/响应：AES-256-GCM（12 字节 nonce、16 字节 tag），上下行密钥分离，签名使用独立 HMAC 密钥。
- 签名覆盖线上密文体、方法、路径、原始 query、时间戳与 nonce；篡改、重放、跨路径搬运、时钟偏差均被拒绝。
- SSE 每帧独立加密并绑定路径、请求 ts/nonce 与帧序号，防止跨流/跨连接注入。
- 列表响应外层 `ok`/`revision`/`generatedAt` 为明文元数据（与参考契约一致），业务内容仍在密文中。
- 浏览器端在普通 HTTP 局域网页面使用纯 JS noble 实现（不依赖 `crypto.subtle`），字节与宿主实现一致（共享测试向量验证）。

### 中继

- 中继只看到：实例 ID、密文业务 API 请求/响应、路径/方法/头等元数据、手机 IP。
- 中继无法解密业务内容或配对票据；没有 `deviceKey` 无法伪造协议 v2 请求。
- 桌面到中继的 `/relay/<instance>/pull|respond` 建议设置 `RELAY_SECRET`，通过 `X-Relay-Secret` 校验（常量时间比较）；面板中的共享密钥保存在 Orca 加密插件 secrets。
- 公网部署请配合 HTTPS 反向代理，保护元数据并避免浏览器混合内容/中间人干扰。
- 中继不保存业务数据；内存队列/挂起请求在响应或超时后释放，空闲实例 10 分钟清理。

### 本地数据

- `deviceKey` 存在 Orca 插件私有存储（`orca.storage`）；`relaySecret` 存在 Orca 加密 secrets。
- 移动端凭据（含 `deviceKey`）存在浏览器 `localStorage`；使用共享手机会增大凭据暴露风险，请及时在桌面面板吊销或使用隐私窗口。
- 上传文件默认落在 `<Orca userData>/plugins-data/local.mobile/inbox`；工作区上传写入用户选择的工作区。
- 收件箱/上传路径经过文件名清洗与工作区越界检查（含符号链接真实路径检查）；拒绝删除/重命名工作区根目录。

### 审批桥接

- 默认关闭（`remoteApprovals: false`）。
- 开启后仅对 `agent.tool.before` 生效：插件创建审批请求并推送到手机，手机可在 1.5 秒内批准/拒绝；超时/通过时放行，由 Orca 继续其正常审批流程。桌面 Orca 仍会显示自己的提示。
- 拒绝时向 Agent 返回拒绝原因。该机制不是安全边界，不能替代桌面端审批策略。

### 限制与注意

- 本插件以 Orca trusted-worker 权限运行，拥有对插件声明的 Orca 能力与用户主目录的访问能力，仅安装可信版本。
- 移动端 PWA 的 Service Worker 在普通 HTTP 局域网源上不可用，因此没有离线静态缓存；离线消息队列只保存待发文本在 `localStorage`。
- 未实现离线推送；浏览器通知仅在页面处于后台且浏览器允许时有效。
- 文件预览通过 base64 JSON 返回，受 4MB 读取上限限制。

## 报告漏洞

请在仓库的 GitHub Issues / Security Advisories 中私密报告，或联系维护者。请勿在公开 Issue 中附带真实配对链接、设备凭据或 `deviceKey`。

## 依赖与第三方

- `qrcode-generator` 1.4.4（MIT，无运行时依赖）
- `@noble/ciphers` 2.5.0、`@noble/hashes` 2.5.1（MIT，已打包为 `mobile/vendor/noble.js`）
- 开发依赖：`typescript`、`@types/node`
