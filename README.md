# MCP 本地控制

> [!IMPORTANT]
> **项目已更名并迁移至全新独立仓库：[LocalMCP（本地智控）· ssesweb/local-mcp](https://github.com/ssesweb/local-mcp)**
>
> 本仓库仅作为早期历史存档保留，不再更新。最新代码（MIT 开源）、中英自适应 Windows 安装包、macOS Apple Silicon DMG 与跨智能体功能均已迁至新仓：
> - 新仓库主页：https://github.com/ssesweb/local-mcp
> - 最新安装包下载：https://github.com/ssesweb/local-mcp/releases/latest
> - 老用户迁移：安装新版首次启动会自动把旧配置只复制不删除地迁至 `%APPDATA%\local-mcp`（macOS 为 `~/Library/Application Support/local-mcp`）。

让 ChatGPT、Gemini 等支持 MCP（Model Context Protocol）的客户端，通过可控权限安全访问本机文件、终端与桌面。

`历史存档 v0.3.0` · [前往新版 LocalMCP](https://github.com/ssesweb/local-mcp) · [下载最新版](https://github.com/ssesweb/local-mcp/releases/latest) · [本仓旧版日志](https://github.com/ssesweb/chatgpt-local-control-mcp/releases/tag/v0.3.0)

<br>

<p align="center">
  <img src="docs/screenshots/desktop-win-connected.jpg" width="820" alt="Windows 已连接状态" />
</p>
<p align="center"><sub>Windows · 智能路由已连接（连接密钥默认掩码保护）</sub></p>

<br>

<p align="center">
  <img src="docs/screenshots/desktop-mac-standby.jpg" width="820" alt="macOS 桌面端与顶部菜单栏常驻" />
</p>
<p align="center"><sub>macOS · 原生 Apple Silicon 桌面端与菜单栏常驻</sub></p>

<br>

## 下载（历史存档）

> 建议直接前往新仓库 **[LocalMCP Releases](https://github.com/ssesweb/local-mcp/releases/latest)** 下载最新版本。以下仅保留本仓最后一版存档：

安装包内置 Electron Node 运行时与隧道组件（`ssh` / `cloudflared` / `frpc`），无需额外配置环境。

| 平台 | 类型 | 版本 | 下载 |
| :--- | :--- | :--- | :--- |
| Windows x64 | 安装版（MSI） | v0.3.0 | [MCP-Local-Control-0.3.0-win-x64.msi](https://github.com/ssesweb/chatgpt-local-control-mcp/releases/download/v0.3.0/MCP-Local-Control-0.3.0-win-x64.msi) |
| Windows x64 | 绿色便携版（ZIP） | v0.3.0 | [MCP-Local-Control-0.3.0-win-x64-portable.zip](https://github.com/ssesweb/chatgpt-local-control-mcp/releases/download/v0.3.0/MCP-Local-Control-0.3.0-win-x64-portable.zip) |
| macOS Apple Silicon (M1–M4) | 安装镜像（DMG） | v0.3.0 | [MCP-Local-Control-0.3.0-mac-arm64.dmg](https://github.com/ssesweb/chatgpt-local-control-mcp/releases/download/v0.3.0/MCP-Local-Control-0.3.0-mac-arm64.dmg) |

- **Windows 安装版**：数据保存于 `%APPDATA%\MCP 本地控制`；**便携版**：解压即用，数据独立保存于同级 `data/` 目录。
- **macOS**：打开 DMG 后拖入「应用程序」；首次启动如遇未签名提示，在「系统设置 → 隐私与安全性」中点击「仍要打开」。

<br>

## 快速使用

1. 启动 **MCP 本地控制**，点击中心圆环 **开启连接**。默认「智能路由」自动择优建隧道，并在断线时切备重连。
2. 点击 **复制完整地址**，填入 ChatGPT / Gemini 自定义 MCP 连接器（认证选 `No authentication`，密钥已附带在地址中）。
3. 关闭主窗口默认进入轻量模式：释放前端内存，后台保持服务、公网隧道与托盘/菜单栏在线。

<br>

## 核心能力

- **智能隧道路由**：支持 Cloudflare 授权固定域名、自定义 FRP（`frpc`，支持一键导入本机 Frpc-Desktop 服务端配置）、Tunnl.gg、localhost.run 与 Cloudflare 临时隧道，自动择优并指数退避重连。
- **跨智能体协作中枢**：内置 `agent_list`、`agent_register`、`agent_dispatch`、`agent_result`、`agent_notify` 5 个无状态工具，支持 Antigravity / Codex / Claude Code / Gemini CLI 统一发现与异步派活、多实例互调（`agent1`/`agent2`/`pm`）、MCP 2026-07-28 五态任务句柄与 push/inbox 双模通知。
- **细粒度权限与目录控制**：文件写入、命令执行、截屏与键鼠、智能体调度开关实时热生效，支持多目录白名单管理。
- **密钥与审计保护**：连接地址默认掩码防偷窥，支持固定密钥（≥8 位）或每次连接自动轮换短密钥，高权限调用全量写入本地审计日志。
- **本地 AI 工具引导**：支持编辑 `GUIDE.md` 连接引导与自定义设备名称，自动发现本机 Codex、Claude Code、Cursor、Gemini 等目录一键接入。
- **内置工具**：状态检查、目录浏览、文件读写、代码诊断（`tsc` / `ESLint` / `ruff`）、终端命令、截屏、打开应用、Windows 键鼠操作、macOS AppleScript 与跨智能体协作工具。

<br>

## 从源码运行

命令行服务需要 Node.js 20+；桌面端开发与打包（Electron 45）需要 Node.js 22.12+。

```bash
npm ci
npx install-electron
npm run desktop:ui
npm run desktop
```

- 运行自动化测试：`npm test`（覆盖协议兼容、隧道启动、跨智能体协同与 FRP 配置）
- 仅运行命令行服务：`npm start`（环境变量见 [`.env.example`](.env.example)）
- 本地构建桌面发布包：Windows 执行 `npm run desktop:release`，macOS 执行 `npm run desktop:release-mac`（缺 `electron` / `cloudflared` / `frpc` 时自动按固定版本拉取）

<br>

## CI 与自动发版

仓库已接入 GitHub Actions，全程仅使用公开仓库免费的标准托管 Runner（`ubuntu-latest`、`windows-latest`、`macos-15`）：

- **主干 CI（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）**：`push` / `PR` 到 `main` 时自动运行 `npm ci`、语法检查、`npm test` 与 `npm run desktop:ui`。
- **双端打包与发版（[`.github/workflows/release.yml`](.github/workflows/release.yml)）**：
  - 并行在 `windows-latest` 构建 MSI + UTF-8 便携 ZIP、在 `macos-15`（Apple Silicon `arm64`）构建 DMG，自动拉取固定版本 `cloudflared`（`2026.11.2`）与 `frpc`（`v0.72.0`）并做原生可执行自检与隐私文件拦截（禁止打入本地 `GUIDE.md` / `.env`），最后汇总生成 `SHA256SUMS.txt`。
  - 推送 `v*` 标签自动创建或更新 GitHub Release：

```bash
git tag v0.3.1
git push origin v0.3.1
```

  - 手动验证打包不发版：在 GitHub Actions 页面执行 **Release -> Run workflow**（默认 `dry_run=true`，仅上传 Actions Artifact，不改动 Release）。

<br>

## 安全说明

带 `secret-key` 的地址等同本机控制权限，仅用于本人可信客户端。macOS 截屏与 AppleScript 自动化需在「系统设置 → 隐私与安全性」中授予对应系统权限。
