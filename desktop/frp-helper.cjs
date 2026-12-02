"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FRP_VERSION = "0.72.0";

function tomlQuote(value) {
  return JSON.stringify(String(value ?? ""));
}

function normalizePublicOrigin(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error("公网 HTTPS 地址格式无效，例如 https://mcp.example.com");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("公网访问地址必须使用 https:// 或 http://");
  }
  return parsed.origin;
}

function isFrpConfigReady(settings = {}) {
  const addr = String(settings.frpServerAddr || "").trim();
  const publicUrl = String(settings.frpPublicUrl || "").trim();
  const proxyType = String(settings.frpProxyType || "http").trim().toLowerCase();
  if (!addr || !publicUrl) return false;
  if (proxyType === "tcp") {
    const rp = Number(settings.frpRemotePort);
    return Number.isInteger(rp) && rp > 0 && rp <= 65535;
  }
  return Boolean(
    String(settings.frpCustomDomain || "").trim() ||
      String(settings.frpSubdomain || "").trim()
  );
}

function buildFrpcToml(settings, localPort, proxyName = "mcp-local-control") {
  const serverAddr = String(settings.frpServerAddr || "").trim();
  const serverPort = Number(settings.frpServerPort) || 7000;
  const authToken = String(settings.frpAuthToken || "").trim();
  const user = String(settings.frpUser || "").trim();
  const protocol = ["tcp", "kcp", "quic", "websocket"].includes(String(settings.frpProtocol || "").toLowerCase())
    ? String(settings.frpProtocol).toLowerCase()
    : "tcp";
  const tlsEnable = Boolean(settings.frpTlsEnable);
  const proxyType = ["http", "https", "tcp"].includes(String(settings.frpProxyType || "").toLowerCase())
    ? String(settings.frpProxyType).toLowerCase()
    : "http";
  const remotePort = Number(settings.frpRemotePort) || 0;
  const customDomain = String(settings.frpCustomDomain || "").trim();
  const subdomain = String(settings.frpSubdomain || "").trim();

  if (!serverAddr) {
    throw new Error("请在系统设置中填写 FRP 服务器地址");
  }
  if (!Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65535) {
    throw new Error("FRP 服务器端口必须是 1-65535 之间的整数");
  }
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
    throw new Error("无效的本地监听端口");
  }
  if (proxyType === "tcp" && (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535)) {
    throw new Error("TCP 模式必须填写有效的远端端口 (1-65535)");
  }
  if ((proxyType === "http" || proxyType === "https") && !customDomain && !subdomain) {
    throw new Error("HTTP 模式请填写自定义域名或子域名");
  }

  const lines = [
    `serverAddr = ${tomlQuote(serverAddr)}`,
    `serverPort = ${serverPort}`,
    "loginFailExit = true",
  ];
  if (user) {
    lines.push(`user = ${tomlQuote(user)}`);
  }

  if (authToken) {
    lines.push("", "[auth]", 'method = "token"', `token = ${tomlQuote(authToken)}`);
  }

  lines.push(
    "",
    "[log]",
    'level = "info"',
    "disablePrintColor = true",
    "",
    "[transport]",
    `protocol = ${tomlQuote(protocol)}`,
    "heartbeatInterval = 30",
    "heartbeatTimeout = 90"
  );
  if (tlsEnable) {
    lines.push("", "[transport.tls]", "enable = true");
  }

  lines.push(
    "",
    "[[proxies]]",
    `name = ${tomlQuote(proxyName)}`,
    `type = ${tomlQuote(proxyType)}`,
    'localIP = "127.0.0.1"',
    `localPort = ${localPort}`
  );
  if (proxyType === "tcp") {
    lines.push(`remotePort = ${remotePort}`);
  } else {
    if (customDomain) {
      const domains = customDomain
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (domains.length === 1 && !domains[0].includes(".") && !subdomain) {
        lines.push(`subdomain = ${tomlQuote(domains[0])}`);
      } else {
        lines.push(`customDomains = [${domains.map(tomlQuote).join(", ")}]`);
      }
    }
    if (subdomain) {
      lines.push(`subdomain = ${tomlQuote(subdomain)}`);
    }
  }
  lines.push("");
  return lines.join(os.EOL);
}

function parseSimpleFrpToml(content) {
  const out = {
    serverAddr: "",
    serverPort: 7000,
    authToken: "",
    user: "",
    protocol: "tcp",
    tlsEnable: false,
  };
  let section = "";
  const lines = String(content || "").split(/\r?\n/);
  const unquote = (raw) => {
    const s = String(raw || "").trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      return s.slice(1, -1);
    }
    return s;
  };
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[[")) {
      section = line.slice(2, -2).trim();
      continue;
    }
    if (line.startsWith("[")) {
      section = line.slice(1, -1).trim();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const val = unquote(line.slice(eq + 1).trim());
    if (!section) {
      if (key === "serverAddr") out.serverAddr = val;
      else if (key === "serverPort") out.serverPort = Number(val) || 7000;
      else if (key === "user") out.user = val;
    } else if (section === "auth" && key === "token") {
      out.authToken = val;
    } else if (section === "transport" && key === "protocol") {
      out.protocol = val || "tcp";
    } else if (section === "transport.tls" && key === "enable") {
      out.tlsEnable = val === "true";
    }
  }
  return out;
}

function getFrpcDesktopDataDirs() {
  const home = os.homedir();
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    return [path.join(appData, "Frpc-Desktop")];
  }
  if (process.platform === "darwin") {
    return [path.join(home, "Library", "Application Support", "Frpc-Desktop")];
  }
  return [path.join(home, ".config", "Frpc-Desktop")];
}

function detectLocalFrpcDesktopConfig() {
  for (const base of getFrpcDesktopDataDirs()) {
    const cfgDir = path.join(base, "config");
    if (!fs.existsSync(cfgDir)) continue;
    let files = [];
    try {
      files = fs
        .readdirSync(cfgDir)
        .filter((name) => name.endsWith(".toml"))
        .map((name) => {
          const full = path.join(cfgDir, name);
          return { full, name, mtimeMs: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
    } catch {
      continue;
    }
    for (const item of files) {
      try {
        const parsed = parseSimpleFrpToml(fs.readFileSync(item.full, "utf8"));
        if (parsed.serverAddr) {
          return { found: true, ...parsed, sourceName: item.name };
        }
      } catch {
        continue;
      }
    }
  }
  return { found: false };
}

function extractFrpcFromArchive(archivePath, destBinPath) {
  const tempExtract = path.join(path.dirname(destBinPath), `_frp_extract_${Date.now()}`);
  fs.mkdirSync(tempExtract, { recursive: true });
  try {
    const tarCmd = process.platform === "win32" ? "tar.exe" : "tar";
    execFileSync(tarCmd, ["-xf", archivePath, "-C", tempExtract], {
      timeout: 30000,
      windowsHide: true,
    });
    const wanted = process.platform === "win32" ? "frpc.exe" : "frpc";
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const hit = walk(full);
          if (hit) return hit;
        } else if (entry.name.toLowerCase() === wanted) {
          return full;
        }
      }
      return "";
    };
    const found = walk(tempExtract);
    if (!found) return "";
    fs.mkdirSync(path.dirname(destBinPath), { recursive: true });
    fs.copyFileSync(found, destBinPath);
    if (process.platform !== "win32") {
      fs.chmodSync(destBinPath, 0o755);
    }
    return destBinPath;
  } catch {
    return "";
  } finally {
    fs.rmSync(tempExtract, { recursive: true, force: true });
  }
}

function resolveFrpcBinary({ binDir = "", dataDir = "" } = {}) {
  const exe = process.platform === "win32" ? "frpc.exe" : "frpc";
  const managedPath = dataDir ? path.join(dataDir, ".mcp-artifacts", "bin", exe) : "";
  const candidates = [
    binDir ? path.join(binDir, exe) : "",
    managedPath,
    process.platform === "darwin" ? "/opt/homebrew/bin/frpc" : "",
    process.platform === "darwin" ? "/usr/local/bin/frpc" : "",
    process.platform === "linux" ? "/usr/local/bin/frpc" : "",
    process.platform === "linux" ? "/usr/bin/frpc" : "",
  ];
  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) return cand;
  }

  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir.trim(), exe);
    if (fs.existsSync(full)) return full;
  }

  if (managedPath) {
    for (const base of getFrpcDesktopDataDirs()) {
      const dlDir = path.join(base, "download");
      if (!fs.existsSync(dlDir)) continue;
      try {
        const archives = fs
          .readdirSync(dlDir)
          .filter((name) => /^frp_.*\.(zip|tar\.gz)$/i.test(name))
          .map((name) => {
            const full = path.join(dlDir, name);
            return { full, mtimeMs: fs.statSync(full).mtimeMs };
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const arc of archives) {
          const extracted = extractFrpcFromArchive(arc.full, managedPath);
          if (extracted) return extracted;
        }
      } catch {
        continue;
      }
    }
  }
  return "";
}

function getFrpReleaseAssetInfo() {
  const platform = process.platform;
  const arch = process.arch;
  if (platform === "win32") {
    const a = arch === "arm64" ? "arm64" : "amd64";
    return {
      filename: `frp_${FRP_VERSION}_windows_${a}.zip`,
      url: `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}/frp_${FRP_VERSION}_windows_${a}.zip`,
    };
  }
  if (platform === "darwin") {
    const a = arch === "arm64" ? "arm64" : "amd64";
    return {
      filename: `frp_${FRP_VERSION}_darwin_${a}.tar.gz`,
      url: `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}/frp_${FRP_VERSION}_darwin_${a}.tar.gz`,
    };
  }
  const a = arch === "arm64" ? "arm64" : "amd64";
  return {
    filename: `frp_${FRP_VERSION}_linux_${a}.tar.gz`,
    url: `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}/frp_${FRP_VERSION}_linux_${a}.tar.gz`,
  };
}

async function ensureFrpcBinary({ binDir = "", dataDir = "", onProgress } = {}) {
  const existing = resolveFrpcBinary({ binDir, dataDir });
  if (existing) return existing;
  if (!dataDir) {
    throw new Error("未找到 frpc 可执行文件，请先安装 frpc 或配置 PATH");
  }

  const asset = getFrpReleaseAssetInfo();
  const exe = process.platform === "win32" ? "frpc.exe" : "frpc";
  const destBinPath = path.join(dataDir, ".mcp-artifacts", "bin", exe);
  const archivePath = path.join(dataDir, ".mcp-artifacts", "bin", asset.filename);
  fs.mkdirSync(path.dirname(destBinPath), { recursive: true });

  if (onProgress) onProgress(`正在下载 frpc v${FRP_VERSION}`);
  const resp = await fetch(asset.url, {
    redirect: "follow",
    signal: AbortSignal.timeout(45000),
  });
  if (!resp.ok) {
    throw new Error(`自动下载 frpc 失败 (HTTP ${resp.status})，可手动安装 frpc 到 PATH`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  fs.writeFileSync(archivePath, buf);
  try {
    const extracted = extractFrpcFromArchive(archivePath, destBinPath);
    if (!extracted) {
      throw new Error("解压 frpc 压缩包失败");
    }
    return extracted;
  } finally {
    fs.rmSync(archivePath, { force: true });
  }
}

module.exports = {
  FRP_VERSION,
  buildFrpcToml,
  detectLocalFrpcDesktopConfig,
  ensureFrpcBinary,
  isFrpConfigReady,
  normalizePublicOrigin,
  parseSimpleFrpToml,
  resolveFrpcBinary,
};
