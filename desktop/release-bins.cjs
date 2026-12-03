"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { FRP_VERSION, resolveFrpcBinary } = require("./frp-helper.cjs");

const CLOUDFLARED_VERSION = process.env.CLOUDFLARED_VERSION || "2026.11.2";
const MIN_BINARY_BYTES = 1024 * 1024;

function isValidBinary(filePath) {
  try {
    return Boolean(filePath && fs.existsSync(filePath) && fs.statSync(filePath).size >= MIN_BINARY_BYTES);
  } catch {
    return false;
  }
}

async function downloadWithRetry(url, destPath, { attempts = 3, timeoutMs = 90000 } = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tempPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  let lastErr = null;

  for (let i = 1; i <= attempts; i += 1) {
    try {
      const resp = await fetch(url, {
        redirect: "follow",
        headers: {
          "User-Agent": "chatgpt-local-control-mcp-release-builder",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} for ${url}`);
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length < 16384) {
        throw new Error(`Downloaded payload unexpectedly small (${buf.length} bytes) for ${url}`);
      }
      fs.writeFileSync(tempPath, buf);
      fs.renameSync(tempPath, destPath);
      return destPath;
    } catch (err) {
      lastErr = err;
      fs.rmSync(tempPath, { force: true });
      if (i < attempts) {
        const delayMs = i * 2500;
        console.warn(`[release-bins] Download attempt ${i}/${attempts} failed (${err.message}); retrying in ${delayMs}ms...`);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw new Error(`Failed to download ${url} after ${attempts} attempts: ${lastErr?.message || lastErr}`);
}

function extractBinaryFromArchive(archivePath, destBinPath, wantedName) {
  const tempExtract = path.join(path.dirname(destBinPath), `_extract_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`);
  fs.mkdirSync(tempExtract, { recursive: true });
  try {
    const tarCmd = process.platform === "win32" ? "tar.exe" : "tar";
    execFileSync(tarCmd, ["-xf", archivePath, "-C", tempExtract], {
      timeout: 60000,
      windowsHide: true,
    });
    const wantedLower = wantedName.toLowerCase();
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const hit = walk(full);
          if (hit) return hit;
        } else if (entry.name.toLowerCase() === wantedLower) {
          return full;
        }
      }
      return "";
    };
    const found = walk(tempExtract);
    if (!found) {
      throw new Error(`Archive ${path.basename(archivePath)} did not contain ${wantedName}`);
    }
    fs.mkdirSync(path.dirname(destBinPath), { recursive: true });
    fs.copyFileSync(found, destBinPath);
    if (process.platform !== "win32") {
      fs.chmodSync(destBinPath, 0o755);
    }
    return destBinPath;
  } finally {
    fs.rmSync(tempExtract, { recursive: true, force: true });
  }
}

function getCloudflaredAssetInfo(platform = process.platform, arch = process.arch) {
  const ver = CLOUDFLARED_VERSION;
  if (platform === "win32") {
    return {
      filename: "cloudflared-windows-amd64.exe",
      archive: false,
      wantedName: "cloudflared.exe",
      url: `https://github.com/cloudflare/cloudflared/releases/download/${ver}/cloudflared-windows-amd64.exe`,
    };
  }
  if (platform === "darwin") {
    const a = arch === "arm64" ? "arm64" : "amd64";
    return {
      filename: `cloudflared-darwin-${a}.tgz`,
      archive: true,
      wantedName: "cloudflared",
      url: `https://github.com/cloudflare/cloudflared/releases/download/${ver}/cloudflared-darwin-${a}.tgz`,
    };
  }
  const a = arch === "arm64" ? "arm64" : "amd64";
  return {
    filename: `cloudflared-linux-${a}`,
    archive: false,
    wantedName: "cloudflared",
    url: `https://github.com/cloudflare/cloudflared/releases/download/${ver}/cloudflared-linux-${a}`,
  };
}

function getFrpAssetInfo(platform = process.platform, arch = process.arch) {
  const ver = FRP_VERSION;
  if (platform === "win32") {
    const a = arch === "arm64" ? "arm64" : "amd64";
    return {
      filename: `frp_${ver}_windows_${a}.zip`,
      wantedName: "frpc.exe",
      url: `https://github.com/fatedier/frp/releases/download/v${ver}/frp_${ver}_windows_${a}.zip`,
    };
  }
  if (platform === "darwin") {
    const a = arch === "arm64" ? "arm64" : "amd64";
    return {
      filename: `frp_${ver}_darwin_${a}.tar.gz`,
      wantedName: "frpc",
      url: `https://github.com/fatedier/frp/releases/download/v${ver}/frp_${ver}_darwin_${a}.tar.gz`,
    };
  }
  const a = arch === "arm64" ? "arm64" : "amd64";
  return {
    filename: `frp_${ver}_linux_${a}.tar.gz`,
    wantedName: "frpc",
    url: `https://github.com/fatedier/frp/releases/download/v${ver}/frp_${ver}_linux_${a}.tar.gz`,
  };
}

async function ensureCloudflaredBinary({
  rootDir,
  platform = process.platform,
  arch = process.arch,
  forcePinned = Boolean(process.env.CI) || process.env.RELEASE_FORCE_PINNED_BINS === "1",
} = {}) {
  const ext = platform === "win32" ? ".exe" : "";
  if (process.env.CLOUDFLARED_BIN && isValidBinary(process.env.CLOUDFLARED_BIN)) {
    return process.env.CLOUDFLARED_BIN;
  }

  const cacheDir = path.join(rootDir, ".mcp-artifacts", "release-bin");
  const cachedPath = path.join(cacheDir, `cloudflared-${CLOUDFLARED_VERSION}-${platform}-${arch}${ext}`);
  if (isValidBinary(cachedPath)) {
    return cachedPath;
  }

  if (!forcePinned) {
    const localCandidates = [
      path.join(rootDir, "node_modules", "cloudflared", "bin", `cloudflared${ext}`),
      path.join(rootDir, ".bin", `cloudflared${ext}`),
      platform === "darwin" ? "/opt/homebrew/bin/cloudflared" : "",
      platform === "darwin" ? "/usr/local/bin/cloudflared" : "",
    ];
    const hit = localCandidates.find((p) => isValidBinary(p));
    if (hit) return hit;
  }

  const asset = getCloudflaredAssetInfo(platform, arch);
  console.log(`[release-bins] Downloading pinned cloudflared ${CLOUDFLARED_VERSION} (${platform}/${arch})...`);
  if (!asset.archive) {
    await downloadWithRetry(asset.url, cachedPath);
    if (platform !== "win32") {
      fs.chmodSync(cachedPath, 0o755);
    }
  } else {
    const archivePath = path.join(cacheDir, asset.filename);
    await downloadWithRetry(asset.url, archivePath);
    try {
      extractBinaryFromArchive(archivePath, cachedPath, asset.wantedName);
    } finally {
      fs.rmSync(archivePath, { force: true });
    }
  }

  if (!isValidBinary(cachedPath)) {
    throw new Error(`Invalid cloudflared binary at ${cachedPath}`);
  }
  return cachedPath;
}

async function ensureReleaseFrpcBinary({
  rootDir,
  platform = process.platform,
  arch = process.arch,
  forcePinned = Boolean(process.env.CI) || process.env.RELEASE_FORCE_PINNED_BINS === "1",
} = {}) {
  const ext = platform === "win32" ? ".exe" : "";
  if (process.env.FRPC_BIN && isValidBinary(process.env.FRPC_BIN)) {
    return process.env.FRPC_BIN;
  }

  const cacheDir = path.join(rootDir, ".mcp-artifacts", "release-bin");
  const cachedPath = path.join(cacheDir, `frpc-${FRP_VERSION}-${platform}-${arch}${ext}`);
  if (isValidBinary(cachedPath)) {
    return cachedPath;
  }

  if (!forcePinned) {
    const localHit = resolveFrpcBinary({ dataDir: rootDir });
    if (isValidBinary(localHit)) {
      return localHit;
    }
  }

  const asset = getFrpAssetInfo(platform, arch);
  const archivePath = path.join(cacheDir, asset.filename);
  console.log(`[release-bins] Downloading pinned frpc v${FRP_VERSION} (${platform}/${arch})...`);
  await downloadWithRetry(asset.url, archivePath);
  try {
    extractBinaryFromArchive(archivePath, cachedPath, asset.wantedName);
  } finally {
    fs.rmSync(archivePath, { force: true });
  }

  if (!isValidBinary(cachedPath)) {
    throw new Error(`Invalid frpc binary at ${cachedPath}`);
  }
  return cachedPath;
}

function resolveWindowsOpenSsh() {
  if (process.platform !== "win32") return null;
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const candidates = [
    path.join(sysRoot, "System32", "OpenSSH", "ssh.exe"),
    path.join(sysRoot, "Sysnative", "OpenSSH", "ssh.exe"),
  ];
  for (const sshPath of candidates) {
    if (fs.existsSync(sshPath)) {
      return { sshPath, sshDir: path.dirname(sshPath) };
    }
  }
  return null;
}

module.exports = {
  CLOUDFLARED_VERSION,
  FRP_VERSION,
  ensureCloudflaredBinary,
  ensureReleaseFrpcBinary,
  getCloudflaredAssetInfo,
  getFrpAssetInfo,
  resolveWindowsOpenSsh,
};
