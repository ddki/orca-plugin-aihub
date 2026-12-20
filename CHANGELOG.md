# Changelog

## 1.0.0 — 2026-12-20

首个版本：

- Orca trusted-worker 插件 `mobile`（manifest v2），HTML 主面板 + Components 状态面板。
- 协议 v2 E2EE 配对、请求/响应信封、SSE 逐帧加密，与 `dsh-mobile-plugin` 测试向量逐字节一致。
- 移动 PWA（中英双语、深/浅色、iPhone/桌面响应式）：会话/聊天、工作区、文件/收件箱、Git、自动化、插件、模型与账户、子代理、扩展卡、活动/日志/诊断、设备与连接、设置、关于。
- 浏览器纯 JS 加密（noble），在普通 HTTP 局域网页面也可工作。
- 自托管中继 `relay/server.mjs` + 插件中继客户端（`RELAY_SECRET`、长轮询、中继下 SSE 降级轮询）。
- 可选 cloudflared / frpc 自动隧道。
- 官方 Orca Mobile 配对/设备管理、远程电脑访问链接（`orca pair`）。
- 通知、语音听写、附件上传、离线消息队列、审批桥接。
- 国际化支持：桌面面板、Components 状态面板、移动 PWA 与 worker/服务端界面中英双语，默认自动匹配电脑/设备语言；面板与移动端可手动切换并记住选择；错误/诊断/活动/通知本地化。
- 23 个自动化测试 + Orca 面板检查/截图；真实 Orca 1.4.316 端到端验证（含中文默认语言、配对、中继与面板截图）。
