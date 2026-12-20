# 与 dsh-mobile-plugin 的功能对照

状态说明：
- ✅ 已实现，并有测试或真实 Orca 环境验证
- 🟡 已实现但行为/范围与参考项目有差异
- ➖ 未包含（或由 Orca 生态中的其他能力替代）

## 1. 协议与安全

| 参考功能 | 状态 | 本插件实现 |
| --- | --- | --- |
| 协议 v2 配对握手（HKDF-SHA256 + AES-256-GCM） | ✅ | `src/shared/e2ee.ts` 逐字节复刻；与 `test/e2ee-vectors.json` 一致 |
| 配对回包加密（token/cookie/deviceCredential 不明文） | ✅ | `sealPairResponse` |
| 一次性 32 字节票据、配对后轮换 | ✅ | `PairingManager.pair` 配对成功即 `rotateTicket()` |
| 旧二维码 `legacy-pairing-retired`、六位码 `pairing-code-retired` | ✅ | 与参考一致 |
| `pairingPolicy: code/deny` | ✅ | 设置项 + 403 `pairing-disabled` |
| 配对限流（每 IP） | ✅ | 每分钟 12 次，429 + `Retry-After: 60` |
| 设备凭据 T1 形状 `<instance>.<exp>.<random>` | ✅ | 默认 180 天过期 |
| 设备凭据库、吊销、过期、单设备解绑、全部解绑 | ✅ | 凭据哈希存储；`device-revoked`/`device-expired`/`unauthorized` |
| 请求签名覆盖密文体、`PATH`/`QUERY` 原样、SHA-256 hex | ✅ | `src/server/e2ee-request.ts` + 向量 |
| 时钟 ±5 分钟、`server-time` 提示 | ✅ | 400 `e2ee-clock-skew` |
| 写请求 nonce 防重放、GET 不记录 | ✅ | 按 keyId 分组；只按过期时间清理 |
| `X-Dsh-Params` 私密查询参数 | ✅ | `path`/`query`/`refs` 从 URL 迁回 |
| `X-Dsh-Accept-Enc: g` 明文 gzip（≥1KB） | ✅ | `src/shared/e2ee-plain.ts`（Web 客户端不请求压缩，但支持解压） |
| 列表响应外层保留 `ok`/`revision`/`generatedAt` | ✅ | `/sessions`、`/workspaces` 等 |
| 错误响应明文（401/403/503 与带 `code` 错误） | ✅ | `sealResponse` |
| SSE 逐帧加密（路径 + ts + nonce + seq） | ✅ | 设备流与会话流；LAN/直连使用；中继下降级轮询 |
| 原始二进制 v3 分片（`X-Dsh-Wire: bin`） | ✅ | `openRequest` 支持；Web 客户端使用 JSON 分片接口 |
| 请求体大小限制 | ✅ | 配对 1MB；信封 ≈21MB；分片 1MB；读文件 4MB |
| 设备密钥 `deviceKey` 加密存储 | 🟡 | 存于 Orca 插件私有存储（与参考凭据文件同级）；`relaySecret` 使用 Orca 加密 secrets |

## 2. 连接与隧道

| 参考功能 | 状态 | 本插件实现 |
| --- | --- | --- |
| 局域网直连、默认端口 51887 | ✅ | 默认 51887 |
| 端口占用先重试原端口，再自动换端口并保存 | ✅ | 优先上次运行端口；占用时向后最多 100 个；`fixedPort` 时不切换 |
| 固定端口选项 | ✅ | 设置 `fixedPort` |
| IPv6 直连候选 | ✅ | `connection-info` 返回非链路本地候选；Web 端可改地址 |
| 自托管中继 v2、公网配对地址 | 🟡 | `relay/server.mjs` HTTP 长轮询反向隧道；支持任意方法/body、16MB、`RELAY_SECRET`；中继上 SSE 退化为轮询 |
| 公网中转线路池 / 多线路自动优选 | ➖ | 只使用用户配置的 `relayUrl`；未内置公网线路池（`publicRelayFallback` 为保留设置） |
| Cloudflare 自动隧道 | ✅ | 可选启动 `cloudflared tunnel --url http://127.0.0.1:<port>`，解析 `trycloudflare.com` URL |
| frp 自动配置/更新落点 | 🟡 | 可启动 `frpc -c <config>`；不自动改写配置文件中的本地端口 |
| ZeroNews / JDXB 自动维护 | ➖ | 未包含；可用 frpc/cloudflared 或自建中继替代 |
| Tailscale / 直连地址 / 手填地址 | ✅ | 通过修改连接地址（保留凭据）或面板配置；官方 `orca pair` 也支持 `--address` |
| QUIC / P2P / Tailcat 侧车 | ➖ | 未包含原生侧车；中继与 direct 已覆盖常见场景 |
| 手机端地址快速切换、线路状态 | ✅ | 移动端可改基础地址并保留设备密钥；面板显示 Relay/Tunnel 状态 |
| 官方 Orca Mobile 配对与设备管理 | ✅ | 面板调用 `orca pair --mobile` / `pair devices` / `pair revoke`，生成二维码并管理官方设备 |
| 远程电脑访问 | ✅ | 面板调用 `orca pair` 生成访问链接/二维码 |

## 3. 会话与聊天

| 参考功能 | 状态 | 本插件实现 |
| --- | --- | --- |
| 会话列表、按工作区/状态/Agent 过滤 | ✅ | `/sessions` + 移动端过滤 chips 与搜索 |
| 搜索会话 | ✅ | 本地过滤 + `agent.listSessions` 历史 |
| 新建会话 | ✅ | `/session/new`，支持已有工作区或从项目新建 worktree |
| 改名 | ✅ | `/session/rename` → `orca chat rename` |
| 接着聊 / 排队 / 插话 | ✅ | `/session/send`；`steer` 使用 `--now`；终端 Agent 走 `terminal.sendText` |
| 停止 Agent | ✅ | `/session/stop` → Ctrl+C / 终端发送 |
| 流式逐块到达 | 🟡 | SSE 状态/活动信号 + 1.6s 消息快照轮询；不是逐 token 推送 |
| 工具调用实时显示 | ✅ | `agent read` 的 `tool` 条目（名称/状态） |
| 审批/提问卡片 | 🟡 | 工具审批桥接（1.5s 窗口，桌面提示仍在）；提问通过插话回复 |
| 命令/快捷操作目录 | ✅ | `/commands` 静态目录 + 移动端快速模式 |
| 会话分支（fork） | ➖ | Orca host/CLI 未暴露对应接口；可通过新建会话 + 工作区替代 |
| 会话归档/删除/队列详情/任务面板 | ➖ | 仅实现列表/搜索/停止/发送；删除与队列管理未提供 |
| 附件图片/文件 | ✅ | 上传到 `.orca-mobile-uploads/` 并随消息附带路径（不直接嵌入多模态消息） |

## 4. 工作区

| 参考功能 | 状态 | 本插件实现 |
| --- | --- | --- |
| 工作区列表、状态、未读 | ✅ | `/workspaces`（host `workspace.list`），回退 CLI worktree |
| 打开、重命名 | ✅ | `/workspace/open`、`/workspace/rename` |
| 删除工作区 | ✅ | `/workspace/delete` → `orca worktree rm --force`（面板/移动端确认） |
| 新建工作区/worktree | ✅ | `/workspace/create` + 项目列表 |
| 置顶 / 归档 / 排序同步 | ➖ | Orca host API 未暴露；由 Orca 桌面端管理 |
| 会话排序同步回电脑 | 🟡 | 新建/打开/重命名会反映到 Orca；无独立排序接口 |

## 5. 文件与上传

| 参考功能 | 状态 | 本插件实现 |
| --- | --- | --- |
| 目录浏览 | ✅ | `/file/list`、`/directory/list`；跳过 `.git`/`node_modules`，最多 500 项 |
| 读取文本/二进制 | ✅ | `/file/read`，默认 256KB、最高 4MB；文本/图片/音频/视频预览 |
| 写文件/编辑 | ✅ | `/file/create` 支持覆盖保存；移动端在线编辑 |
| 新建/删除/重命名/移动 | ✅ | `/file/create`（目录）、`/file/delete`、`/file/rename` |
| 路径越界保护 | ✅ | 前缀 + 真实路径（符号链接）检查；拒绝 SSH/远程工作区直接文件访问 |
| 上传到手机端收件箱 | ✅ | `/file/upload`、`/inbox/status`、`/inbox/clear` |
| 上传到工作区文件夹 | ✅ | 指定 `workspaceId` + `path` |
| v3 分片上传 | ✅ | `/upload/begin|chunk|finish|abort`，512KB 分片，>512KB 自动使用 |
| 文件引用搜索（@ 提及） | ✅ | `/file-references` |
| 图片/视频预览、下载、收件箱路径 | ✅ | 图片/音频/视频 base64 播放；收件箱显示完整路径；无独立二进制下载流 |

## 6. Git

| 参考功能 | 状态 | 本插件实现 |
| --- | --- | --- |
| 状态与变更列表 | ✅ | 解析 `git status --porcelain=v1 -z --branch`，含未出生分支修复 |
| Diff（工作区/暂存/单文件） | ✅ | `/git/diff`，512KB 截断 |
| 暂存/取消暂存（单文件/全部） | ✅ | `/git/stage`、`/git/unstage` |
| 提交 / 自动暂存 | ✅ | `/git/commit`，无暂存时 `all: true` |
| 模型生成提交信息 | 🟡 | 规则启发式 `/git/commit-message`，不调用模型 |
| 推送 | ✅ | `git push [-u origin branch]`，120s 超时 |
| 分支列表 / 切换 / 新建 | ✅ | `/git/branches`、`/git/checkout`（`create` 支持） |
| 日志 / 提交详情 | ✅ | `/git/log`、`/git/show` |
| 仓库信息（根、origin） | ✅ | `/git/repo` |

## 7. 自动化、插件、模型、子代理

| 参考功能 | 状态 | 本插件实现 |
| --- | --- | --- |
| 定时任务列表/新建/改/暂停/恢复/立即跑/删除 | ✅ | Orca Automation host API + CLI run；历史用 CLI |
| 定时任务运行历史 | ✅ | `/schedule/history` |
| 插件市场搜索/安装/更新/卸载 | 🟡 | 列出已安装插件与目录源；按 id/repo/URL 安装（审批指纹确认）、全部/单个更新、启停、重启、日志、卸载；无独立“搜索目录”UI |
| 插件自身更新（OTA/自更新） | ➖ | 由 Orca 插件管理器负责；未实现插件内自更新/设备 OTA |
| 模型列表、渠道列表 | ✅ | `orca agent models`、`orca account list` |
| 切换模型/账户 | 🟡 | 可切换受管账户；运行中会话换模型未实现（Orca 未暴露该接口）；新建会话可传 model/effort 字段透传 |
| 手机配置自建渠道 | ➖ | 未包含自定义 provider 配置 UI |
| 子代理/Worker 列表、发消息、打断 | ✅ | `orchestration worker-list` + 终端/Agen 回退 |
| 扩展页/SDK、宠物包、性能追踪 | 🟡/➖ | 扩展卡、`perf-trace`、`pet/packs`（空）为兼容端点；无第三方移动扩展包加载器 |

## 8. 通知、语音、远程与其他

| 参考功能 | 状态 | 本插件实现 |
| --- | --- | --- |
| 电脑通知（配对、需要输入、完成） | ✅ | host `notifications.show` |
| 手机离线推送 | ➖ | 浏览器通知 + 页内 Toast；无 APNs/FCM/推送服务 |
| 语音输入/语音笔记/多语音提供商 | 🟡 | 浏览器 `SpeechRecognition` 听写 + 语音文件上传到收件箱；无服务端 STT/TTS 提供商配置与 E2EE 语音流 |
| 界面语言（中文 / English） | ✅ | 桌面 HTML 主面板（含内置状态标签页）与移动 PWA 全量中英双语；默认自动匹配电脑/设备语言，可手动切换并记住选择 |
| 默认匹配电脑语言 | ✅ | HTML 面板（含状态标签）读取 `window.orca.locale`（Orca 界面语言，实测 `zh`）；worker/服务端通知、状态栏、命令结果、活动事件、诊断按系统语言输出；移动端跟随 `navigator.language` 并响应 `languagechange` |
| 更多界面语言（日/韩等） | ➖ | 当前支持中文和 English；其他语言回退到 English。语音听写语言可选中文/English/日本語/한국어 |
| 错误/诊断/扩展卡本地化 | ✅ | 移动端按错误码与诊断/功能 id 映射当前语言；服务器活动事件与诊断详情按电脑语言生成 |
| 手机端二维码扫描 | 🟡 | 用手机相机扫描面板二维码打开链接自动配对；PWA 内无摄像头扫码器 |
| 官方 AI-HUB iOS/Android App | ➖ | 不包含原生 App；提供响应式 PWA，并可配对官方 Orca Mobile App |
| 远程电脑 | ✅ | 面板生成 `orca pair` 访问链接/二维码 |
| 内置浏览器预览（WebSocket） | ➖ | `/preview` 返回 501；请使用桌面 Orca 浏览器或官方 App |
| 叙述（narration）、性能埋点、知识卡片、手机状态 | ✅ | 端点均已提供（部分为兼容端点） |
| 无头独立宿主（`host.js`） | ➖ | 不提供 DSH 无头宿主；插件运行在 Orca 运行时中；`relay/server.mjs` 可独立部署 |

## 9. 平台形态差异

参考项目的主要交付是“DSH 插件 + 原生移动 App（另仓库）+ 桌面 React 面板”。本仓库交付的是单一 Orca 插件：

1. **桌面面板**：单一 HTML 主面板，内部标签为概览 / 设备 / 状态 / 网络 / 远程与 App / 活动 / 日志；原先独立的 Mobile Status 组件面板已合并为「状态」标签，符合 Orca 插件规范（`orca plugin validate/check/test/shot` 全部通过）。插件 PNG 图标与右侧活动栏 SVG 图标均为手机图标。
2. **移动客户端**：PWA（`/mobile/`）直接由插件服务，无需安装 App；另有官方 Orca Mobile 配对入口。
3. **数据后端**：从 DSH 的 `webServer`/sessions/workspaces 服务改为 Orca host API + `orca` CLI + git/fs。
4. **中继**：从参考的 WebSocket 多路复用中继改为零依赖 HTTP 长轮询中继，保留相同的 E2EE 协议、配对链接与 `X-Relay-Secret` 思路；代价是中继上不保留 SSE。
5. **国际化**：新增独立的中英双语体系（`panel/i18n.js`、`mobile/i18n.js`、`src/shared/ui-i18n.ts`），默认跟随电脑/手机语言；Orca manifest 静态元数据（设置/命令标题）仍为英文。
