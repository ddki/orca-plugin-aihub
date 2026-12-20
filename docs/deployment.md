# 部署与网络指南

## 1. 运行环境

- **Orca 桌面端**（已验证 1.4.316）或其他加载本插件的 Orca 运行时；插件在受信任的独立 Node worker 中运行。
- 插件不需要 `npm install` 即可加载：worker/mobile/relay 代码全部随仓库提供，第三方代码仅 `vendor/qrcode.cjs` 与 `mobile/vendor/noble.js`（已内嵌）。
- 可选外部工具：`cloudflared`、`frpc`、`orca` CLI（Orca 自带；插件会通过绝对路径查找以避开 worker 当前目录与 `Orca.exe` 同名冲突）。
- 中继服务器：任意带 Node.js ≥ 20 的 Linux / macOS / Windows 主机，零第三方依赖。

## 2. 加载插件

开发/本地使用：

```sh
cd orca-plugin-aihub
orca plugin validate .
orca plugin dev load . --json          # 首次失败会输出 approvalFingerprint
orca plugin dev load . --approve ap1-...
```

加载成功后：

- 状态栏显示 `Mobile :<端口>`；
- 右侧边栏只出现一个 **AI-HUB Mobile** 面板（标签：概览 / 设备 / 状态 / 网络 / 远程与 App / 活动 / 日志），状态页紧跟在设备后面，不再创建独立的外部状态标签；
- `orca plugin dev request . mobile.state --json` 可查看实时状态；
- `orca plugin logs local.mobile` 查看 worker 日志。

发布安装：仓库根目录即插件目录；推送到 GitHub 后可通过 Orca 插件目录或 Git URL 安装。

## 3. 局域网直连（默认）

- 默认端口 **51887**（`lanPort` 可改）。
- 端口被占用时：先尝试保存的端口；若被占用且未开启 `fixedPort`，自动向后寻找可用端口（最多 100 个，最后回退系统分配端口）并保存到插件存储。
- 勾选 `Keep configured port` 后，端口被占用会报错而不是换端口。
- `LAN direct connection` 关闭时只监听 `127.0.0.1`（适合纯中继/隧道模式）。
- `Bind address` 默认 `0.0.0.0`；只允许本机访问可改成 `127.0.0.1`。
- 防火墙需放行所选端口（Windows 首次监听时通常由系统弹窗确认；Linux 如 `ufw allow 51887/tcp`）。

手机与电脑需在同一 Wi-Fi 或可路由内网；不同网段可用 Tailscale（见 §7）或中继。

## 4. 自托管中继

### 4.1 启动

```sh
# Linux / macOS
cd orca-plugin-aihub
PORT=8787 RELAY_SECRET='replace-with-a-long-random-secret' node relay/server.mjs
```

```powershell
# Windows PowerShell
$env:PORT='8787'; $env:RELAY_SECRET='replace-with-a-long-random-secret'; node relay/server.mjs
```

中继暴露：

- `GET /health`：健康检查；
- `POST /relay/<instance>/pull?wait=25`：桌面插件长轮询拉取手机请求（需 `X-Relay-Secret`）；
- `POST /relay/<instance>/respond/<requestId>`：桌面回传响应（需 `X-Relay-Secret`）；
- `/r/<instance>/*`：手机侧公开代理入口。

### 4.2 在 Orca 面板配置

1. 打开 **AI-HUB Mobile → 网络（Network）**；
2. `中继服务器地址`（Relay server URL）填中继根地址（如 `https://relay.example.com` 或 `http://host:8787`），保存；
3. `中继共享密钥`（Relay shared secret）填与 `RELAY_SECRET` 相同的值并点「保存并连接」（Save & connect）：该按钮会同时保存上方中继地址与回退设置、把密钥存入 Orca 加密插件 secrets（键名 `relaySecret`）并立即重连；
4. 密钥输入框留空保存会保留已有密钥；需要清除请点「清除密钥」（Clear secret）。如果只修改了地址，也可以点表单底部「保存设置」——插件会检测到 `relayUrl`/`publicRelayFallback` 变化并自动重连；
5. 连接成功后 `Relay` 状态变为 Connected，配对二维码/链接自动改用 `https://relay.example.com/r/<instance>`。

如果先不配置 `RELAY_SECRET`，中继会在启动日志里提示 `relay secret: NOT set`，任何人都能向 `/relay/<instance>/pull` 注册/拉取，因此公网部署务必设置。

### 4.3 systemd 示例

```ini
# /etc/systemd/system/aihub-relay.service
[Unit]
Description=AI-HUB Mobile Relay
After=network-online.target
Wants=network-online.target

[Service]
Restart=on-failure
WorkingDirectory=/opt/orca-plugin-aihub
Environment=PORT=8787
Environment=HOST=127.0.0.1
Environment=RELAY_SECRET=replace-with-a-long-random-secret
ExecStart=/usr/bin/node relay/server.mjs
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

配合 Nginx/Caddy 反向代理 HTTPS：

```caddy
relay.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

Nginx 示例（注意 SSE 在本中继下不使用，但请保持长连接超时足够）：

```nginx
server {
  listen 443 ssl http2;
  server_name relay.example.com;
  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_read_timeout 120s;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

### 4.4 中继行为

- 桌面每 25s 一次长轮询；有手机请求会立即唤醒。
- 中继支持任意 HTTP 方法/路径/请求体转发，剥掉 `/r/<instance>` 前缀后交给宿主移动服务。
- 中继不支持 `text/event-stream` 流式转发：宿主对 SSE 返回 `503 relay_stream_unsupported`，移动端自动切换为 2.5s 轮询加页面定时刷新。
- 单请求体上限 16MB（中继）与 16MB × 4/3（宿主加密信封）；响应上限 16MB（中继）。
- 实例 10 分钟无活动会被清理。
- 配对票据只出现在二维码/链接的片段里，由手机直接发给宿主（经中继密文传输），中继无法读取。

## 5. Cloudflare Quick Tunnel（cloudflared）

1. 安装 `cloudflared` 并确保在 PATH 中（或在面板填写绝对路径）。
2. 面板 → 网络（Network）→ `自动隧道`（Automatic tunnel）选 `Cloudflare 临时隧道（cloudflared）`。
3. 保存后插件在移动服务启动时运行：

```sh
cloudflared tunnel --url http://127.0.0.1:<port> --no-autoupdate
```

4. 插件从输出解析 `https://<random>.trycloudflare.com` 作为 Public URL，配对链接自动使用它。
5. 限制：Quick Tunnel 地址每次启动变化且不保证可用性；生产建议命名隧道或自建中继。

## 6. frp（frpc）

1. 准备 `frpc.toml` / `frpc.ini`，把本地端口指向移动服务端口（例如 `localPort = 51887`）。
2. 面板 → 网络（Network）→ `自动隧道`（Automatic tunnel）选 `frp 客户端（frpc）`，填写 `frpc` 可执行路径和配置文件路径。
3. 保存后插件启动 `frpc -c <config>`；frpc 日志会写入插件日志（前缀 `[frpc]`）。
4. 公网地址由你的 frpc 配置决定；`Public URL` 不会自动推断（保持为空，手动用你的域名/端口配置配对地址或填写 `serverName` 供识别）。建议同时配置 `relayUrl` 或直接让手机访问映射后的域名。

## 7. Tailscale / IPv6 / 自定义地址

- **Tailscale**：电脑与手机都加入 tailnet 后，面板二维码默认 LAN 地址可能仍是内网 IP；在手机「更多 → 设备与连接 → 修改连接地址」填入 `http://<tailscale-ip>:<port>` 即可保留凭据切换。或者在面板 Network 修改 `Bind address`/`serverName` 后分享 Tailscale 地址。
- **IPv6**：`connection-info` 返回本机非链路本地 IPv6 候选；手机有 IPv6 且防火墙放行时可直接使用 `http://[addr]:port`，再配 `serverName`。
- **固定域名/反向代理**：把 HTTPS 反代到移动服务端口；配对时手填地址或把链接中的 baseUrl 改为反代地址（保持 `i`/`t` 不变即可配对，因为票据绑定的是 instanceId 而不是地址）。

## 8. 验证与自检

面板 → 概览（Overview）→ **运行自检**（Run self-check）或移动端「更多 → 活动与日志 → 诊断 → 运行诊断」，检查：

- Mobile server（端口/监听）
- Protocol v2 crypto（派生密钥长度）
- Pairing ticket / 设备数
- Upload inbox（可写）
- Orca CLI（绝对路径可执行）
- Orca host API
- LAN addresses
- Relay（配置时检查连接）

中继冒烟测试：

```sh
node scripts/relay-smoke.mjs "http://127.0.0.1:8787/r/<instance>/mobile/#pair=..."
```

脚本会通过中继配对临时设备、调用加密 API（状态/会话/工作区/加密 POST）、确认 `relay_stream_unsupported` 降级，最后自我吊销。配对链接从面板或 `orca plugin dev request . mobile.state` 获取。

## 9. 无头/服务器说明

- 本插件依赖 Orca 的插件运行时（host API、CLI、settings/storage/secrets）。在没有桌面窗口的 Orca 运行时中，只要该运行时加载插件，worker 与移动服务即可工作；`relay/server.mjs` 可以独立部署在无 Orca 的公网 VPS 上。
- 与原 `dsh-mobile-plugin` 的 `host.js` 不同，本插件不提供独立的 DSH 无头宿主；Orca 侧的会话/Agent 数据来自所运行的 Orca 实例。
- 如只需移动端而桌面关机，Orca 必须运行在某台机器（或 `orca serve` 等远程运行时，如果该环境加载插件）；中继只做转发，不保存业务数据。
