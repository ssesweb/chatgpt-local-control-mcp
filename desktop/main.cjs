"use strict";

const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { createAppIconPng, createMacTrayIconPng } = require("./icon-gen.cjs");
const { RuntimeManager } = require("./runtime-manager.cjs");

const APP_DIR = path.resolve(__dirname, "..");
const EXE_DIR = path.dirname(process.execPath);
const IS_PORTABLE_MODE = fs.existsSync(path.join(EXE_DIR, "portable.flag"));
const IS_DEV_REPO = fs.existsSync(path.join(APP_DIR, ".git")) && !IS_PORTABLE_MODE;
const IS_SILENT_LAUNCH = process.argv.includes("--silent");
const IS_SMOKE_TEST = process.argv.includes("--smoke-test");

function resolveRuntimePaths() {
  const dataDir = IS_PORTABLE_MODE
    ? path.join(EXE_DIR, "data")
    : IS_DEV_REPO
    ? APP_DIR
    : app.getPath("userData");
  const binCandidates = [
    process.resourcesPath ? path.join(process.resourcesPath, "bin") : "",
    path.join(EXE_DIR, "resources", "bin"),
    path.join(APP_DIR, "bin"),
  ];
  const binDir = binCandidates.find((d) => d && fs.existsSync(d)) || "";
  return {
    appDir: APP_DIR,
    dataDir,
    binDir,
    isBundled: !IS_DEV_REPO,
    mode: IS_PORTABLE_MODE ? "portable" : IS_DEV_REPO ? "dev" : "installed",
  };
}

let activeRuntimeForErrors = null;
process.on("uncaughtException", (err) => {
  const code = err && err.code ? String(err.code) : "";
  const msg = err && err.message ? String(err.message) : String(err);
  if (msg === "aborted" || code === "ECONNRESET" || code === "EPIPE") {
    return;
  }
  activeRuntimeForErrors?.writeAppLog("error", `uncaughtException: ${err?.stack || msg}`);
});
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
  if (msg === "aborted" || msg.includes("AbortError")) {
    return;
  }
  activeRuntimeForErrors?.writeAppLog("error", `unhandledRejection: ${msg}`);
});

app.setName("MCP 本地控制");
if (process.platform === "win32") {
  app.setAppUserModelId("vip.quietphoenix.mcp.control");
}

const gotSingleInstanceLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

class McpDesktopApplication {
  constructor() {
    this.win = null;
    this.tray = null;
    this.quitting = false;
    this.disposedDone = false;
    this.lastTrayLevel = "";
    this.rendererWatcher = null;
    const paths = resolveRuntimePaths();
    this.runtimePaths = paths;
    this.runtime = new RuntimeManager(paths.appDir, {
      dataDir: paths.dataDir,
      binDir: paths.binDir,
      isBundled: paths.isBundled,
      mode: paths.mode,
    });
    activeRuntimeForErrors = this.runtime;

    this.appIcon = nativeImage.createFromBuffer(createAppIconPng(64, null));
    const makeTrayIcon = (level) => {
      if (process.platform === "darwin") {
        const img = nativeImage.createFromBuffer(createMacTrayIconPng(36, level), {
          width: 18,
          height: 18,
          scaleFactor: 2,
        });
        img.setTemplateImage(true);
        return img;
      }
      return nativeImage.createFromBuffer(createAppIconPng(32, level));
    };
    this.trayIcons = {
      healthy: makeTrayIcon("healthy"),
      partial: makeTrayIcon("partial"),
      error: makeTrayIcon("error"),
      stopped: makeTrayIcon("stopped"),
    };
  }

  isEffectiveDark() {
    const mode = this.runtime.settings?.theme || "auto";
    if (mode === "dark") return true;
    if (mode === "light") return false;
    return nativeTheme.shouldUseDarkColors;
  }

  getOverlayColors() {
    const dark = this.isEffectiveDark();
    return dark
      ? { color: "#121214", symbolColor: "#a1a1aa", height: 40 }
      : { color: "#f5f5f7", symbolColor: "#52525b", height: 40 };
  }

  syncWindowOverlayTheme() {}

  async bootstrap() {
    Menu.setApplicationMenu(null);
    this.registerIpcHandlers();
    this.bindRuntimeEvents();
    const silent = IS_SILENT_LAUNCH || Boolean(this.runtime.settings.silentStartup);
    const lightweight = this.runtime.settings.lightweightModeOnClose !== false;
    if (!silent || IS_SMOKE_TEST || !lightweight) {
      this.createMainWindow({ forceShow: false });
    } else if (process.platform === "darwin") {
      app.dock?.hide();
    }
    this.createTray();
    if (IS_DEV_REPO) {
      this.watchRendererFiles();
    }
    await this.runtime.initialize();
    this.updateTray(this.runtime.getSnapshot());
    if (!IS_SMOKE_TEST) {
      setTimeout(() => {
        void this.runtime.checkForUpdates({ silent: true });
      }, 3000);
    }

    nativeTheme.on("updated", () => {
      this.syncWindowOverlayTheme();
    });

    if (IS_SMOKE_TEST) {
      setTimeout(async () => {
        const snap = this.runtime.getSnapshot();
        process.stdout.write(
            `MCP_DESKTOP_SMOKE_OK:${JSON.stringify({
              phase: snap.phase,
              hasTray: Boolean(this.tray),
              hasWindow: Boolean(this.win && !this.win.isDestroyed()),
              mode: this.runtimePaths.mode,
              dataDir: this.runtimePaths.dataDir,
              hasBundledSsh: fs.existsSync(this.runtime.resolveSshBinary()),
              hasBundledCloudflared: fs.existsSync(this.runtime.resolveCloudflaredBinary()),
            })}\n`
        );
        this.quitting = true;
        this.disposedDone = true;
        this.rendererWatcher?.close?.();
        await this.runtime.dispose();
        app.exit(0);
      }, 900);
    }
  }

  resolveRendererIndex() {
    const distIndex = path.join(__dirname, "renderer-dist", "index.html");
    if (fs.existsSync(distIndex)) return distIndex;
    return path.join(__dirname, "renderer", "index.html");
  }

  watchRendererFiles() {
    const distDir = path.join(__dirname, "renderer-dist");
    const watchDir = fs.existsSync(distDir) ? distDir : path.join(__dirname, "renderer");
    let reloadDebounce = null;
    try {
      this.rendererWatcher = fs.watch(watchDir, () => {
        clearTimeout(reloadDebounce);
        reloadDebounce = setTimeout(() => {
          if (this.win && !this.win.isDestroyed() && !this.quitting) {
            this.win.webContents.reloadIgnoringCache();
          }
        }, 180);
      });
    } catch {}
  }

  createMainWindow({ forceShow = false } = {}) {
    const silent = !forceShow && (IS_SILENT_LAUNCH || Boolean(this.runtime.settings.silentStartup));
    const dark = this.isEffectiveDark();
    const isMac = process.platform === "darwin";

    const win = new BrowserWindow({
      title: "MCP 本地控制",
      icon: this.appIcon,
      width: 860,
      height: 540,
      minWidth: 780,
      minHeight: 480,
      show: false,
      frame: isMac ? true : false,
      ...(isMac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 11 } } : {}),
      backgroundColor: dark ? "#121215" : "#f4f5f7",
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.win = win;

    win.once("ready-to-show", () => {
      if (this.win !== win || win.isDestroyed()) return;
      if ((forceShow || !silent) && !IS_SMOKE_TEST && !this.quitting) {
        if (process.platform === "darwin") {
          app.dock?.show();
        }
        win.show();
        win.focus();
      } else if (process.platform === "darwin" && silent) {
        app.dock?.hide();
      }
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith("https://") || url.startsWith("http://")) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });

    win.on("close", (event) => {
      if (this.quitting) return;
      const lightweight = this.runtime.settings.lightweightModeOnClose !== false;
      if (lightweight) {
        if (process.platform === "darwin") {
          app.dock?.hide();
        }
        return;
      }
      event.preventDefault();
      win.hide();
      if (process.platform === "darwin") {
        app.dock?.hide();
      }
    });

    win.on("closed", () => {
      if (this.win === win) {
        this.win = null;
      }
    });

    void win.loadFile(this.resolveRendererIndex());
  }

  showMainWindow() {
    if (this.quitting) return;
    if (!this.win || this.win.isDestroyed()) {
      this.createMainWindow({ forceShow: true });
      return;
    }
    if (process.platform === "darwin") {
      app.dock?.show();
    }
    if (this.win.isMinimized()) {
      this.win.restore();
    }
    this.win.show();
    this.win.focus();
  }

  createTray() {
    const snap = this.runtime.getSnapshot();
    const icon = this.trayIcons[snap.trayLevel] || this.trayIcons.stopped;
    this.tray = new Tray(icon);
    this.tray.setToolTip("MCP 本地控制");
    this.tray.on("click", () => this.showMainWindow());
    this.tray.on("double-click", () => this.showMainWindow());
    this.rebuildTrayMenu(snap);
  }

  updateTray(snapshot) {
    if (!this.tray) return;
    const level = snapshot.trayLevel || "stopped";
    if (level !== this.lastTrayLevel) {
      this.tray.setImage(this.trayIcons[level] || this.trayIcons.stopped);
      this.lastTrayLevel = level;
    }
    const labels = {
      idle: "未连接",
      connecting: "正在建立隧道",
      connected: "已连接",
      disconnecting: "正在断开",
      error: "连接未成功",
    };
    this.tray.setToolTip(`MCP 本地控制 - ${labels[snapshot.phase] || "未连接"}`);
    this.rebuildTrayMenu(snapshot);
  }

  rebuildTrayMenu(snapshot) {
    if (!this.tray) return;
    const isConnected = snapshot.phase === "connected";
    const isBusy = snapshot.phase === "connecting" || snapshot.phase === "disconnecting";

    const menu = Menu.buildFromTemplate([
      {
        label: "显示主窗口",
        click: () => this.showMainWindow(),
      },
      {
        label: "复制连接地址",
        enabled: snapshot.hasConnectorUrl,
        click: () => {
          const full = this.runtime.getConnectorUrl({ masked: false });
          if (full) clipboard.writeText(full);
        },
      },
      { type: "separator" },
      {
        label: isConnected ? "断开连接" : "开启连接 (沿用上次权限)",
        enabled: !isBusy,
        click: () => {
          if (isConnected) {
            void this.runtime.stopSession();
          } else {
            this.showMainWindow();
            void this.runtime.startSession();
          }
        },
      },
      { type: "separator" },
      {
        label: "退出",
        click: () => {
          this.quitting = true;
          app.quit();
        },
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  bindRuntimeEvents() {
    this.runtime.on("state", (state) => {
      this.updateTray(state);
      this.syncWindowOverlayTheme();
      if (this.win && !this.win.isDestroyed()) {
        this.win.webContents.send("mcp-desktop:state", state);
      }
    });
    this.runtime.on("audit-event", (entry) => {
      if (this.win && !this.win.isDestroyed()) {
        this.win.webContents.send("mcp-desktop:audit-event", entry);
      }
    });
    this.runtime.on("log-line", (entry) => {
      if (this.win && !this.win.isDestroyed()) {
        this.win.webContents.send("mcp-desktop:log-line", entry);
      }
    });
  }

  applyAutoLaunchSetting(launchAtStartup, silentStartup) {
    try {
      app.setLoginItemSettings({
        openAtLogin: Boolean(launchAtStartup),
        openAsHidden: Boolean(silentStartup),
        args: silentStartup ? ["--silent"] : [],
      });
    } catch {}
  }

  registerIpcHandlers() {
    ipcMain.handle("mcp-desktop:invoke", async (_event, action, payload = {}) => {
      switch (action) {
        case "getState":
          return this.runtime.getSnapshot();
        case "winMinimize":
          this.win?.minimize();
          return { ok: true };
        case "winToggleMaximize":
          if (this.win?.isMaximized()) this.win.unmaximize();
          else this.win?.maximize();
          return { ok: true, maximized: Boolean(this.win?.isMaximized()) };
        case "winClose":
          this.win?.close();
          return { ok: true };
        case "startSession":
          return await this.runtime.startSession(payload);
        case "stopSession":
          return await this.runtime.stopSession();
        case "authorizeCloudflare":
          return await this.runtime.authorizeCloudflareLogin();
        case "copyConnectorUrl": {
          const full = this.runtime.getConnectorUrl({ masked: false });
          if (!full) throw new Error("当前尚未建立连接");
          clipboard.writeText(full);
          return { ok: true };
        }
        case "copyText":
          clipboard.writeText(String(payload.text ?? ""));
          return { ok: true };
        case "updatePermission":
          return await this.runtime.updatePermission(payload.key, Boolean(payload.enabled));
        case "updatePermissionsBatch":
          return await this.runtime.updatePermissionsBatch(payload.permissions || {});
        case "pickDirectory": {
          const res = await dialog.showOpenDialog(this.win, {
            title: "选择授权访问的目录",
            properties: ["openDirectory"],
          });
          if (res.canceled || !res.filePaths?.[0]) return { canceled: true, path: null };
          return { canceled: false, path: res.filePaths[0] };
        }
        case "updateAllowedRoots":
          return await this.runtime.updateAllowedRoots(payload.roots);
        case "updateDesktopSettings": {
          const updated = this.runtime.saveSettings(payload);
          if (payload.launchAtStartup !== undefined || payload.silentStartup !== undefined) {
            this.applyAutoLaunchSetting(updated.launchAtStartup, updated.silentStartup);
          }
          this.syncWindowOverlayTheme();
          this.runtime.emitState();
          return this.runtime.getSnapshot();
        }
        case "getGuide":
          return { content: this.runtime.readGuideContent() };
        case "saveGuide":
          return this.runtime.saveGuideContent(payload.content);
        case "discoverLocalTools":
          return this.runtime.discoverLocalTools();
        case "importLocalFrpcConfig":
          return this.runtime.importLocalFrpcConfig();
        case "checkUpdates":
          return await this.runtime.checkForUpdates({ silent: false });
        case "openExternalUrl": {
          const rawUrl = String(payload?.url || "").trim();
          if (!/^https:\/\/[a-zA-Z0-9.-]+/.test(rawUrl)) {
            throw new Error("仅允许打开 HTTPS 链接");
          }
          await shell.openExternal(rawUrl);
          return { ok: true };
        }
        case "getLogs":
          return { records: this.runtime.readLogs(payload.source || "audit", payload.limit || 300) };
        case "clearLogs":
          return await this.runtime.clearLog(payload.source || "audit");
        case "openPath": {
          const target =
            payload.which === "logs"
              ? this.runtime.logDir
              : payload.which === "audit"
              ? this.runtime.auditDir
              : payload.path || this.runtimePaths.dataDir;
          await shell.openPath(target);
          return { ok: true };
        }
        default:
          throw new Error(`Unknown action: ${action}`);
      }
    });
  }
}

if (gotSingleInstanceLock) {
  let desktopApp = null;

  app.on("window-all-closed", (event) => {
    event.preventDefault();
  });

  app.on("second-instance", () => {
    desktopApp?.showMainWindow();
  });

  app.on("activate", () => {
    desktopApp?.showMainWindow();
  });

  app.whenReady().then(async () => {
    desktopApp = new McpDesktopApplication();
    await desktopApp.bootstrap();
  });

  app.on("before-quit", (event) => {
    if (desktopApp && !desktopApp.disposedDone) {
      event.preventDefault();
      desktopApp.quitting = true;
      desktopApp.disposedDone = true;
      desktopApp.rendererWatcher?.close?.();
      void desktopApp.runtime.dispose().finally(() => {
        app.exit(0);
      });
    }
  });
}
