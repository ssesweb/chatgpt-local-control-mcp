# MCP 本地控制（Windows 桌面端）

基于 Electron + React 构建的 Windows 桌面端与系统托盘一体客户端，内置 Node 运行时、`cloudflared`、`frpc` 与 OpenSSH `ssh.exe`，无需手工装环境即可一键建立公网 MCP 连接。

## 核心特性

1. **桌面主窗口 + 托盘轻量常驻**
   - 单实例运行，点击关闭按钮默认释放前端窗口内存、保持后台 MCP 服务与公网隧道在线。
   - 支持 `--silent` 静默启动到系统托盘，随时左键唤起或右键切换连接与退出。
2. **智能隧道路由与自愈**
   - 内置 5 条隧道渠道并按优先级自动择优与断线重连：Cloudflare 授权固定域名 -> 自定义 FRP（`frpc`，支持一键导入本机 `Frpc-Desktop` 服务端配置）-> Tunnl.gg -> localhost.run -> Cloudflare Quick。
   - 建链后自动完成公网端到端健康与鉴权探测。
3. **热生效权限、目录白名单与跨智能体中枢**
   - 写入文件、命令执行、截屏、打开应用、键鼠自动化与跨智能体协同（`AG.HUB` / `ALLOW_AGENTS`）开关实时热生效。
   - 可视化增删 `LOCAL_CONTROL_ROOTS` 白名单目录、自定义设备名称（`MCP_SERVER_NAME`，默认 `Local Control (<主机名>)`）及实时编辑 `GUIDE.md`。
4. **日志与审计**
   - 实时查看后端、隧道与工具调用审计日志，连接地址与各类 Token/密钥默认掩码保护。

## 安装与打包

- **推荐使用发布包**：从 [GitHub Releases](https://github.com/ssesweb/chatgpt-local-control-mcp/releases/latest) 下载 `MCP-Local-Control-<version>-win-x64.msi`（数据目录 `%APPDATA%\MCP 本地控制`）或 `MCP-Local-Control-<version>-win-x64-portable.zip`（解压即用，数据保存在同级 `data/`）。
- **从源码构建发布包**（需 Node.js 22.12+）：

```powershell
npm ci
npm run desktop:release
```

构建脚本会自动拉取缺失的 Electron 运行时、固定版本 `cloudflared` 与 `frpc`，在 `dist-release/` 生成 MSI 与 UTF-8 编码的便携 ZIP。

- **源码模式快速启动**：运行 `npx install-electron && npm run desktop:ui && npm run desktop`，或直接执行本目录的 `install.bat` 生成本地开发快捷启动器。
