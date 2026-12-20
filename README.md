# AI-HUB Mobile — Orca 插件

> 将 [dsh-mobile-plugin](https://github.com/WNLUO/dsh-mobile-plugin) 的移动端远程能力移植到 **Orca**。
> 扫码配对，用手机查看/接管会话、工作区、文件、Git、插件、模型、定时任务和子代理；无需公网 IP，全程协议 v2 端到端加密。

<p align="center">
  <img src="assets/screenshots/panel-light.png" alt="AI-HUB Mobile 桌面面板" width="760" />
</p>
<p align="center">
  <img src="assets/screenshots/panel-status-tab-light.png" alt="内置状态标签页" width="560" />
  <br/><sub>合并后的内置「状态」标签页，紧跟在「设备」标签之后（不再有独立的 Mobile Status 外部标签）。</sub>
</p>

<p align="center">
  <img src="assets/screenshots/mobile-sessions.png" alt="会话列表" width="200" />
  <img src="assets/screenshots/mobile-chat.png" alt="会话聊天" width="200" />
  <img src="assets/screenshots/mobile-files.png" alt="文件浏览" width="200" />
  <img src="assets/screenshots/mobile-git.png" alt="Git" width="200" />
</p>
<p align="center">
  <img src="assets/screenshots/mobile-workspaces.png" alt="工作区" width="200" />
  <img src="assets/screenshots/mobile-plugins.png" alt="插件" width="200" />
  <img src="assets/screenshots/mobile-models.png" alt="模型与账户" width="200" />
  <img src="assets/screenshots/mobile-settings.png" alt="设置" width="200" />
</p>
<p align="center">
  <img src="assets/screenshots/mobile-pairing.png" alt="配对页面" width="200" />
  <img src="assets/screenshots/mobile-extensions.png" alt="扩展能力" width="200" />
  <img src="assets/screenshots/mobile-security.png" alt="设备与连接" width="200" />
  <img src="assets/screenshots/mobile-about.png" alt="关于" width="200" />
</p>

> 截图来自中文 Windows 电脑的真实运行环境；插件默认自动匹配电脑/手机语言，因此截图中的界面为中文。

## 这是什么

`mobile` 是一个 **Orca trusted-worker 插件**，包含：

- **桌面主面板**（HTML frame）：配对二维码、配对链接、设备管理、网络/中继/隧道设置、官方 Orca Mobile 配对、远程电脑访问、活动与日志；默认跟随 Orca/电脑语言（中文/English），也可在面板右上角手动切换。
- **内置状态标签页**：原先独立的 Mobile Status 面板已合并进主面板内部，作为紧跟在「设备」标签后的 **「状态」** 标签；包含精简连接状态、快捷操作、配对链接、设备列表与最近活动，不再额外占用一个外部标签。
- **移动服务**：LAN HTTP + 加密 SSE 服务，协议 v2 配对与 E2EE 请求/响应/SSE，设备凭据、吊销、过期、限流、重放防护。
- **移动 Web 客户端**（响应式 PWA，离线可用纯 JS 加密）：手机浏览器打开配对链接即可获得完整移动端体验；即使手机通过普通 HTTP 局域网访问（无 `crypto.subtle`）也能端到端加密。
- **国际化**：桌面面板（含内置状态标签页）与移动 Web 客户端均支持中文 / English；默认自动匹配电脑或手机语言，可手动切换并记住选择。
- **自托管中继**：`relay/server.mjs`（零依赖 Node 长轮询反向隧道）+ 插件内的中继客户端，以及可选的 Cloudflare Quick Tunnel / frpc 自动拉起。
- **官方 Orca 生态集成**：在面板中调用 `orca pair --mobile` 生成官方 Orca Mobile 的配对二维码并管理官方设备；调用 `orca pair` 生成“远程电脑”访问链接/二维码。

## 功能一览

### 会话与聊天
- 会话列表：全部 / 需要你 / 运行中 / 已完成过滤、搜索、新建会话、按 Agent、工作区、分支与时间展示。
- 聊天视图：Markdown 渲染（代码块、表格、列表、引用、链接）、工具调用状态、实时状态轮询 + SSE 信号。
- 发送/排队/插话（Steer）、停止、重命名、离线消息队列（联网自动补发）。
- 附件：从手机上传到工作区 `.orca-mobile-uploads/` 并随消息发送路径。
- 语音听写：浏览器 `SpeechRecognition`，可在设置中选择中文/英文/日语/韩语。

### 工作区
- 查看全部 Orca 工作区（worktree 与 folder）、分支、路径、状态、终端数、最后活动时间。
- 在 Orca 中打开、重命名、删除、以工作区新建会话、从项目新建 worktree。

### 文件
- 工作区浏览器：目录导航、面包屑、文件大小/修改时间、文本/图片/音频/视频预览。
- 新建文件/文件夹、重命名/移动、删除、在线编辑保存、复制内容。
- 上传：小文件一次上传、>512KB 自动分片（`upload/begin|chunk|finish|abort`）。
- 上传收件箱：未指定工作区的文件落到电脑固定收件箱，支持查看与清空。

### Git
- 状态（暂存/未暂存/未跟踪/冲突/重命名）、分支、上游、ahead/behind、HEAD。
- Diff（工作区/暂存/单文件）、提交详情、日志、分支列表。
- 暂存/取消暂存（单文件/全部）、提交（无暂存时自动 `add -A`）、生成提交信息建议、推送、切换分支、新建分支。

### 自动化（Orca Automations）
- 列表、创建、编辑、暂停/恢复、立即运行、删除、查看运行历史、预设 cron 模板。

### 插件
- 列出已安装 Orca 插件与目录源；安装（带审批指纹确认流程）、全部/单个更新、启用/禁用、重启、查看日志、卸载。

### 模型与账户
- 查看各 Agent 的模型目录（默认模型、说明、推理强度、探测错误）。
- 查看受管账户并按 Agent 切换当前账户。

### 子代理 / Worker
- 通过 `orca orchestration worker-list` 查看 Worker；终端型 Worker 可发消息/打断；CLI 不可用时回退到运行中的终端 Agent。

### 审批与提问
- 审批桥接：开启后，`agent.tool.before` 钩子把工具调用推送到手机弹窗，手机可在 Orca 的 2 秒钩子窗口内批准/拒绝（桌面 Orca 的提示仍照常出现）。
- 提问：手机可用插话直接回复 Agent 会话。

### 连接
- **LAN 直连**：默认端口 **51887**，被占用时自动换到可用端口并保存；可勾选固定端口；支持绑定地址。
- **自托管中继**：`relay/server.mjs` 长轮询反向隧道，支持 `RELAY_SECRET`；中继下自动降级为轮询（不依赖 SSE）。
- **自动隧道**：可选 `cloudflared`（Quick Tunnel 自动解析 URL）或 `frpc`（启动指定配置）。
- **Tailscale / IPv6 / 自定义地址**：直接使用 LAN/Tailscale/IPv6/自定义基础地址；设置中可随时切换连接地址而保留凭据。
- **官方 Orca Mobile**：桌面面板一键生成官方 App 配对二维码/链接（`orca pair --mobile`），并可查看/吊销官方配对设备。
- **远程电脑**：桌面面板生成 `orca pair` 远程访问链接/二维码，在另一台电脑打开完整 Orca。

### 安全
- 协议 v2 精确复刻：HKDF-SHA256、AES-256-GCM、HMAC-SHA256，与 `dsh-mobile-plugin` 的 `test/e2ee-vectors.json` 逐字节一致。
- 一次性 32 字节配对票据（配对成功即轮换）；`legacy-pairing-retired` / `pairing-code-retired` 与参考实现一致。
- 每设备凭据（哈希存储）、180 天有效期、吊销立即生效、配对限流、请求时间窗 ±5 分钟、写请求 nonce 防重放。
- SSE 每帧独立加密（绑定路径、请求 ts/nonce 与帧序号）。
- 桌面通知（配对、需要输入、完成）与浏览器通知；支持在设置中开启。

### 语言与国际化
- **桌面 HTML 面板（含「状态」标签页）**：默认 `自动（跟随电脑）`，读取 `window.orca.locale`（Orca 界面语言，默认随电脑语言），回退到浏览器语言；右上角可切换 自动 / 中文 / English，选择保存在面板本地存储。
- **移动 Web 客户端**：首次访问默认 `自动`，跟随手机/浏览器语言（中文/English）；设置 → 外观 → 语言可切换 自动 / 中文 / English，并监听系统 `languagechange`。
- **桌面通知、状态栏、命令结果、活动事件、服务器诊断**：worker 与服务端按电脑系统语言（`Intl` locale）输出中文或英文；移动端再按手机语言映射已知的诊断标题与功能卡。
- **错误提示**：移动端将网络、配对、重放、时钟偏差、吊销/过期、文件过大等错误码映射为当前界面语言。

> Orca 插件的 manifest 元数据（设置项标题、命令标题、插件描述）目前由 Orca 以固定字符串展示，不支持按语言切换；这部分保持英文，插件自身界面均已完成中英双语。

## 与 dsh-mobile-plugin 的对照

完整逐项对照见 [docs/feature-matrix.md](docs/feature-matrix.md)。摘要：

| 能力 | 状态 |
| --- | --- |
| 协议 v2 E2EE / 一次性二维码 / 设备凭据吊销 | ✅ 与测试向量逐字节一致 |
| LAN 直连（51887、自动换端口、固定端口） | ✅ |
| 自托管中继 + 公网配对地址 | ✅（HTTP 长轮询；中继下 SSE 自动降级为轮询） |
| 会话/聊天/停止/重命名/搜索/新建 | ✅（流式为 1.6s 快照轮询 + SSE 状态信号） |
| 工作区、文件、Git、自动化、插件、模型账户、子代理 | ✅ |
| 审批桥接 / 语音输入 / 官方 App / 远程电脑 | ✅ / ✅（浏览器语音）/ ✅ / ✅ |
| Cloudflare、frpc 自动隧道 | ✅（可选启动器） |
| AI-HUB 原生 iOS/Android App 二进制 | ➖ 不包含；使用响应式 PWA + 官方 Orca Mobile 配对 |
| 公网中转线路池、ZeroNews/JDXB/QUIC/P2P/Tailcat 侧车、离线推送、自更新/OTA、插件扩展 SDK | ➖ 未包含（见对照表说明） |

## 安装

### 作为开发插件加载（推荐先这样试用）

```sh
cd orca-plugin-aihub
orca plugin validate .
orca plugin dev load .          # 首次会给出批准指纹
orca plugin dev load . --approve ap1-...
```

加载后：
- 状态栏出现 `Mobile :51887`（端口被占用时自动换端口并保存）。
- 右侧边栏只出现一个 **AI-HUB Mobile** 面板：内部标签依次为 概览 / 设备 / 状态 / 网络 / 远程与 App / 活动 / 日志；状态标签紧跟在设备后面，不再新建外部标签。
- 命令面板提供 5 个命令：启停服务、显示配对链接、重生成配对码、显示 Web 地址、运行自检。
- 设置 → 插件 → AI-HUB Mobile 可配置所有选项。

### 发布/安装

仓库根目录即插件目录，包含 `orca-plugin.json`、图标和 MIT 许可证。推送到 GitHub 后可通过 Orca 的插件目录或 Git URL 安装；安装后由 Orca 在受信任的独立 Node worker 中运行。

## 配对与使用

1. 电脑端打开 **AI-HUB Mobile** 面板，确认服务运行中。
2. 手机相机扫描面板二维码，或把面板中的配对链接复制到手机浏览器。
3. 打开链接会自动完成协议 v2 配对并进入移动端；也可手动把链接粘贴到 `/mobile/` 的配对页。
4. 配对成功后二维码票据自动轮换；同一台电脑同时只允许最新票据配对。
5. 在手机「更多 → 设备与连接」中可以：
   - 查看/吊销其他已配对设备；
   - 修改电脑地址（例如在家用 LAN，外出切到中继或 Tailscale，凭据不变）；
   - 解绑本机。

### 官方 Orca Mobile 与远程电脑

桌面面板 → **远程与 App（Remote & App）**：
- **Official Orca Mobile app**：点击生成二维码（调用 `orca pair --mobile`），用官方 iOS/Android Orca Mobile 扫码；可加载并吊销官方设备。
- **Remote computer**：点击生成访问链接/二维码（调用 `orca pair`），在另一台电脑的 Orca 里粘贴或扫码，打开这台电脑的完整界面。

## 中继部署

```sh
# 在 VPS / 有公网 IP 的机器上
cd orca-plugin-aihub
PORT=8787 RELAY_SECRET='choose-a-long-random-secret' node relay/server.mjs
```

桌面面板 → **网络（Network）**：
- `中继服务器地址`（Relay server URL）填 `https://relay.example.com`（或 `http://host:8787`）；
- `中继共享密钥`（Relay shared secret）填同一个 `RELAY_SECRET`（保存在 Orca 加密插件密钥中），点「保存并连接」——该按钮会同时保存上方中继地址、回退选项与密钥并立即重连；
- 密钥框留空保存不会清除已有密钥，需要清除请点「清除密钥」；也可以只改地址后点「保存设置」，插件同样会自动重连。连接后配对链接/二维码自动改用 `https://relay.example.com/r/<instance>`。

更详细的部署（HTTPS 反向代理、Cloudflare Tunnel、frpc、防火墙、冒烟测试）见 [docs/deployment.md](docs/deployment.md)。

## 移动 API 与协议

完整端点与协议说明见 [docs/mobile-api.md](docs/mobile-api.md)。核心要点：

- 路径前缀：`/api/mobile/v1/`；配对别名 `/__lan_pair`。
- 配对：`POST /api/mobile/v1/pair`，`sealed` 为 `pairKey`（HKDF(ticket, instanceId, `dsh-pair-v2`)）加密的请求/回包。
- 鉴权：`X-Dsh-Device-Credential`、`Authorization: Bearer` 或 `dsh_lan` cookie。
- 请求头：`X-Dsh-Proto: 2`、`X-Dsh-Key-Id`、`X-Dsh-Ts`、`X-Dsh-Nonce`、`X-Dsh-Sig`、可选 `X-Dsh-Params`、`X-Dsh-Accept-Enc`。
- 请求体：`{ "v": 2, "c": "<base64(nonce||ciphertext||tag)>" }`，签名对象是线上密文字节。
- 响应：`{ "v": 2, "n": "...", "c": "..." }`（列表类响应外层保留 `ok`/`revision`/`generatedAt`，正文在 `env` 中）。
- 事件流：`GET /api/mobile/v1/events/stream`、`GET /api/mobile/v1/session/stream`，每帧使用 `v2|down|sse|<path>|<ts>|<nonce>|<seq>` 独立加密。

## 架构

见 [docs/architecture.md](docs/architecture.md)。简图：

```text
手机浏览器 / 官方 Orca App / 另一个电脑
        │  LAN http(s)://<ip>:51887     或   中继 https://relay/r/<instance>
        ▼
MobileServer (src/server/server.ts)
  ├─ 配对/凭据/限流 (pairing.ts)
  ├─ E2EE 请求守卫与 SSE 封装 (e2ee-request.ts + shared/e2ee.ts)
  ├─ 路由：core / sessions / files / platform
  ├─ OrcaBackend：Orca host API + orca CLI + git + 文件系统
  ├─ RelayClient → relay/server.mjs
  └─ TunnelManager → cloudflared / frpc
        ▼
Orca worker（trusted-worker）←→ 面板 (HTML，含内置状态标签) / 状态栏 / 命令 / 事件 / 钩子
```

## 开发与测试

```sh
npm install
npm run typecheck     # tsc --noEmit（0 错误）
npm run validate      # orca plugin validate .
npm run test          # orca plugin test .（22 个测试全部通过）
npm run check         # orca plugin check .（清单与面板检查）
```

测试覆盖：
- `test/e2ee.test.ts`：与 `dsh-mobile-plugin` 向量逐字节比对、篡改/编码/压缩/配对形状。
- `test/pairing.test.ts`：配对、票据一次性、旧协议退役、deny 策略、鉴权/吊销/过期。
- `test/mobile-crypto.test.ts`：浏览器纯 JS 加密（AES-GCM/HKDF/HMAC）与同一份向量一致，配对链接解析。
- `test/i18n.test.ts`：桌面面板/移动端/worker 与服务端 UI 双语词典键覆盖检查、自动语言解析（电脑语言/手动覆盖）、翻译插值。
- `test/server.test.ts`：真实 HTTP 服务器 + 真实 git 仓库 + 假 Orca 后端：配对、E2EE 请求/响应、列表信封、SSE 加密帧、会话/工作区/文件/上传收件箱/Git/自动化/插件审批/官方配对/吊销全部走一遍。
- `test/worker.test.ts`：worker 状态/设置/配对轮换/事件/钩子/自检，以及真实端口启停。

真实 Orca 1.4.316 环境验证：
- 加载为开发插件后服务自动启动（51887 被占用时自动选择了 51888 并保存）。
- Orca 内置浏览器在 iPhone 视口下完成真实配对、所有页面加载、文件新建/删除、设置切换、诊断、插件日志、修改连接地址、中继切换与轮询降级。
- 真实 Orca 中确认面板语言默认解析为 `zh`（Orca locale 与系统语言一致）；移动端首次访问默认 `zh-CN`，设置页可在自动/中文/English 之间切换；中文诊断、活动、错误提示与配对页均已验证。
- 插件图标已修复为可见的手机图标（之前生成脚本把颜色钳制为 0–1 导致图标变黑）；Orca 右侧活动栏面板图标改为手机 SVG，清单只保留一个 `AI-HUB Mobile` 面板；内置「状态」标签页通过 `orca plugin shot` 捕获验证（无渲染错误）。
- 通过独立中继 `relay/server.mjs` 完成配对、加密 GET/POST、SSE 降级验证：`node scripts/relay-smoke.mjs "<pairing link>"`。
- 截图见 `assets/screenshots/`。

## 安全与隐私

见 [SECURITY.md](SECURITY.md) 与 [PRIVACY.md](PRIVACY.md)。要点：

- 配对票据只在二维码/链接中，不经过中继；配对成功立即轮换。
- 设备凭据仅存 SHA-256 哈希；吊销后立即拒绝；默认 180 天过期。
- 业务请求与响应全程 E2EE；中继只看到密文、路径与元数据。
- `deviceKey` 保存在 Orca 插件私有存储中（与参考实现保存设备凭据文件同级）；`relaySecret` 保存在 Orca 加密 secrets。
- 建议公网中继使用 HTTPS；普通 HTTP 下 E2EE 仍保护载荷，但建议用 HTTPS 保护元数据。

## 已知差异与限制

- 不包含 AI-HUB 原生 iOS/Android App 二进制；移动端为 PWA，并支持配对官方 Orca Mobile App。
- 中继为自托管 HTTP 长轮询隧道，不支持在 relay 上保持 SSE 流；移动端会自动退回轮询。需要流式时使用 LAN/Tailscale/直连地址。
- 未内置公网中转线路池；请自建中继或配置 Cloudflare/frpc。
- 未包含 ZeroNews / JDXB / Tailcat / QUIC / P2P 原生侧车；Tailscale 等可作为普通可达地址使用。
- 审批桥接受 Orca 钩子 2 秒窗口限制，且桌面仍显示自身提示。
- 会话流式为定时快照轮询 + SSE 状态信号，不是逐 token 推送。
- 提交信息建议为规则生成，不调用模型。
- 离线推送/设备 OTA/自更新/第三方移动扩展 SDK 未包含；更新由 Orca 插件管理器负责。
- 二进制大文件预览通过 base64（上限 4MB 读取）；文件下载可复制/另存，不提供独立二进制下载接口。
- Orca manifest 的设置项/命令标题仅英文（平台限制）；服务器技术日志保持英文，活动事件与通知已按电脑语言本地化。

## License 与致谢

- 本项目：MIT，见 [LICENSE](LICENSE)。
- 协议 v2 设计、测试向量与 AI-HUB 功能参考：[WNLUO/dsh-mobile-plugin](https://github.com/WNLUO/dsh-mobile-plugin)（MIT）。
- 二维码：[qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)（MIT）。
- 纯 JS 加密：[@noble/ciphers](https://github.com/paulmillr/noble-ciphers)、[@noble/hashes](https://github.com/paulmillr/noble-hashes)（MIT），见 [vendor/README.md](vendor/README.md)。
