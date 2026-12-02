"use strict";

const { EventEmitter } = require("node:events");
const { spawn, execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { pathToFileURL } = require("node:url");
const { promisify } = require("node:util");
const dotenv = require("dotenv");
const {
  buildFrpcToml,
  detectLocalFrpcDesktopConfig,
  ensureFrpcBinary,
  isFrpConfigReady,
  normalizePublicOrigin,
  resolveFrpcBinary,
} = require("./frp-helper.cjs");

const execFileAsync = promisify(execFile);

const UPDATE_SOURCES = [
  "https://cdn.jsdelivr.net/gh/ssesweb/chatgpt-local-control-mcp@main/version.json",
  "https://raw.githubusercontent.com/ssesweb/chatgpt-local-control-mcp/main/version.json",
  "https://api.github.com/repos/ssesweb/chatgpt-local-control-mcp/releases/latest",
];

function compareSemver(a, b) {
  const pa = String(a || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) {
      return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
    }
  }
  return 0;
}

class RuntimeManager extends EventEmitter {
  constructor(rootDir, options = {}) {
    super();
    this.rootDir = rootDir;
    this.dataDir = options.dataDir || rootDir;
    this.binDir = options.binDir || "";
    this.isBundled = Boolean(options.isBundled);
    this.mode = options.mode || "dev";
    this.appVersion = this.readCurrentVersion();
    this.updateInfo = {
      currentVersion: this.appVersion,
      latestVersion: this.appVersion,
      hasUpdate: false,
      notes: [],
      releasePage: "https://github.com/ssesweb/chatgpt-local-control-mcp/releases/latest",
      downloadUrl: "",
      checking: false,
      checkedAt: "",
      error: "",
    };

    this.baseEnvPath = path.join(this.dataDir, ".env");
    this.guidePath = path.join(this.dataDir, "GUIDE.md");
    this.logDir = path.join(this.dataDir, ".mcp-logs");
    this.auditDir = path.join(this.dataDir, ".mcp-audit");
    this.artifactDir = path.join(this.dataDir, ".mcp-artifacts");
    this.sessionEnvPath = path.join(this.artifactDir, "quick-session.env");
    this.settingsPath = path.join(this.artifactDir, "desktop-settings.json");
    this.mainLogPath = path.join(this.logDir, "desktop-main.log");
    this.serverLogPath = path.join(this.logDir, "quick-server.log");
    this.tunnelLogPath = path.join(this.logDir, "quick-tunnel.log");

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.logDir, { recursive: true });
    fs.mkdirSync(this.auditDir, { recursive: true });
    fs.mkdirSync(this.artifactDir, { recursive: true });

    this.disposed = false;
    this.nodeBinary = this.resolveNodeBinary();
    this.settings = this.loadSettings();

    // VPN-like session states: "idle" | "connecting" | "connected" | "disconnecting" | "error"
    this.phase = "idle";
    this.phaseDetail = "";
    this.errorMessage = "";
    this.connectedAt = null;
    this.sessionPort = null;
    this.sessionSecret = "";
    this.publicOrigin = "";
    this.generation = 0;

    this.backendChild = null;
    this.tunnelChild = null;
    this.sseRequest = null;
    this.sseResponse = null;
    this.sseReadline = null;
  }

  readCurrentVersion() {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(this.rootDir, "package.json"), "utf8"));
      if (pkg?.version) return String(pkg.version);
    } catch {}
    return "0.2.0";
  }

  pickPlatformDownloadUrl(downloads, fallbackPage) {
    if (!downloads || typeof downloads !== "object") return fallbackPage;
    if (process.platform === "darwin") return downloads.macDmg || fallbackPage;
    if (this.mode === "portable") return downloads.winPortable || downloads.winMsi || fallbackPage;
    return downloads.winMsi || downloads.winPortable || fallbackPage;
  }

  async checkForUpdates({ silent = false } = {}) {
    if (this.updateInfo.checking) return this.updateInfo;
    this.updateInfo = { ...this.updateInfo, checking: true, error: "" };
    this.emitState();

    let lastErr = "";
    for (const url of UPDATE_SOURCES) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      try {
        const res = await fetch(url, {
          signal: ctrl.signal,
          headers: {
            Accept: "application/json",
            "User-Agent": `MCP-Local-Control/${this.appVersion}`,
          },
        });
        clearTimeout(timer);
        if (!res.ok) {
          lastErr = `HTTP ${res.status}`;
          continue;
        }
        const data = await res.json();
        let latestVersion = "";
        let notes = [];
        let releasePage = "https://github.com/ssesweb/chatgpt-local-control-mcp/releases/latest";
        let downloadUrl = releasePage;

        if (data?.version) {
          latestVersion = String(data.version).replace(/^v/i, "").trim();
          notes = Array.isArray(data.notes) ? data.notes.map(String) : [];
          releasePage = data.releasePage || releasePage;
          downloadUrl = this.pickPlatformDownloadUrl(data.downloads, releasePage);
        } else if (data?.tag_name) {
          latestVersion = String(data.tag_name).replace(/^v/i, "").trim();
          notes = String(data.body || "")
            .split(/\r?\n/)
            .map((l) => l.replace(/^[-*]\s*/, "").trim())
            .filter(Boolean)
            .slice(0, 6);
          releasePage = data.html_url || releasePage;
          downloadUrl = releasePage;
        }

        if (!latestVersion) continue;
        const hasUpdate = compareSemver(latestVersion, this.appVersion) > 0;
        this.updateInfo = {
          currentVersion: this.appVersion,
          latestVersion,
          hasUpdate,
          notes,
          releasePage,
          downloadUrl,
          checking: false,
          checkedAt: new Date().toISOString(),
          error: "",
        };
        this.emitState();
        return this.updateInfo;
      } catch (err) {
        clearTimeout(timer);
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    this.updateInfo = {
      ...this.updateInfo,
      checking: false,
      checkedAt: new Date().toISOString(),
      error: silent ? "" : `检查失败: ${lastErr || "网络不可达"}`,
    };
    this.emitState();
    return this.updateInfo;
  }

  writeAppLog(level, message) {
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}\n`;
    try {
      fs.appendFileSync(this.mainLogPath, line, "utf8");
    } catch {}
  }

  resolveNodeBinary() {
    const startupCfgPath = path.join(this.artifactDir, "startup-config.json");
    try {
      if (fs.existsSync(startupCfgPath)) {
        const cfg = JSON.parse(fs.readFileSync(startupCfgPath, "utf8"));
        if (cfg.NodePath && fs.existsSync(cfg.NodePath)) {
          return cfg.NodePath;
        }
      }
    } catch {}

    const candidates =
      process.platform === "win32"
        ? [
            path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"),
            path.join(
              process.env.LOCALAPPDATA || "",
              "Author Software",
              "nvm",
              "nodejs",
              "node.exe"
            ),
          ]
        : ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];

    for (const item of candidates) {
      if (item && fs.existsSync(item)) return item;
    }
    return process.platform === "win32" ? "node.exe" : "node";
  }

  resolveSshBinary() {
    const ext = process.platform === "win32" ? ".exe" : "";
    const candidates = [
      this.binDir ? path.join(this.binDir, `ssh${ext}`) : "",
      path.join(this.rootDir, "bin", `ssh${ext}`),
      process.platform === "win32" ? "C:\\Windows\\System32\\OpenSSH\\ssh.exe" : "/usr/bin/ssh",
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
    return process.platform === "win32" ? "ssh.exe" : "ssh";
  }

  resolveCloudflaredBinary() {
    const ext = process.platform === "win32" ? ".exe" : "";
    const candidates = [
      this.binDir ? path.join(this.binDir, `cloudflared${ext}`) : "",
      path.join(this.rootDir, "bin", `cloudflared${ext}`),
      path.join(this.rootDir, "node_modules", "cloudflared", "bin", `cloudflared${ext}`),
      path.join(this.rootDir, "node_modules", "cloudflared", "lib", `cloudflared${ext}`),
      path.join(this.rootDir, ".bin", `cloudflared${ext}`),
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
    return process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  }

  readInitialSeedFromDotEnv() {
    try {
      if (!fs.existsSync(this.baseEnvPath)) return {};
      return dotenv.parse(fs.readFileSync(this.baseEnvPath, "utf8"));
    } catch {
      return {};
    }
  }

  loadSettings() {
    const seed = this.readInitialSeedFromDotEnv();
    const seedRoots = String(seed.LOCAL_CONTROL_ROOTS || "")
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter((s) => s && fs.existsSync(s));

    let seedCfHost = "";
    try {
      if (seed.PUBLIC_MCP_URL) seedCfHost = new URL(seed.PUBLIC_MCP_URL).host;
    } catch {}

    const defaults = {
      theme: "auto",
      tunnelProvider: "auto",
      deviceName: String(seed.MCP_SERVER_NAME || "").trim(),
      cfAuthHostname: seedCfHost,
      cfAuthTunnelName: "mcp-local-control",
      frpServerAddr: "",
      frpServerPort: 7000,
      frpAuthToken: "",
      frpUser: "",
      frpProtocol: "tcp",
      frpTlsEnable: false,
      frpProxyType: "http",
      frpRemotePort: "",
      frpCustomDomain: "",
      frpSubdomain: "",
      frpPublicUrl: "",
      launchAtStartup: false,
      silentStartup: false,
      lightweightModeOnClose: true,
      rotateKeyEachSession: true,
      persistedSecretKey: seed.SECRET_KEY?.trim() || crypto.randomUUID(),
      permissions: {
        ALLOW_WRITES: seed.ALLOW_WRITES !== undefined ? seed.ALLOW_WRITES === "1" : true,
        ALLOW_SHELL: seed.ALLOW_SHELL !== undefined ? seed.ALLOW_SHELL === "1" : true,
        ALLOW_SCREENSHOT: seed.ALLOW_SCREENSHOT !== undefined ? seed.ALLOW_SCREENSHOT === "1" : true,
        ALLOW_OPEN: seed.ALLOW_OPEN !== undefined ? seed.ALLOW_OPEN === "1" : true,
        ALLOW_GUI: seed.ALLOW_GUI !== undefined ? seed.ALLOW_GUI === "1" : process.platform === "win32",
        ALLOW_APPLESCRIPT:
          seed.ALLOW_APPLESCRIPT !== undefined
            ? seed.ALLOW_APPLESCRIPT === "1"
            : process.platform === "darwin",
        ALLOW_AGENTS: seed.ALLOW_AGENTS !== undefined ? seed.ALLOW_AGENTS === "1" : true,
      },
      allowedRoots: seedRoots.length > 0 ? seedRoots : [os.homedir()],
    };

    try {
      if (fs.existsSync(this.settingsPath)) {
        const saved = JSON.parse(fs.readFileSync(this.settingsPath, "utf8"));
        return {
          ...defaults,
          ...saved,
          permissions: {
            ...defaults.permissions,
            ...(saved.permissions || {}),
          },
          allowedRoots:
            Array.isArray(saved.allowedRoots) && saved.allowedRoots.length > 0
              ? saved.allowedRoots.filter((p) => p && fs.existsSync(p))
              : defaults.allowedRoots,
        };
      }
    } catch {}
    return defaults;
  }

  generateShortSecret() {
    return crypto.randomBytes(9).toString("base64url");
  }

  getDefaultDeviceName() {
    const rawHost = String(os.hostname() || "")
      .trim()
      .replace(/\.local$/i, "");
    const fallback = process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux";
    return rawHost ? `Local Control (${rawHost})` : `Local Control (${fallback})`;
  }

  saveSettings(partial = {}) {
    const nextPerms = partial.permissions
      ? { ...this.settings.permissions, ...partial.permissions }
      : this.settings.permissions;

    let nextRoots = this.settings.allowedRoots;
    if (Array.isArray(partial.allowedRoots)) {
      const valid = Array.from(
        new Set(
          partial.allowedRoots
            .map((r) => String(r || "").trim())
            .filter((r) => r && fs.existsSync(r))
        )
      );
      if (valid.length === 0) {
        throw new Error("至少保留一个有效目录");
      }
      nextRoots = valid;
    }

    let nextSecret = this.settings.persistedSecretKey;
    if (partial.customSecretKey !== undefined) {
      const cleaned = String(partial.customSecretKey || "").trim();
      if (cleaned.length < 8 || /\s/.test(cleaned)) {
        throw new Error("自定义密钥需至少 8 位且不能包含空格");
      }
      nextSecret = cleaned;
    }
    if (partial.randomizeSecretKey) {
      nextSecret = this.generateShortSecret();
    }

    const rest = { ...partial };
    delete rest.customSecretKey;
    delete rest.randomizeSecretKey;
    if (rest.deviceName !== undefined) {
      rest.deviceName = String(rest.deviceName || "").trim();
    }

    this.settings = {
      ...this.settings,
      ...rest,
      persistedSecretKey: nextSecret || this.generateShortSecret(),
      permissions: nextPerms,
      allowedRoots: nextRoots,
    };
    fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), "utf8");

    if (
      (partial.customSecretKey !== undefined || partial.randomizeSecretKey) &&
      this.phase === "connected" &&
      this.sessionPort &&
      !this.settings.rotateKeyEachSession
    ) {
      this.sessionSecret = this.settings.persistedSecretKey;
      this.writeSessionEnvFile(this.sessionPort, this.sessionSecret);
      this.ensureBackendSse(this.sessionPort, this.sessionSecret);
    } else if (partial.deviceName !== undefined && this.phase === "connected" && this.sessionPort && this.sessionSecret) {
      this.writeSessionEnvFile(this.sessionPort, this.sessionSecret);
    }

    return this.settings;
  }

  getConnectorUrl({ masked = false } = {}) {
    if (this.phase !== "connected" || !this.publicOrigin || !this.sessionSecret) {
      return "";
    }
    const key =
      masked && this.sessionSecret.length > 12
        ? `${this.sessionSecret.slice(0, 6)}...${this.sessionSecret.slice(-4)}`
        : this.sessionSecret;
    return `${this.publicOrigin}/mcp?secret-key=${key}`;
  }

  computeTrayLevel() {
    if (this.phase === "connected") return "healthy";
    if (this.phase === "connecting" || this.phase === "disconnecting") return "partial";
    if (this.phase === "error") return "error";
    return "stopped";
  }

  getSnapshot() {
    return {
      platform: process.platform,
      phase: this.phase,
      phaseDetail: this.phaseDetail,
      errorMessage: this.errorMessage,
      trayLevel: this.computeTrayLevel(),
      connectedAt: this.connectedAt,
      sessionPort: this.sessionPort,
      publicOrigin: this.publicOrigin,
      activeProvider: this.activeProvider || "",
      connectorUrl: this.getConnectorUrl({ masked: false }),
      connectorUrlMasked: this.getConnectorUrl({ masked: true }),
      hasConnectorUrl: Boolean(this.phase === "connected" && this.publicOrigin && this.sessionSecret),
      permissions: { ...this.settings.permissions },
      allowedRoots: [...this.settings.allowedRoots],
      updateInfo: { ...this.updateInfo },
      settings: {
        theme: this.settings.theme,
        tunnelProvider: this.settings.tunnelProvider || "auto",
        deviceName: this.settings.deviceName || "",
        defaultDeviceName: this.getDefaultDeviceName(),
        cfAuthAuthorized: this.hasCloudflareCert(),
        cfAuthHostname: this.settings.cfAuthHostname || "",
        frpServerAddr: this.settings.frpServerAddr || "",
        frpServerPort: Number(this.settings.frpServerPort) || 7000,
        frpAuthToken: this.settings.frpAuthToken || "",
        frpUser: this.settings.frpUser || "",
        frpProtocol: this.settings.frpProtocol || "tcp",
        frpTlsEnable: Boolean(this.settings.frpTlsEnable),
        frpProxyType: this.settings.frpProxyType || "http",
        frpRemotePort: this.settings.frpRemotePort ? String(this.settings.frpRemotePort) : "",
        frpCustomDomain: this.settings.frpCustomDomain || "",
        frpSubdomain: this.settings.frpSubdomain || "",
        frpPublicUrl: this.settings.frpPublicUrl || "",
        frpConfigured: isFrpConfigReady(this.settings),
        frpBinaryReady: Boolean(resolveFrpcBinary({ binDir: this.binDir, dataDir: this.dataDir })),
        launchAtStartup: Boolean(this.settings.launchAtStartup),
        silentStartup: Boolean(this.settings.silentStartup),
        lightweightModeOnClose: this.settings.lightweightModeOnClose !== false,
        rotateKeyEachSession: Boolean(this.settings.rotateKeyEachSession),
        customSecretKey: this.settings.persistedSecretKey || "",
      },
    };
  }

  emitState() {
    if (!this.disposed) {
      this.emit("state", this.getSnapshot());
    }
  }

  async initialize() {
    this.emitState();
  }

  async pickFreePort() {
    return await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        const port = typeof addr === "object" && addr ? addr.port : 18795;
        srv.close(() => resolve(port));
      });
    });
  }

  writeSessionEnvFile(port, secret) {
    const p = this.settings.permissions;
    const lines = [
      `PORT=${port}`,
      "HOST=127.0.0.1",
      "MCP_PATH=/mcp",
      "TUNNEL_MODE=cloudflare",
      "PUBLIC_MCP_URL=",
      `SECRET_KEY=${secret}`,
      `MCP_SERVER_NAME=${String(this.settings.deviceName || "").trim()}`,
      `LOCAL_CONTROL_ROOTS=${this.settings.allowedRoots.join(path.delimiter)}`,
      `ALLOW_WRITES=${p.ALLOW_WRITES ? "1" : "0"}`,
      `ALLOW_SHELL=${p.ALLOW_SHELL ? "1" : "0"}`,
      `ALLOW_UNSAFE_SHELL=${p.ALLOW_SHELL ? "1" : "0"}`,
      `ALLOW_SCREENSHOT=${p.ALLOW_SCREENSHOT ? "1" : "0"}`,
      `ALLOW_OPEN=${p.ALLOW_OPEN ? "1" : "0"}`,
      `ALLOW_GUI=${p.ALLOW_GUI ? "1" : "0"}`,
      `ALLOW_APPLESCRIPT=${p.ALLOW_APPLESCRIPT ? "1" : "0"}`,
      `ALLOW_AGENTS=${p.ALLOW_AGENTS !== false ? "1" : "0"}`,
      "",
    ];
    fs.writeFileSync(this.sessionEnvPath, lines.join(os.EOL), "utf8");
  }

  async startSession(options = {}) {
    if (this.phase === "connecting" || this.phase === "connected") {
      return this.getSnapshot();
    }

    if (options.permissions || options.allowedRoots) {
      this.saveSettings({
        permissions: options.permissions,
        allowedRoots: options.allowedRoots,
      });
    }

    this.generation += 1;
    const gen = this.generation;
    this.phase = "connecting";
    this.phaseDetail = "正在启动本地 MCP 服务";
    this.errorMessage = "";
    this.publicOrigin = "";
    this.connectedAt = null;
    this.emitState();

    try {
      const port = await this.pickFreePort();
      const secret = this.settings.rotateKeyEachSession
        ? this.generateShortSecret()
        : this.settings.persistedSecretKey && this.settings.persistedSecretKey.length >= 8
        ? this.settings.persistedSecretKey
        : this.generateShortSecret();

      this.sessionPort = port;
      this.sessionSecret = secret;
      this.writeSessionEnvFile(port, secret);

      await fsp.writeFile(this.serverLogPath, "", "utf8").catch(() => {});
      await fsp.writeFile(this.tunnelLogPath, "", "utf8").catch(() => {});

      await this.spawnBackend(gen, port);
      if (this.generation !== gen) return this.getSnapshot();

      const provider = this.settings.tunnelProvider || "auto";
      this.activeProvider = "";
      this.phaseDetail = provider === "auto" ? "智能路由 · 正在探测最优通道" : "正在建立临时隧道";
      this.emitState();

      const origin = await this.connectAndVerifyTunnel(provider, gen, port, secret);
      if (this.generation !== gen) return this.getSnapshot();

      this.publicOrigin = origin;
      this.phase = "connected";
      this.phaseDetail = "";
      this.connectedAt = new Date().toISOString();
      this.ensureBackendSse(port, secret);
      this.writeAppLog("info", `Quick tunnel session ready on ${origin} (${this.activeProvider})`);
      this.emitState();
      return this.getSnapshot();
    } catch (err) {
      if (this.generation === gen) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.cleanupChildrenOnly();
        this.phase = "error";
        this.phaseDetail = "";
        this.errorMessage = msg;
        this.writeAppLog("error", `Session start failed: ${msg}`);
        this.emitState();
      }
      return this.getSnapshot();
    }
  }

  async stopSession() {
    if (this.phase === "idle" && !this.backendChild && !this.tunnelChild) {
      return this.getSnapshot();
    }
    this.generation += 1;
    this.phase = "disconnecting";
    this.phaseDetail = "正在关闭隧道与本地服务";
    this.emitState();

    await this.cleanupChildrenOnly();

    this.phase = "idle";
    this.phaseDetail = "";
    this.errorMessage = "";
    this.connectedAt = null;
    this.publicOrigin = "";
    this.activeProvider = "";
    this.sessionPort = null;
    this.sessionSecret = "";
    this.writeAppLog("info", "Quick tunnel session stopped");
    this.emitState();
    return this.getSnapshot();
  }

  async cleanupChildrenOnly() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    this.stopBackendSse();
    const tunnelPid = this.tunnelChild?.pid;
    const backendPid = this.backendChild?.pid;
    this.tunnelChild = null;
    this.backendChild = null;
    await Promise.all([
      tunnelPid ? this.killProcessTree(tunnelPid) : Promise.resolve(),
      backendPid ? this.killProcessTree(backendPid) : Promise.resolve(),
    ]);
  }

  async spawnBackend(gen, port) {
    const useElectronAsNode =
      Boolean(process.versions.electron) && (this.isBundled || !fs.existsSync(this.nodeBinary));
    const bin = useElectronAsNode ? process.execPath : this.nodeBinary;
    const env = {
      ...process.env,
      DOTENV_CONFIG_PATH: this.sessionEnvPath,
      MCP_GUIDE_FILE: this.guidePath,
      PORT: String(port),
      HOST: "127.0.0.1",
      MCP_PATH: "/mcp",
      TUNNEL_MODE: "cloudflare",
      SECRET_KEY: this.sessionSecret,
      MCP_SERVER_NAME: String(this.settings.deviceName || "").trim(),
      LOCAL_CONTROL_ROOTS: this.settings.allowedRoots.join(path.delimiter),
      ALLOW_WRITES: this.settings.permissions.ALLOW_WRITES ? "1" : "0",
      ALLOW_SHELL: this.settings.permissions.ALLOW_SHELL ? "1" : "0",
      ALLOW_UNSAFE_SHELL: this.settings.permissions.ALLOW_SHELL ? "1" : "0",
      ALLOW_SCREENSHOT: this.settings.permissions.ALLOW_SCREENSHOT ? "1" : "0",
      ALLOW_OPEN: this.settings.permissions.ALLOW_OPEN ? "1" : "0",
      ALLOW_GUI: this.settings.permissions.ALLOW_GUI ? "1" : "0",
      ALLOW_APPLESCRIPT: this.settings.permissions.ALLOW_APPLESCRIPT ? "1" : "0",
      ALLOW_AGENTS: this.settings.permissions.ALLOW_AGENTS !== false ? "1" : "0",
      FORCE_COLOR: "0",
    };
    if (useElectronAsNode) {
      env.ELECTRON_RUN_AS_NODE = "1";
    }

    const child = spawn(bin, [path.join(this.rootDir, "src", "server.js")], {
      cwd: this.dataDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.backendChild = child;
    this.pipeChildLogs("backend", gen, child, this.serverLogPath);

    child.once("exit", (code) => {
      if (this.generation !== gen) return;
      this.backendChild = null;
      if (this.phase === "connected") {
        this.phase = "error";
        this.errorMessage = `本地 MCP 服务意外退出 (code=${code ?? 0})`;
        void this.cleanupChildrenOnly();
        this.emitState();
      }
    });

    const ready = await this.waitForHttpReady(`http://127.0.0.1:${port}/health`, 8000, gen);
    if (!ready) {
      throw new Error("本地 MCP 服务启动超时");
    }
  }

  hasCloudflareCert() {
    return fs.existsSync(path.join(os.homedir(), ".cloudflared", "cert.pem"));
  }

  async authorizeCloudflareLogin() {
    const cfBin = this.resolveCloudflaredBinary();
    return await new Promise((resolve, reject) => {
      let settled = false;
      const child = spawn(cfBin, ["tunnel", "login"], {
        cwd: this.dataDir,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let errText = "";
      for (const stream of [child.stdout, child.stderr]) {
        if (!stream) continue;
        stream.on("data", (chunk) => {
          errText += chunk.toString();
        });
      }
      const poll = setInterval(() => {
        if (!settled && this.hasCloudflareCert()) {
          settled = true;
          clearInterval(poll);
          setTimeout(() => {
            try {
              child.kill();
            } catch {}
          }, 800);
          this.emitState();
          resolve({ ok: true });
        }
      }, 500);
      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearInterval(poll);
          reject(err);
        }
      });
      child.once("exit", (code) => {
        clearInterval(poll);
        if (settled) return;
        settled = true;
        if (code === 0 && this.hasCloudflareCert()) {
          this.emitState();
          resolve({ ok: true });
        } else {
          reject(new Error(errText.trim().slice(-140) || "Cloudflare 浏览器授权未完成"));
        }
      });
    });
  }

  async killTunnelOnly() {
    const tunnelPid = this.tunnelChild?.pid;
    this.tunnelChild = null;
    if (tunnelPid) {
      await this.killProcessTree(tunnelPid);
    }
  }

  getAutoProviderOrder() {
    const order = [];
    if (this.hasCloudflareCert() && String(this.settings.cfAuthHostname || "").trim()) {
      order.push("cloudflare_auth");
    }
    if (isFrpConfigReady(this.settings)) {
      order.push("frp_custom");
    }
    order.push("tunnl_gg", "localhost_run", "cloudflare_quick");
    return order;
  }

  getProviderLabel(id) {
    const map = {
      auto: "智能路由",
      tunnl_gg: "Tunnl.gg",
      localhost_run: "localhost.run",
      cloudflare_quick: "CF 临时隧道",
      cloudflare_auth: "CF 账号授权",
      frp_custom: "自定义 FRP",
    };
    return map[id] || id;
  }

  async connectAndVerifyTunnel(provider, gen, port, secret) {
    if (provider !== "auto") {
      this.activeProvider = provider;
      const origin = await this.spawnTunnelByProvider(provider, gen, port);
      if (this.generation !== gen) return "";
      this.publicOrigin = origin;
      this.phaseDetail = "正在验证公网端到端握手";
      this.emitState();
      await this.verifyPublicEndpoint(gen, `${origin}/mcp`, secret);
      return origin;
    }

    const candidates = this.getAutoProviderOrder();
    let lastError = "";
    for (let idx = 0; idx < candidates.length; idx += 1) {
      const candidate = candidates[idx];
      if (this.generation !== gen) return "";
      const label = this.getProviderLabel(candidate);
      this.phaseDetail = `智能路由 · 尝试 ${label} (${idx + 1}/${candidates.length})`;
      this.emitState();
      try {
        const origin = await this.spawnTunnelByProvider(candidate, gen, port);
        if (this.generation !== gen) return "";
        this.publicOrigin = origin;
        this.phaseDetail = `智能路由 · 验证 ${label}`;
        this.emitState();
        await this.verifyPublicEndpoint(gen, `${origin}/mcp`, secret);
        if (this.generation !== gen) return "";
        this.activeProvider = candidate;
        this.writeAppLog("info", `Smart route selected ${candidate} -> ${origin}`);
        return origin;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        this.writeAppLog("warn", `Smart route candidate ${candidate} failed: ${lastError}`);
        await this.killTunnelOnly();
      }
    }
    throw new Error(`智能路由全部通道不可用: ${lastError || "请检查网络"}`);
  }

  async spawnTunnelByProvider(provider, gen, port) {
    if (provider === "tunnl_gg") {
      return await this.spawnTunnlGgTunnel(gen, port);
    }
    if (provider === "cloudflare_auth") {
      return await this.spawnCloudflareAuthTunnel(gen, port);
    }
    if (provider === "frp_custom") {
      return await this.spawnFrpCustomTunnel(gen, port);
    }
    if (provider === "localhost_run") {
      return await this.spawnLocalhostRunTunnel(gen, port);
    }
    if (provider === "cloudflare" || provider === "cloudflare_quick") {
      return await this.spawnQuickTunnelAndWaitOrigin(gen, port);
    }
    throw new Error(`暂未启用隧道提供方: ${provider}`);
  }

  importLocalFrpcConfig() {
    return detectLocalFrpcDesktopConfig();
  }

  async spawnFrpCustomTunnel(gen, port) {
    const publicOrigin = normalizePublicOrigin(this.settings.frpPublicUrl);
    if (!publicOrigin) {
      throw new Error("请在系统设置中填写 FRP 对应的公网 HTTPS 地址");
    }

    const proxyName = `mcp-local-control-${crypto.randomBytes(2).toString("hex")}`;
    const toml = buildFrpcToml(this.settings, port, proxyName);

    const frpcBin = await ensureFrpcBinary({
      binDir: this.binDir,
      dataDir: this.dataDir,
      onProgress: (msg) => {
        if (this.generation !== gen) return;
        this.phaseDetail = msg;
        this.emitState();
      },
    });
    if (this.generation !== gen) return "";

    this.phaseDetail = "正在启动自定义 FRP 隧道";
    this.emitState();

    const cfgPath = path.join(this.artifactDir, "frpc-session.toml");
    fs.writeFileSync(cfgPath, toml, "utf8");

    return await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("自定义 FRP 隧道连接超时，请检查服务器地址、端口与 Token"));
        }
      }, 25000);

      const child = spawn(frpcBin, ["-c", cfgPath], {
        cwd: this.dataDir,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      this.tunnelChild = child;

      let lastErrLine = "";
      this.pipeChildLogs("tunnel", gen, child, this.tunnelLogPath, (line) => {
        if (/error|failed|doesn't match|already used|refused|timeout/i.test(line)) {
          lastErrLine = line.trim();
        }
        if (/start proxy success/i.test(line) && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(publicOrigin);
        }
      });

      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`启动 frpc 失败: ${err.message}`));
        }
      });

      child.once("exit", (code) => {
        if (this.generation !== gen) return;
        this.tunnelChild = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          let reason = `FRP 隧道退出 (code=${code ?? 1})`;
          if (/token.*doesn't match|authorization failed/i.test(lastErrLine)) {
            reason = "FRP Token 校验失败，请检查鉴权密钥";
          } else if (/already used/i.test(lastErrLine)) {
            reason = "FRP 远端端口或域名已被占用，请更换后重试";
          } else if (/login to server failed/i.test(lastErrLine)) {
            reason = "无法连接 FRP 服务端，请检查地址与端口";
          } else if (lastErrLine) {
            reason = `FRP 连接失败: ${lastErrLine.slice(0, 80)}`;
          }
          reject(new Error(reason));
        } else if (this.phase === "connected") {
          this.scheduleTunnelReconnect(gen, "frp_custom", "自定义 FRP 隧道已断开");
        }
      });
    });
  }

  scheduleTunnelReconnect(gen, provider, reason) {
    if (this.generation !== gen) return;
    const targetMode = this.settings.tunnelProvider === "auto" ? "auto" : provider;
    const delays = [3000, 6000, 12000, 20000, 30000];
    const attempt = (this.reconnectAttempt || 0) + 1;
    if (attempt > delays.length) {
      this.reconnectAttempt = 0;
      this.phase = "error";
      this.phaseDetail = "";
      this.errorMessage = `${reason}（自动重连失败）`;
      void this.cleanupChildrenOnly();
      this.emitState();
      return;
    }
    this.reconnectAttempt = attempt;
    const waitMs = delays[attempt - 1];
    this.phase = "connecting";
    this.phaseDetail = `通道断开，${Math.round(waitMs / 1000)}秒后自动重连 (${attempt}/${delays.length})`;
    this.emitState();

    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.generation !== gen || !this.sessionPort) return;
      try {
        const origin = await this.connectAndVerifyTunnel(targetMode, gen, this.sessionPort, this.sessionSecret);
        if (this.generation !== gen) return;
        this.reconnectAttempt = 0;
        this.publicOrigin = origin;
        this.phase = "connected";
        this.phaseDetail = "";
        this.errorMessage = "";
        this.writeAppLog("info", `Tunnel auto-reconnected on ${origin} (${this.activeProvider})`);
        this.emitState();
      } catch (err) {
        if (this.generation !== gen) return;
        this.scheduleTunnelReconnect(gen, targetMode, err.message || reason);
      }
    }, waitMs);
  }

  async spawnTunnlGgTunnel(gen, port) {
    const sshBin = this.resolveSshBinary();
    return await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("Tunnl.gg 隧道建立超时，请检查网络"));
        }
      }, 30000);

      const child = spawn(
        sshBin,
        [
          "-n",
          "-T",
          "-o",
          "BatchMode=yes",
          "-o",
          "StrictHostKeyChecking=no",
          "-o",
          process.platform === "win32" ? "UserKnownHostsFile=NUL" : "UserKnownHostsFile=/dev/null",
          "-o",
          "ServerAliveInterval=30",
          "-o",
          "ServerAliveCountMax=3",
          "-o",
          "ExitOnForwardFailure=yes",
          "-R",
          `80:127.0.0.1:${port}`,
          "proxy.tunnl.gg",
        ],
        {
          cwd: this.dataDir,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }
      );
      this.tunnelChild = child;

      this.pipeChildLogs("tunnel", gen, child, this.tunnelLogPath, (line) => {
        const match = line.match(/https:\/\/[a-zA-Z0-9.-]+\.tunnl\.gg\b/);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(match[0]);
        }
      });

      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`启动 ssh 失败: ${err.message}`));
        }
      });

      child.once("exit", (code) => {
        if (this.generation !== gen) return;
        this.tunnelChild = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Tunnl.gg 通道退出 (code=${code ?? 1})`));
        } else if (this.phase === "connected") {
          this.scheduleTunnelReconnect(gen, "tunnl_gg", "Tunnl.gg 通道已断开");
        }
      });
    });
  }

  async spawnCloudflareAuthTunnel(gen, port) {
    if (!this.hasCloudflareCert()) {
      this.phaseDetail = "请在浏览器中点击授权 (仅此一次)";
      this.emitState();
      await this.authorizeCloudflareLogin();
      if (this.generation !== gen) return "";
    }
    const hostname = String(this.settings.cfAuthHostname || "").trim();
    if (!hostname) {
      throw new Error("请在设置中填写一次绑定域名");
    }

    const cfBin = this.resolveCloudflaredBinary();
    const cfDir = path.join(os.homedir(), ".cloudflared");
    const isActiveTunnel = (t) => Boolean(t?.id) && (!t.deleted_at || String(t.deleted_at).startsWith("0001-01-01"));
    const hasLocalCred = (id) => Boolean(id) && fs.existsSync(path.join(cfDir, `${id}.json`));
    let tunnelName = String(this.settings.cfAuthTunnelName || "mcp-local-control").trim() || "mcp-local-control";

    this.phaseDetail = "正在准备 Cloudflare 命名隧道";
    this.emitState();

    let activeTunnels = [];
    try {
      const { stdout } = await execFileAsync(cfBin, ["tunnel", "list", "--output", "json"], {
        timeout: 12000,
        windowsHide: true,
      });
      const rawOut = String(stdout || "");
      const arrIdx = rawOut.indexOf("[");
      const parsed = arrIdx >= 0 ? JSON.parse(rawOut.slice(arrIdx)) : [];
      if (Array.isArray(parsed)) {
        activeTunnels = parsed.filter(isActiveTunnel);
      }
    } catch {}

    let tunnelId = "";
    const exactMatch = activeTunnels.find((t) => t.name === tunnelName && hasLocalCred(t.id));
    if (exactMatch) {
      tunnelId = exactMatch.id;
    } else {
      const hostSlug = String(os.hostname() || "")
        .toLowerCase()
        .replace(/\.local$/i, "")
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 20);
      const hostTunnelName = hostSlug ? `mcp-local-control-${hostSlug}` : "";
      const hostMatch = hostTunnelName
        ? activeTunnels.find((t) => t.name === hostTunnelName && hasLocalCred(t.id))
        : null;
      if (hostMatch) {
        tunnelName = hostTunnelName;
        tunnelId = hostMatch.id;
        this.saveSettings({ cfAuthTunnelName: tunnelName });
      }
    }

    if (!tunnelId) {
      const remoteNames = new Set(activeTunnels.map((t) => t.name));
      if (remoteNames.has(tunnelName)) {
        const hostSlug = String(os.hostname() || "host")
          .toLowerCase()
          .replace(/\.local$/i, "")
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 18) || "host";
        let candidate = `mcp-local-control-${hostSlug}`;
        if (remoteNames.has(candidate)) {
          candidate = `mcp-local-control-${hostSlug}-${crypto.randomBytes(2).toString("hex")}`;
        }
        tunnelName = candidate;
      }

      const { stdout, stderr } = await execFileAsync(cfBin, ["tunnel", "create", tunnelName], {
        timeout: 15000,
        windowsHide: true,
      });
      const m = `${stdout}\n${stderr}`.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
      if (!m) throw new Error("创建 Cloudflare 命名隧道失败");
      tunnelId = m[1];
      if (tunnelName !== this.settings.cfAuthTunnelName) {
        this.saveSettings({ cfAuthTunnelName: tunnelName });
      }
    }

    this.phaseDetail = "正在绑定 DNS 域名";
    this.emitState();

    try {
      await execFileAsync(cfBin, ["tunnel", "route", "dns", "--overwrite-dns", tunnelId, hostname], {
        timeout: 15000,
        windowsHide: true,
      });
    } catch {
      // Ignore if DNS record already points to this tunnel.
    }

    this.phaseDetail = "正在启动 Cloudflare 授权隧道";
    this.emitState();

    const credFile = path.join(cfDir, `${tunnelId}.json`);
    if (!fs.existsSync(credFile)) {
      throw new Error(`缺少隧道凭证文件: ${path.basename(credFile)}`);
    }
    const cfgPath = path.join(this.artifactDir, "cf-auth-session.yml");
    const yml = [
      `tunnel: ${tunnelId}`,
      `credentials-file: ${credFile.replace(/\\/g, "/")}`,
      "protocol: http2",
      "no-autoupdate: true",
      "ingress:",
      `  - hostname: ${hostname}`,
      `    service: http://127.0.0.1:${port}`,
      "  - service: http_status:404",
      "",
    ].join(os.EOL);
    fs.writeFileSync(cfgPath, yml, "utf8");

    return await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("Cloudflare 授权隧道注册超时"));
        }
      }, 25000);

      const child = spawn(cfBin, ["tunnel", "--config", cfgPath, "--protocol", "http2", "--no-autoupdate", "run"], {
        cwd: this.dataDir,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      this.tunnelChild = child;

      let lastErrLine = "";
      this.pipeChildLogs("tunnel", gen, child, this.tunnelLogPath, (line) => {
        if (/failed|error|ERR|FTL|unauthorized|invalid|timeout/i.test(line)) {
          lastErrLine = line.trim();
        }
        if (line.includes("Registered tunnel connection") && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(`https://${hostname}`);
        }
      });

      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`启动 cloudflared 失败: ${err.message}`));
        }
      });

      child.once("exit", (code) => {
        if (this.generation !== gen) return;
        this.tunnelChild = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          const detail = lastErrLine ? `: ${lastErrLine.slice(0, 90)}` : "";
          reject(new Error(`Cloudflare 授权隧道退出 (code=${code ?? 1})${detail}`));
        } else if (this.phase === "connected") {
          this.scheduleTunnelReconnect(gen, "cloudflare_auth", "Cloudflare 授权隧道已断开");
        }
      });
    });
  }

  async spawnLocalhostRunTunnel(gen, port) {
    const sshBin = this.resolveSshBinary();

    return await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("localhost.run 连接超时, 请检查 22 端口或网络"));
        }
      }, 25000);

      const child = spawn(
        sshBin,
        [
          "-o",
          "StrictHostKeyChecking=no",
          "-o",
          "UserKnownHostsFile=/dev/null",
          "-o",
          "ServerAliveInterval=30",
          "-o",
          "ExitOnForwardFailure=yes",
          "-T",
          "-R",
          `80:127.0.0.1:${port}`,
          "nokey@localhost.run",
        ],
        {
          cwd: this.dataDir,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }
      );
      this.tunnelChild = child;

      this.pipeChildLogs("tunnel", gen, child, this.tunnelLogPath, (line) => {
        const match = line.match(/https:\/\/[a-zA-Z0-9.-]+\.lhr\.life\b/);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(match[0]);
        }
      });

      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`启动 ssh 失败: ${err.message}`));
        }
      });

      child.once("exit", (code) => {
        if (this.generation !== gen) return;
        this.tunnelChild = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`localhost.run 通道退出 (code=${code ?? 1})`));
        } else if (this.phase === "connected") {
          this.scheduleTunnelReconnect(gen, "localhost_run", "localhost.run 临时隧道已断开");
        }
      });
    });
  }

  async spawnQuickTunnelAndWaitOrigin(gen, port) {
    const cfBin = this.resolveCloudflaredBinary();
    const localUrl = `http://127.0.0.1:${port}`;

    return await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("申请 Cloudflare 临时隧道超时, 请检查网络或 DNS"));
        }
      }, 35000);

      const child = spawn(cfBin, ["tunnel", "--url", localUrl, "--protocol", "http2", "--no-autoupdate"], {
        cwd: this.dataDir,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      this.tunnelChild = child;

      let lastErrLine = "";
      this.pipeChildLogs("tunnel", gen, child, this.tunnelLogPath, (line) => {
        if (/429|failed|error|ERR|FTL|no such host|timeout/i.test(line)) {
          lastErrLine = line.trim();
        }
        const match = line.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(match[0]);
        }
      });

      child.once("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`启动 cloudflared 失败: ${err.message}`));
        }
      });

      child.once("exit", (code) => {
        if (this.generation !== gen) return;
        this.tunnelChild = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          let reason = `cloudflared 提前退出 (code=${code ?? 1})`;
          if (/429/.test(lastErrLine)) {
            reason = "CF 临时隧道限流 (429), 请稍后重试或切换出口 IP";
          } else if (lastErrLine) {
            reason = lastErrLine.slice(0, 72);
          }
          reject(new Error(reason));
        } else if (this.phase === "connected") {
          this.scheduleTunnelReconnect(gen, "cloudflare_quick", "Cloudflare 临时隧道已断开");
        }
      });
    });
  }

  async verifyPublicEndpoint(gen, endpointUrl, secret) {
    const clientMod = await import(
      pathToFileURL(
        path.join(
          this.rootDir,
          "node_modules",
          "@modelcontextprotocol",
          "sdk",
          "dist",
          "esm",
          "client",
          "index.js"
        )
      ).href
    );
    const transportMod = await import(
      pathToFileURL(
        path.join(
          this.rootDir,
          "node_modules",
          "@modelcontextprotocol",
          "sdk",
          "dist",
          "esm",
          "client",
          "streamableHttp.js"
        )
      ).href
    );

    const deadline = Date.now() + 30000;
    let lastErr = null;
    while (Date.now() < deadline && this.generation === gen) {
      const client = new clientMod.Client({ name: "quick-mcp-verify", version: "1.0.0" });
      try {
        const urlObj = new URL(endpointUrl);
        urlObj.searchParams.set("secret-key", secret);
        const transport = new transportMod.StreamableHTTPClientTransport(urlObj, {
          requestInit: { headers: { "x-secret-key": secret } },
          fetch: (input, init) =>
            fetch(input, {
              ...init,
              signal: AbortSignal.any([
                ...(init?.signal ? [init.signal] : []),
                AbortSignal.timeout(5000),
              ]),
            }),
        });
        await client.connect(transport);
        const tools = await client.listTools();
        if (!tools.tools?.some((t) => t.name === "computer_status")) {
          throw new Error("未识别到 MCP 工具列表");
        }
        return true;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 1500));
      } finally {
        await client.close().catch(() => {});
      }
    }
    throw new Error(
      `隧道地址暂未就绪: ${lastErr instanceof Error ? lastErr.message : "DNS 传播等待超时"}`
    );
  }

  pipeChildLogs(source, gen, child, logFile, onLine = null) {
    const redact = (s) =>
      String(s || "")
        .replace(/(secret-key=|x-secret-key[=: ]+)[^\s&"']+/gi, "$1[REDACTED]")
        .replace(/(token\s*[=:]\s*["']?)[^\s"']+/gi, "$1[REDACTED]");

    const handleLine = (line) => {
      if (this.generation !== gen) return;
      const safeLine = redact(line);
      const stamped = `${new Date().toISOString()} ${safeLine}\n`;
      try {
        fs.appendFileSync(logFile, stamped, "utf8");
      } catch {}
      this.emit("log-line", { source, line: stamped.trimEnd() });
      if (onLine) onLine(line);
    };

    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      stream.on("error", () => {});
      const rl = readline.createInterface({ input: stream });
      rl.on("error", () => {});
      rl.on("line", handleLine);
    }
  }

  ensureBackendSse(port, secret) {
    this.stopBackendSse();
    if (!port || !secret) return;

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/__local_admin/events",
        method: "GET",
        headers: {
          "x-secret-key": secret,
          accept: "text/event-stream",
        },
      },
      (res) => {
        res.on("error", () => {
          if (this.sseRequest === req) this.stopBackendSse();
        });
        if (res.statusCode !== 200) {
          res.resume();
          if (this.sseRequest === req) this.stopBackendSse();
          return;
        }
        this.sseResponse = res;
        const rl = readline.createInterface({ input: res });
        this.sseReadline = rl;
        rl.on("error", () => {});
        rl.on("line", (line) => {
          if (!line.startsWith("data:")) return;
          const raw = line.slice(5).trim();
          if (!raw) return;
          try {
            const event = JSON.parse(raw);
            if (event.tool) {
              this.emit("audit-event", event);
            }
          } catch {}
        });
        res.on("close", () => {
          if (this.sseRequest === req) this.stopBackendSse();
        });
      }
    );

    this.sseRequest = req;
    req.on("error", () => {
      if (this.sseRequest === req) this.stopBackendSse();
    });
    req.end();
  }

  stopBackendSse() {
    const rl = this.sseReadline;
    const res = this.sseResponse;
    const req = this.sseRequest;
    this.sseReadline = null;
    this.sseResponse = null;
    this.sseRequest = null;
    try {
      rl?.close();
    } catch {}
    try {
      res?.destroy();
    } catch {}
    try {
      req?.destroy();
    } catch {}
  }

  async notifyActiveBackendReload() {
    if (this.phase !== "connected" || !this.sessionPort || !this.sessionSecret) {
      return false;
    }
    this.writeSessionEnvFile(this.sessionPort, this.sessionSecret);
    try {
      const res = await fetch(`http://127.0.0.1:${this.sessionPort}/__local_admin/reload`, {
        method: "POST",
        headers: { "x-secret-key": this.sessionSecret },
        signal: AbortSignal.timeout(2000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async updatePermission(key, enabled) {
    const nextPerms = { ...this.settings.permissions, [key]: Boolean(enabled) };
    this.saveSettings({ permissions: nextPerms });
    await this.notifyActiveBackendReload();
    this.emitState();
    return this.getSnapshot();
  }

  async updatePermissionsBatch(permissionsMap) {
    this.saveSettings({ permissions: permissionsMap });
    await this.notifyActiveBackendReload();
    this.emitState();
    return this.getSnapshot();
  }

  async updateAllowedRoots(roots) {
    this.saveSettings({ allowedRoots: roots });
    await this.notifyActiveBackendReload();
    this.emitState();
    return this.getSnapshot();
  }

  readGuideContent() {
    try {
      if (fs.existsSync(this.guidePath)) {
        return fs.readFileSync(this.guidePath, "utf8");
      }
    } catch {}
    return "";
  }

  saveGuideContent(content) {
    fs.writeFileSync(this.guidePath, String(content ?? ""), "utf8");
    return { ok: true };
  }

  discoverLocalTools() {
    const home = os.homedir();
    const candidates = [
      { id: "codex", label: "Codex", dirs: [path.join(home, ".codex", "skills")] },
      { id: "claude", label: "Claude Code", dirs: [path.join(home, ".claude", "skills")] },
      { id: "cursor", label: "Cursor", dirs: [path.join(home, ".cursor", "skills")] },
      {
        id: "gemini",
        label: "Gemini",
        dirs: [
          path.join(home, ".gemini", "config", "skills"),
          path.join(home, ".gemini", "antigravity", "skills"),
        ],
      },
      { id: "agents", label: "Agents", dirs: [path.join(home, ".agents", "skills")] },
      { id: "zcode", label: "ZCode", dirs: [path.join(home, ".zcode", "skills")] },
      { id: "workbuddy", label: "WorkBuddy", dirs: [path.join(home, ".workbuddy", "skills")] },
      { id: "dsh", label: "DSH", dirs: [path.join(home, ".dsh", "skills")] },
    ];

    const sources = [];
    for (const item of candidates) {
      for (const dir of item.dirs) {
        if (!fs.existsSync(dir)) continue;
        let skills = [];
        try {
          const entries = fs.readdirSync(dir, { withFileTypes: true });
          skills = entries
            .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith("."))
            .map((e) => e.name)
            .sort();
        } catch {}
        sources.push({
          id: item.id,
          label: item.label,
          path: dir,
          skillCount: skills.length,
          skills: skills.slice(0, 12),
        });
        break;
      }
    }
    return { sources };
  }

  readLogs(source = "audit", limit = 300) {
    const redact = (text) =>
      String(text || "").replace(/(secret-key=|x-secret-key[=: ]+)[^\s&"']+/gi, "$1[REDACTED]");

    if (source === "audit") {
      const file = path.join(this.auditDir, "events.jsonl");
      if (!fs.existsSync(file)) return [];
      const lines = fs
        .readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-limit);
      return lines.map((line, idx) => {
        try {
          const obj = JSON.parse(line);
          const parts = [];
          if (obj.path) parts.push(obj.path);
          if (Array.isArray(obj.command)) parts.push(obj.command.join(" "));
          if (obj.target) parts.push(obj.target);
          if (obj.x !== undefined && obj.y !== undefined) parts.push(`(${obj.x}, ${obj.y})`);
          if (Array.isArray(obj.keys)) parts.push(obj.keys.join("+"));
          return {
            id: `${obj.time || idx}-${idx}`,
            time: obj.time || "",
            level: obj.status === "error" || (obj.exitCode && obj.exitCode !== 0) ? "error" : "info",
            tool: obj.tool || "call",
            message: `[${obj.tool || "call"}] ${parts.join("  ")}`.trim(),
            raw: redact(line),
          };
        } catch {
          return { id: `raw-${idx}`, time: "", level: "info", tool: "call", message: redact(line), raw: redact(line) };
        }
      });
    }

    const file =
      source === "tunnel"
        ? this.tunnelLogPath
        : source === "backend"
        ? this.serverLogPath
        : this.mainLogPath;

    if (!fs.existsSync(file)) return [];
    const lines = fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-limit);

    return lines.map((rawLine, idx) => {
      const clean = redact(rawLine);
      let level = "info";
      if (/\b(ERR|ERROR|FTL|FATAL)\b/i.test(clean)) level = "error";
      else if (/\b(WARN|WARNING)\b/i.test(clean)) level = "warn";
      const timeMatch = clean.match(/^(\d{4}-\d{2}-\d{2}T[^\s]+)/);
      return {
        id: `${source}-${idx}`,
        time: timeMatch ? timeMatch[1] : "",
        level,
        message: clean,
        raw: clean,
      };
    });
  }

  async clearLog(source = "audit") {
    const file =
      source === "audit"
        ? path.join(this.auditDir, "events.jsonl")
        : source === "tunnel"
        ? this.tunnelLogPath
        : source === "backend"
        ? this.serverLogPath
        : this.mainLogPath;
    if (fs.existsSync(file)) {
      await fsp.writeFile(file, "", "utf8").catch(() => {});
    }
    return { ok: true };
  }

  async waitForHttpReady(url, timeoutMs, gen) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && this.generation === gen) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
        if (res.ok) return true;
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  }

  async killProcessTree(pid) {
    if (!pid || !Number.isFinite(Number(pid))) return;
    if (process.platform === "win32") {
      try {
        await execFileAsync("taskkill", ["/F", "/T", "/PID", String(pid)], {
          timeout: 5000,
          windowsHide: true,
        });
      } catch {}
      return;
    }
    try {
      process.kill(Number(pid), "SIGTERM");
      await new Promise((r) => setTimeout(r, 200));
      process.kill(Number(pid), "SIGKILL");
    } catch {}
  }

  async dispose() {
    this.disposed = true;
    this.generation += 1;
    await this.cleanupChildrenOnly();
  }
}

module.exports = {
  RuntimeManager,
};
