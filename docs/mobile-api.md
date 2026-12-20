# Mobile API 与协议 v2

本插件的移动端接口与加密口径复刻自 [dsh-mobile-plugin](https://github.com/WNLUO/dsh-mobile-plugin) 的移动 API 契约 v2。字节级正确性以仓库中的 [`test/e2ee-vectors.json`](../test/e2ee-vectors.json) 为准；宿主 Node 实现（`src/shared/e2ee.ts`）和浏览器纯 JS 实现（`mobile/crypto.js` + `mobile/vendor/noble.js`）都必须通过同一份向量。

## 1. 传输与路径

- API 前缀：`/api/mobile/v1/`。
- 配对别名：`/__lan_pair`（与 `POST /api/mobile/v1/pair` 共用处理）。
- 静态移动客户端：`/mobile/`（PWA）、`/mobile-icon.png`。
- 配对前公开接口：`GET /health`、`POST /pair`。
- 其余接口都要求设备凭据 + 协议 v2 加密信封（`X-Dsh-Proto: 2`）。
- 中继模式下手机访问 `https://relay/r/<instance>/api/mobile/v1/...`；中继剥掉 `/r/<instance>` 前缀后转发到宿主，签名中的 `PATH` 仍从 `/api/mobile/v1/` 起算。

## 2. 配对握手

### 2.1 二维码 / 链接

面板生成的一次性配对链接：

```
<baseUrl>/mobile/#pair=<base64url(JSON{v:1,u:<baseUrl>,i:<instanceId>,t:<ticket>})>
```

- `ticket` 为 32 字节随机数，编码为 43 字符 base64url。
- 票据只出现在二维码/链接中，不经过中继。
- 配对成功后宿主立刻轮换票据（`store.rotateTicket()`），旧票重复使用返回 `401`。

### 2.2 派生配对密钥

```
pairKey = HKDF-SHA256(ikm=ticket(32B), salt=UTF8(instanceId), info="dsh-pair-v2", len=32)
pairAad = "pair|v2|<instanceId>"
AEAD = AES-256-GCM, nonce=12B, tag=16B
```

### 2.3 请求

```
POST /api/mobile/v1/pair
Content-Type: application/json

{ "instanceId": "<可选但必须匹配>", "sealed": "<base64(nonce||ciphertext||tag)>" }
```

`sealed` 明文 JSON：

```json
{
  "deviceKey": "<43 字符 base64url，32 字节>",
  "keyId": "<16 位小写 hex>",
  "device": { "name": "iPhone", "platform": "ios", "model": "...", "osVersion": "...", "appVersion": "..." }
}
```

没有 `sealed` 时：
- 带 `proto` 字段 → `400 {ok:false, code:"legacy-pairing-retired"}`；
- 否则 → `400 {ok:false, code:"pairing-code-retired"}`（六位手输码已停用，与参考实现一致）。

其他限制：
- `pairingPolicy = "deny"` → `403 {ok:false, code:"pairing-disabled"}`；
- 同一 IP 每分钟超过 12 次 → `429` + `Retry-After: 60`；
- 解封/实例不匹配/deviceKey 或 keyId 形状不对 → 统一 `401 {ok:false, error:"配对码错误"}`。

### 2.4 回包

```json
{ "ok": true, "proto": 2, "sealed": "<base64(nonce||ciphertext||tag)>" }
```

用同一把 `pairKey` 与 `pairAad` 解封，得到：

```json
{
  "ok": true,
  "proto": 2,
  "instanceId": "a1b2c3d4",
  "token": "a1b2c3d4.<expiresAtMs>.<random>",
  "cookie": "dsh_lan=<token>",
  "deviceId": "<uuid>",
  "deviceCredential": "<token>",
  "credentialExpiresAt": 1790000000000,
  "serverTime": 1780000000000,
  "hostPlatform": "win32-x64",
  "hostName": "My PC",
  "lanUrls": ["http://192.168.1.10:51887"],
  "ipv6Candidates": [],
  "pairingPolicy": "code"
}
```

凭据默认 180 天过期；宿主只存 `SHA-256(token)`，不存明文 token。

## 3. 鉴权

后续请求按以下顺序取设备凭据：

1. `X-Dsh-Device-Credential`（也兼容 `X-Orca-Device-Credential`）
2. `Authorization: Bearer <token>`
3. cookie `dsh_lan=<token>`（兼容 `orca_mobile`）

错误为**明文**：

| HTTP | `code` | 含义 |
| --- | --- | --- |
| 401 | `unauthorized` | 缺少/未知凭据 |
| 401 | `device-revoked` | 设备已吊销 |
| 401 | `device-expired` | 凭据过期 |
| 400 | `e2ee-required` | 已配对设备未带 `X-Dsh-Proto: 2` |
| 400 | `e2ee-bad-signature` / `e2ee-bad-envelope` / `e2ee-decrypt-failed` | 信封或签名错误 |
| 400 | `e2ee-clock-skew` | 时钟偏差超过 ±5 分钟（响应头 `server-time`） |
| 409 | `e2ee-replay` | 写请求 nonce 重放 |

可选设备信息头（仅展示用，会写回设备记录）：`X-Dsh-Device`、`X-Dsh-Device-Name`、`X-Dsh-Device-Model`、`X-Dsh-Platform`、`X-Dsh-Os-Version`、`X-Dsh-App-Version`。通道头 `X-Orca-Via` 可标 `lan` / `relay` / `web`。

## 4. 协议 v2 信封

### 4.1 会话密钥

```
up   = HKDF-SHA256(deviceKey(32B), salt=空, info="dsh-v2|up",   32B)
down = HKDF-SHA256(deviceKey(32B), salt=空, info="dsh-v2|down", 32B)
sig  = HKDF-SHA256(deviceKey(32B), salt=空, info="dsh-v2|sig",  32B)
```

### 4.2 请求

头：

- `X-Dsh-Key-Id`
- `X-Dsh-Ts`（毫秒，±5 分钟）
- `X-Dsh-Nonce`（base64url 随机串）
- `X-Dsh-Sig`（对密文体的 HMAC-SHA256 base64url）
- 可选 `X-Dsh-Params`：把 `path` / `query` / `refs` 查询参数加密放进头里，AAD `v2|params|<ts>|<nonce>`
- 可选 `X-Dsh-Accept-Enc: g`：接受 gzip 压缩后的明文字段（`z:"g"`）
- 原始二进制分片可用 `X-Dsh-Wire: bin` + `X-Dsh-Upload-Id` + `X-Dsh-Upload-Offset`（AAD `v2|up|<METHOD>|<PATH>|<uploadId>|<offset>`）；本插件的 Web 客户端使用 JSON 分片接口（见上传端点）。

请求体：

```json
{ "v": 2, "c": "<base64(nonce||ciphertext||tag)>" }
```

AAD：`v2|up|<METHOD>|<PATH>`（`PATH` 从 `/api/mobile/v1/` 起算）。

签名：

```
v2
<METHOD>
<PATH>
<QUERY，含 ?，按线上原样>
<TS>
<NONCE>
<HEX(SHA-256(线上密文请求体))>
```

用 `sig` 密钥做 HMAC-SHA256，结果 base64url 放入 `X-Dsh-Sig`。

### 4.3 响应

```json
{ "v": 2, "z": "g（仅压缩时）", "n": "<nonce base64url>", "c": "<base64(密文||tag)>" }
```

下行 AAD：`v2|down|<METHOD>|<PATH>|<请求ts>|<请求nonce>`。

列表类响应（`/sessions`、`/workspaces` 等带 `ok:true + revision + generatedAt`）外层保留这三个字段，正文放在 `env` 里：

```json
{ "ok": true, "revision": "…", "generatedAt": 1780000000000, "env": { "v": 2, "n": "…", "c": "…" } }
```

客户端合并外层元数据到解出的内层对象。

### 4.4 SSE

`GET /api/mobile/v1/events/stream` 与 `GET /api/mobile/v1/session/stream`：

- 头：`Content-Type: text/event-stream`、`X-Dsh-Proto: 2`、`X-Dsh-Heartbeat-Ms: 15000`。
- 每帧 `data:` 是 `{v:2, n, c, z?}`；`seq` 从 1 开始。
- AAD：`v2|down|sse|<PATH>|<请求ts>|<请求nonce>|<seq>`。
- 心跳为 SSE 注释 `: keepalive`。
- 浏览器用 `fetch()` 流式读取并逐帧解密（`EventSource` 不能带自定义鉴权头）。
- 经长轮询中继时返回 `503 {ok:false, code:"relay_stream_unsupported"}`，客户端自动转为轮询。

## 5. 端点清单

除特别标注外都要求设备鉴权 + v2 信封。JSON 字段以源码与移动端实现为准。

### 5.1 系统 / 设备 / 连接（core）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 公开健康检查 |
| POST | `/pair` | 公开配对（`/__lan_pair` 别名） |
| GET | `/status` | 实例、服务、中继、隧道、当前设备、统计、收件箱 |
| GET | `/connection-info` | LAN/IPv6 候选、端口、中继/隧道、首选地址 |
| POST | `/device-credential/revoke` | 本机自我解绑（下次请求 401） |
| GET | `/devices` | 已配对设备（不含密钥/令牌） |
| POST | `/devices/revoke` | 吊销指定设备 |
| POST | `/devices/revoke-all` | 吊销全部（可 `keepCurrent`） |
| GET | `/relay/config` | 连接配置/状态只读投影 |
| POST | `/relay/reconnect` | 重连中继与隧道 |
| POST | `/relay/regenerate` | 轮换配对票据 |
| POST | `/relay/revoke-all` | 吊销全部设备 |
| GET | `/relay/probe` | 探测 `relayUrl/health`（5s 超时） |
| GET | `/relay/check-port` | 当前监听端口/是否被自动换端口 |
| GET | `/relay/diagnostics` | 连接诊断快照 |
| GET | `/host-settings` | 当前插件设置与连接状态 |
| POST | `/host-settings/mutate` | 修改设置（布尔/数字/字符串字段） |
| GET | `/logs` | 最近服务器日志（`limit`） |
| POST | `/logs/clear` | 清空日志 |
| GET | `/activity` | 最近活动事件 |
| GET | `/stats/overview` | 统计总览 |
| GET | `/diagnostics` | 自检（服务、加密、存储、收件箱、CLI、Host API、中继、隧道） |
| GET/POST | `/narration` | 叙述开关（兼容端点） |
| POST | `/push-token` | 推送令牌上报（兼容端点；当前为页内/浏览器通知） |
| POST | `/perf-trace` | 性能埋点（写入日志） |
| GET | `/host-web` | 远程 Web 提示与地址 |
| GET | `/phone/status` | 本机设备与服务状态 |
| GET | `/devices/list` | 设备列表兼容别名 |
| POST | `/phone/unbind` | 本机解绑兼容别名 |
| GET | `/knowledge`、`/phone/knowledge` | 功能知识卡片 |
| GET | `/phone/app-access` | 访问级别（full） |
| GET | `/phone/pacing` | 建议轮询间隔 |
| GET | `/official/pair` | 生成官方 Orca Mobile 配对邀请 + 二维码 SVG |
| GET | `/official/devices` | 官方配对设备列表 |
| POST | `/official/revoke` | 吊销官方设备 |
| GET | `/remote/pair` | 生成 Orca 远程电脑访问邀请 + 二维码 SVG |

### 5.2 会话 / 工作区 / 审批（sessions）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/sessions` | 会话列表；支持 `workspaceId`、`state`、`agent`、`q`、`archived`；列表信封 |
| GET | `/sessions/monitor` | 轻量状态 |
| GET | `/events/stream` | 设备级加密 SSE（`agent/status`、`workspace`、`pairing`、`approval/pending` 等） |
| GET | `/session?sessionId=…` | 会话元数据 + 消息记录 |
| GET | `/session/messages?sessionId=…&limit=…` | 消息/工具条目 |
| GET | `/session/stream?sessionId=…` | 单会话加密 SSE（1.5s 快照变化推送） |
| POST | `/session/send` | `{sessionId,text,steer?}` 发送/插话 |
| POST | `/session/stop` | `{sessionId}` 打断终端 Agent |
| POST | `/session/new` | `{workspaceId|projectId,agent,prompt?,model?,effort?,name?,baseBranch?}` 启动会话 |
| POST | `/session/rename` | `{sessionId,name}` |
| GET | `/session/search?q=…&limit=…` | 活动会话 + 历史会话搜索 |
| GET | `/session/models`、`/llm/models` | 模型目录（45s 缓存） |
| GET | `/commands` | 快速命令目录 |
| GET | `/workspaces` | 工作区列表（列表信封） |
| GET | `/projects` | Orca 项目列表 |
| POST | `/workspace/open` | 在 Orca 中打开 |
| POST | `/workspace/rename` | 重命名 |
| POST | `/workspace/create` | 从项目创建 worktree |
| POST | `/workspace/delete` | `orca worktree rm --force` |
| GET | `/approvals` | 审批队列（含已决定/过期） |
| POST | `/approval/respond` | `{id,approved}` |
| POST | `/question/respond` | `{sessionId,answer}`（作为插话消息回复 Agent） |

### 5.3 文件 / 上传 / Git（files）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/directory/roots` | 工作区根目录列表 |
| GET | `/directory/list`、`/directory/listing`、`/file/list` | 列目录（`workspaceId`、`path`、`all?`），默认跳过 `.git` 与 `node_modules`，最多 500 项 |
| GET | `/file/stat` | 文件/目录元数据 |
| GET | `/file/read` | 读取文件（默认 256KB，上限 4MB；文本/图片/音频/视频 base64） |
| POST | `/file/create` | `{workspaceId,path,content?,directory?}` 创建/覆盖文件或目录 |
| POST | `/file/delete` | `{workspaceId,path,recursive?}` |
| POST | `/file/rename` | `{workspaceId,path,newPath}` |
| POST | `/file/upload` | `{name,dataBase64,workspaceId?,path?,kind?}` → 工作区或收件箱 |
| POST | `/upload/begin` | `{name,size,workspaceId?,path?,kind?}` → `uploadId`、`chunkSize: 524288` |
| POST | `/upload/chunk` | `{uploadId,offset,dataBase64}`，每片 ≤1MB，offset 为 512KB 倍数 |
| POST | `/upload/finish` | `{uploadId}` 写入文件/收件箱 |
| POST | `/upload/abort` | 放弃分片上传 |
| GET | `/inbox/status` | 收件箱路径、文件列表、大小、上传上限 |
| POST | `/inbox/clear` | 删除收件箱全部文件 |
| GET | `/file-references` | 工作区路径引用搜索（最多 80 条） |
| GET | `/git/status` | 状态（porcelain v1 `-z --branch` 解析，含未出生分支） |
| GET | `/git/repo` | 仓库根、分支、origin |
| GET | `/git/diff?workspaceId&path?&staged?` | Diff，最大 512KB |
| GET | `/git/log?workspaceId&limit?` | 提交日志 |
| GET | `/git/branches?workspaceId` | 分支列表 |
| GET | `/git/overview?workspaceId` | status + branches + log 组合 |
| GET | `/git/show?workspaceId&ref?` | 提交详情/diff |
| POST | `/git/stage` | `{workspaceId,paths?|all?}` |
| POST | `/git/unstage` | `{workspaceId,paths?|all?}` |
| POST | `/git/commit` | `{workspaceId,message,all?}` |
| POST | `/git/checkout` | `{workspaceId,branch,create?}` |
| POST | `/git/push` | `{workspaceId,branch?}`（`-u origin <branch>`） |
| POST | `/git/commit-message` | 规则生成提交信息建议 |

工作区路径限制：所有文件操作限制在已注册工作区根目录内，并解析真实路径阻止符号链接越界；非本机工作区（SSH 等）直接拒绝文件操作。

### 5.4 插件 / 模型 / 自动化 / 子代理 / 扩展（platform）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/plugins`、`/plugin/market`、`/plugin/self` | 已安装插件、目录源、本插件信息 |
| POST | `/plugin/install`、`/plugin/market/install` | `{target,ref?,catalog?,approve?}`；需要审批时返回 `approval_required` + 指纹 |
| POST | `/plugin/update`、`/plugin/market/update` | `{pluginKey}` 或 `{all:true}` |
| POST | `/plugin/enable`、`/disable`、`/uninstall`、`/restart` | `{pluginKey}` |
| POST | `/plugin/market/enabled`、`/plugin/market/uninstall` | 兼容别名 |
| GET/POST | `/plugin/logs`、`GET /plugin/market/logs?pluginKey=` | 插件日志文本 |
| GET | `/accounts`、`/channels`、`/deepseek-account` | 受管账户 |
| POST | `/account/select` | `{agent,account}` |
| GET | `/model-meta` | 模型目录兼容别名 |
| GET | `/schedule/catalog`、`/schedule/list`、`/schedule` | 预设与自动化列表 |
| POST | `/schedule/create` | `{name,prompt,agent,schedule,timezone?,projectId?,workspaceId?,enabled?}` |
| POST | `/schedule/update` | `{id,name?,prompt?,schedule?,timezone?,enabled?}` |
| POST | `/schedule/pause`、`/resume` | `{id}` |
| POST | `/schedule/run` | `{id}` |
| POST | `/schedule/delete` | `{id}` |
| GET | `/schedule/history?id=` | 运行历史 |
| GET | `/subagents` | Worker 列表（`orchestration worker-list`，回退终端 Agent） |
| POST | `/subagents/prompt` | `{id|terminalId,text}` |
| POST | `/subagents/interrupt` | `{id|terminalId}` |
| GET | `/supervisor/tasks`、`/supervisor/knowledge` | 任务与知识卡片 |
| GET | `/extension/cards`、`/extension/catalog`、`/extension/data?id=` | 内置扩展能力卡 |
| POST | `/extension/action` | `{action}`（如 `refresh`） |
| GET | `/voice/config` | 语音能力配置（浏览器识别 + 语音文件上传） |
| GET | `/skills` | 已安装 Orca skills |
| GET | `/pet/packs` | 兼容空列表 |
| GET | `/preview` | `501 not_supported`（不提供内置浏览器 WebSocket 预览） |

## 6. 错误与兼容

- 错误响应为明文 `{ok:false, code?, error, ...}`，401/403/503 与带 `code` 的业务错误不会封装。
- 请求体上限：加密信封 `MAX_SEALED_BODY`（约 21MB），配对 1MB；上传分片 1MB；文件预览 4MB。
- 重放表按 `keyId` 分组，只记录非 GET 请求；窗口内不按数量淘汰。
- 时钟偏差返回 `server-time` 响应头供客户端校准。
- 协议只保留 v2 一代：旧二维码 `proto` 形状与手输六位码均明确拒绝。
