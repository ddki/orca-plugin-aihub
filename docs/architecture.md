# 架构说明

## 1. 总览

```text
┌──────────────────────────── 手机 / 其他电脑 ────────────────────────────┐
│ 移动 PWA (mobile/)         官方 Orca Mobile App        远程电脑 Orca     │
│ 纯 JS noble 加密            或 orca pair 访问链接        (orca pair)      │
└───────────────┬──────────────────────┬──────────────────────┬────────────┘
                │ LAN :51887           │                      │
                │ 或 relay /r/<id>     │                      │
                ▼                      ▼                      ▼
┌──────────────────────────────── Orca 桌面端 ──────────────────────────────┐
│  HTML 主面板 (panel/，内含状态标签，不再单独贡献外部面板)                 │
│         │ plugin.request / plugin.on / commands / events / hooks          │
│         ▼                                                                 │
│  trusted-worker (src/worker.ts)                                           │
│   ├─ MobileStore：storage 持久化（identity/pairing/devices/logs/...）      │
│   ├─ PairingManager：票据、设备、鉴权、吊销、限流                          │
│   ├─ MobileServer：HTTP 路由、E2EE 信封、SSE、静态 PWA                     │
│   ├─ OrcaBackend：host API + orca CLI + git + 文件系统                     │
│   ├─ RelayClient ──────────────► relay/server.mjs (VPS)                   │
│   └─ TunnelManager ────────────► cloudflared / frpc                       │
└──────────────────────────────────────────────────────────────────────────┘
```

## 2. 源码模块

| 路径 | 职责 |
| --- | --- |
| `orca-plugin.json` | manifest v2：id `mobile`、trusted-worker、手机 PNG 图标、1 个 HTML 面板（手机 SVG 活动栏图标）、5 命令、4 事件、1 钩子、状态栏项（`link` 图标）、16 个设置、13 个能力 |
| `src/worker.ts` | 激活/销毁 worker；创建 store/server/relay/tunnel；注册 panel handlers、命令、事件、钩子、状态栏、设置监听；自检 |
| `src/protocol.ts` | 面板 ↔ worker 的 `PluginRequests` / `PluginPanelEvents` 类型声明合并 |
| `src/shared/e2ee.ts` | 协议 v2 字节原语：HKDF、AES-256-GCM、HMAC、AAD、规范化串、签名验证 |
| `src/shared/e2ee-plain.ts` | 明文 gzip 压缩（`z:"g"`，≥1KB 且协商 `x-dsh-accept-enc: g`） |
| `src/shared/types.ts` | 设置、设备、快照、中继/隧道状态、API 错误等共享类型 |
| `src/server/server.ts` | HTTP 服务生命周期、端口选择、路由分发、E2EE 守卫、响应封装、SSE 连接管理、快照生成 |
| `src/server/e2ee-request.ts` | 请求解封/验签/时钟/重放/私密查询参数/二进制分片、响应封装、SSE 帧封装 |
| `src/server/pairing.ts` | 配对解密/回包、设备凭据生成/哈希、认证、吊销、过期、配对限流、公开设备投影、配对链接 |
| `src/server/store.ts` | 存储键、内存状态、延迟合并写入与串行持久化、设备/统计/日志/活动/收件箱/审批/运行端口 |
| `src/server/backend.ts` | Orca host API 与 CLI 适配，绝对路径解析 CLI，Agent/工作区/项目/自动化/模型/账户/插件/官方配对/远程配对 |
| `src/server/routes-core.ts` | 健康、配对、状态、连接、设备、中继配置/探测/诊断、设置、日志、活动、统计、诊断、官方/远程配对 |
| `src/server/routes-sessions.ts` | 会话、消息、SSE、发送/停止/新建/重命名/搜索、模型、命令、工作区、审批/提问 |
| `src/server/routes-files.ts` | 目录/文件/上传/收件箱/Git（含工作区越界与真实路径检查、Git 状态解析） |
| `src/server/routes-platform.ts` | 插件、模型/账户、自动化、子代理、监督、扩展、语音、skills、兼容端点 |
| `src/server/relay.ts` | 长轮询中继客户端：拉取、本地转发、响应回传、状态/退避/重连/密钥头 |
| `src/server/tunnel.ts` | cloudflared / frpc 子进程管理、URL 解析、错误状态 |
| `src/server/network.ts` | 网卡枚举、LAN/IPv6 候选排序（私网、Tailscale、链路本地过滤） |
| `src/server/qr.ts` | 基于 `vendor/qrcode.cjs` 的紧凑 SVG 二维码生成 |
| `src/server/http.ts` | JSON/文本/静态文件/CORS/请求体/查询工具 |
| `relay/server.mjs` | 独立中继：长轮询、请求队列、响应回传、代理、健康检查、可选 secrets、实例清理 |
| `mobile/` | PWA：`index.html`、`styles.css`、`app.js`（状态/路由/页面/交互）、`crypto.js`（协议 v2）、`ui.js`（Markdown/图标/弹窗/Toast）、`i18n.js`（中英词典、按设备语言自动匹配、未翻译键检测）、`vendor/noble.js` |
| `panel/` | 桌面 HTML 主面板：`index.html`、`panel.css`、`panel.js`、`i18n.js`（中英词典、跟随 `window.orca.locale`、自动/中文/English 偏好）；内部标签：概览 / 设备 / **状态** / 网络 / 远程与 App / 活动 / 日志 |
| `src/shared/ui-i18n.ts` | worker 与服务端共用的中英词典：通知、状态栏、命令结果、活动事件、诊断、系统语言检测（`systemUiLocale`） |
| `vendor/qrcode.cjs` | 离线二维码生成（MIT） |
| `scripts/` | 图标生成、中继快速验证脚本 |
| `test/` | 协议向量、配对、服务器集成（真实 git）、浏览器加密、国际化键覆盖、worker 测试 |

## 3. Worker 生命周期

1. Orca 启动 trusted-worker 并调用 `activate(orca)`；`Runtime` 读取 `orca.settings` 并 `store.load()` 载入持久状态。
2. 注册：
   - 17 个 panel handler（状态、开关、重启、配置、设备、中继重连/密钥/原子配置、自检、日志、官方配对/设备/吊销、远程配对、打开收件箱）
   - 5 个命令
   - 4 个事件（`agent.status.changed`、workspace created/removed/changed）
   - 1 个钩子（`agent.tool.before`，`onError: pass`）
   - 设置变更监听
3. 若 `settings.enabled` 为真且不是测试/检查环境，异步启动 `MobileServer`：
   - 选择绑定地址与端口（优先已保存的运行端口；占用时自动换端口并保存；固定端口则报错）；
   - 启动中继客户端、自动隧道；
   - 启动后 `notifyState()` 推送给所有打开面板并更新状态栏。
4. `deactivate()`：停止计时器/订阅、关闭 HTTP 与 SSE、停止中继/隧道、flush 存储、更新状态栏，2 秒内结束。

调试/检查环境（`ORCA_PLUGIN_TEST_ROOT`、`NODE_TEST_CONTEXT`、`ORCA_PLUGIN_CHECK`）不会自动启动真实服务，避免占用端口；测试中通过 `mobile.server.toggle` 显式启动。

## 4. 数据存储

通过 `orca.storage`（`storage:own` 能力）保存以下键：

| 键 | 内容 |
| --- | --- |
| `mobile.identity` | `{ instanceId(8 hex), createdAt }` |
| `mobile.pairing` | `{ ticket(base64url 32B), createdAt, rotatedAt }` |
| `mobile.devices` | `DeviceRecord[]`（含 `keyId`、`deviceKey`、`tokenHash`、过期/吊销/最后在线/通道/凭据前缀） |
| `mobile.runtime` | `{ port }` 上次成功监听端口 |
| `mobile.stats` | 启动时间、配对次数、请求数、认证失败、最后请求时间、上下行字节 |
| `mobile.logs` | 最近 300 行日志（`at/level/message`） |
| `mobile.activity` | 最近 120 条活动事件 |
| `mobile.inbox` | 收件箱文件元数据（id、名称、大小、sha256、上传时间、来源设备、绝对路径） |

其他位置：

- 收件箱目录：`<Orca userData>/plugins-data/local.mobile/inbox`（可通过 `ORCA_MOBILE_DATA_DIR` 覆写）；分片上传临时内存保存，不落盘。
- `relaySecret`：`orca.secrets`（`secrets:own`），不进入设置 JSON 或面板状态。
- 设备 `deviceKey` 存在插件私有存储，用于协议 v2 验签/解密；不通过任何 API 返回。
- 移动端凭据：浏览器 `localStorage` `aihub-mobile.credentials`。

持久化写入策略：身份/配对/设备/收件箱/运行端口立即写；统计/日志/活动 400–800ms 合并后写；每键串行链避免写入乱序；`deactivate()` 强制 flush。

## 5. HTTP 请求处理流程

1. `OPTIONS` 直接 204 + CORS。
2. `/`、`/mobile` 302 到 `/mobile/`；`/mobile/*` 安全静态文件服务（禁止路径穿越）；`/favicon.ico`、`/mobile-icon.png` 返回插件图标。
3. 路径匹配 `/api/mobile/v1/*` 或 `/__lan_pair` → 路由表（core/sessions/files/platform）。
4. `auth: "public"`：读取 JSON body（≤1MB）并交给处理函数（`/health`、`/pair`）。
5. `auth: "v2"`：
   - 设备认证（header/bearer/cookie）→ 401 明文；
   - 必须 `X-Dsh-Proto: 2` → 否则 400 `e2ee-required`；
   - 读取原始 body（≤21MB）；
   - 验签（覆盖密文）→ 时钟 ±5min → 非 GET nonce 防重放 → 解密信封 → 可选 `X-Dsh-Params` 迁入 URL → 处理；
   - 返回结果按 `sealResponse` 封装：401/403/503 或 `ok:false + code` 明文；带 `revision+generatedAt` 的列表响应外层留元数据、正文进 `env`；其余整包加密；客户端 `X-Dsh-Accept-Enc: g` 且 ≥1KB 时先 gzip 再加密并带 `z:"g"`。
6. 未捕获异常统一 500 `internal_error`，详细错误只写日志。
7. 事件流 handler 直接写 SSE 响应并返回 `{stream:true}`；服务不为它再写 JSON。

## 6. 中继数据流

```text
手机 ──HTTP──► relay /r/<instance>/api/mobile/v1/...
                 │ 入队 {id, method, path, query, headers, bodyBase64}
                 │
桌面 RelayClient ──POST /relay/<instance>/pull?wait=25──► relay
                 ◄──{requests:[...]}（立即返回响应头，请求到达或 25s 超时结束 body）
                 │
                 ├─ POST http://127.0.0.1:<port>/api/mobile/v1/...（加 x-orca-via: relay）
                 │       └─ 本地 MobileServer 正常处理/加密
                 └─ POST /relay/<instance>/respond/<id> {status, headers, bodyBase64}
                 ▼
手机 ◄────── relay 把响应写回挂起的手机 HTTP 连接
```

- 中继只存密文请求体与响应体；E2EE 在手机与宿主之间完成。
- 流式响应：宿主返回 `text/event-stream` 时，`RelayClient` 向中继回 503 `relay_stream_unsupported`，客户端改轮询。
- 连接状态：`RelayClient` 在 `fetch` 返回响应头（中继立即 `flushHeaders`）即置 `connected=true`，随后等待 body；失败指数退避 1.5s → 20s；`configure()` / `reconnect()` 支持运行中改地址/密钥；`start` / `stop` / `reconnect` 经内部操作队列串行化，`MobileServer.reconnectRelay()` 只调用一次 `reconnect()`，避免并发重连相互停止。
- 配置一致性：面板「保存并连接」通过 `mobile.relay.configure` 一次性保存 `relayUrl`、`publicRelayFallback` 与可选密钥后重连；密钥留空不会清除已有密钥，另有「清除密钥」调用 `mobile.relay.secret` 清空。单独的 `mobile.config.set` 修改 `relayUrl`/`publicRelayFallback` 仍会触发 `relay.configure()`。
- `RelayClient` 会带 `X-Relay-Secret`（来自 `orca.secrets`）；中继用定时安全比较校验。

## 7. Orca 后端映射

`OrcaBackend` 优先使用 Orca host API，失败或缺失时回退 CLI；CLI 通过绝对路径解析（扫描 `PATH`，优先 `ORCA_CLI_COMMAND`），避免 Windows 下 worker 工作目录为 Orca 安装目录时 `orca` 命中 `Orca.exe` 导致 Electron 当 Node 运行的问题。

| 数据/动作 | 来源 |
| --- | --- |
| 工作区列表 / 打开 / 重命名 / 创建 / 项目 | `workspace.list/open/rename/create`、`project.list`；回退 `orca worktree list`、`orca project list` |
| Agent 列表 | `orca agent list --json` + 当前聚焦工作区 `agents.list` 补全 `terminalId`；CLI 不可用时遍历工作区 `agents.list` |
| 会话消息 | `orca agent read <id> --limit N --json`；终端 Agent 回退 `terminal.read` |
| 发送/插话/停止 | 聊天 Agent：`orca agent send <id> <text> [--now]`；终端 Agent：host `terminal.sendText` / Ctrl+C |
| 新建会话 | `workspaceId` 直接 `agent.launch`；`projectId` 先 `workspace.create` 再 launch |
| 会话重命名 | `orca chat rename --session <id> --name <name>` |
| 历史搜索 | `agent.listSessions` + 当前会话过滤 |
| 自动化 | `automation.list/create/update/delete` host API；立即运行/历史用 `orca automations run/runs` |
| 模型 / 账户 | `orca agent models --json`、`orca account list/select` |
| 插件 | `orca plugin list/catalog/install/update/enable/disable/restart/uninstall/logs --json` |
| 官方配对 / 远程电脑 | `orca pair --mobile [--rotate]`、`orca pair devices/revoke`、`orca pair [--rotate]` |
| Git | 直接执行 `git -C <workspace> ...`，不经过 Shell；参数数组传递，校验分支名/路径 |
| 文件 | Node `fs/promises`，限制在注册工作区根目录内并做真实路径检查 |

## 8. 移动 Web 客户端

- **路由**：hash 路由（`#/sessions`、`#/chat/:id`、`#/files?ws=&path=`、`#/git?ws=`、`#/inbox` 等）。
- **状态**：模块级 `data/ui` 缓存；`render()` 重建 DOM（保留焦点/输入选择与聊天滚动）；事件委托处理点击/输入/变更/提交。
- **加密**：`mobile/crypto.js` 使用打包的 noble 纯 JS 同步实现（HKDF/HMAC/SHA-256/AES-GCM），无需 `crypto.subtle`，因此普通 HTTP LAN 页面也可工作；配对、请求、SSE 帧均与宿主 Node 实现逐字节一致。
- **传输**：`MobileClient` 负责签名/加密/解密、列表信封合并、SSE 读取、分片上传；`onAuthError` 处理吊销/过期并回到配对页。
- **实时**：`/events/stream` SSE 触发列表/聊天刷新与通知；SSE 不可用（中继）自动进入轮询回退 `/status` + 页面定时刷新；聊天页 1.6s 轮询消息。
- **离线**：发送失败进入 `localStorage` 队列，联网/重连后顺序补发；聊天中显示待发气泡。
- **语音**：`SpeechRecognition/webkitSpeechRecognition`（语言可选）；不支持时提示改用文件上传。
- **主题/语言**：跟随系统/浅色/深色；语言默认「自动」跟随手机/浏览器语言（`navigator.language`），可在设置中切换 自动 / 中文 / English 并持久化；响应系统 `languagechange`；聊天字号 12–20px。
- **错误与数据本地化**：按错误码/消息将网络、配对、重放、时钟偏差、吊销/过期、文件过大等提示映射为当前语言；扩展能力卡与诊断标题按 `id` 映射；活动事件、诊断详情、桌面通知由电脑语言生成。
- **PWA**：`manifest.webmanifest`、主题色、apple-mobile-web-app 标签、独立窗口显示。Service Worker 因 LAN HTTP 无法注册而未加入离线缓存。

## 9. 测试与验证策略

| 测试文件 | 覆盖 |
| --- | --- |
| `test/e2ee.test.ts` | 协议向量（密钥、pair/up/down/params、canonical、signature）、篡改、编码、压缩、畸形设备键 |
| `test/pairing.test.ts` | 配对回包、票据一次性、旧协议拒绝、deny、鉴权（header/bearer/cookie）、吊销、过期 |
| `test/mobile-crypto.test.ts` | 浏览器纯 JS 加密与向量一致、配对链接解析 |
| `test/i18n.test.ts` | 面板/移动端/worker 与服务端 UI 中英词典键覆盖、自动语言解析与手动覆盖、翻译插值、无缺失键 |
| `test/server.test.ts` | 真实 HTTP 服务器 + 真实临时 git 仓库 + 假后端：健康、配对、E2EE GET/POST、列表信封、SSE 加密 hello 帧、会话/搜索/模型/命令、工作区/新建会话、文件/上传/分片/收件箱/越界拒绝、Git、自动化、账户、插件审批、官方/远程配对、扩展卡、deny、自我吊销 |
| `test/worker.test.ts` | worker 请求/设置/配对/自检/日志清理/事件通知/工作区事件/中继原子配置与密钥保留，以及真实端口启停和健康检查 |

真实环境验证（Orca 1.4.316，Windows）还覆盖：iPhone 视口渲染、真实 WebCrypto 不可用环境下的配对、所有页面、文件创建/删除、设置主题/语言/字号、诊断、插件日志、修改连接地址、中继切换与轮询降级、中继独立冒烟。

国际化真实验证：Orca 当前 `window.orca.locale = "zh"`、系统 `navigator.language = "zh-CN"`；桌面面板与内置「状态」标签默认显示中文；移动端首次访问默认中文且未写入显式语言偏好，设置页「自动 / 中文 / English」切换后可恢复自动；中文配对错误、诊断标题/详情、活动事件均已验证。`orca plugin shot` 捕获的中文主面板、内置状态标签页与 13 张移动端中文截图位于 `assets/screenshots/`。

面板合并与图标验证：清单只贡献 1 个 `mobile` HTML 面板（`orca plugin list --json` 确认 `panels` 长度为 1，状态栏项保留）；旧 `Mobile Status` 组件面板及 `src/panel-status.*` 已移除，`orca plugin check` 通过（仅 HTML 面板，无组件场景）。`scripts/gen-icon.mjs` 修复颜色钳制后生成的手机图标通过 `orca plugin validate` 的图标尺寸/大小检查（256×256，约 34 KB）；`orca plugin shot` 分别捕获了默认概览（`panel-light.png`）与内置状态标签（`panel-status-tab-light.png`），均 `settled=true`、无错误。

## 10. 已知限制

见 [feature-matrix.md](feature-matrix.md) 与 README 的“已知差异与限制”。实现上需要特别说明：

- 审批钩子受 Orca 2 秒超时限制（客户端等待 1.5s），且只能批准后放行/拒绝；桌面仍会弹出自己的审批提示。
- 会话消息来自 CLI 快照，不是宿主事件流逐 token 推送，因此延迟约 1.6s。
- `git commit-message` 为启发式，不调用模型。
- 中继不支持流式 SSE，自动退回轮询。
- `mobile/vendor/noble.js` 为打包产物；升级依赖时需要重新用 esbuild 打包。
- Orca 插件 manifest 的静态字符串（插件描述、设置项与命令标题）不支持运行时语言切换，保持英文；服务器技术日志保持英文。
