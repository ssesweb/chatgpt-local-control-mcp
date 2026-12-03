"use strict";

const { execFileSync, execSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { ensureCloudflaredBinary, ensureReleaseFrpcBinary } = require("./release-bins.cjs");

const ROOT_DIR = path.resolve(__dirname, "..");
const RELEASE_DIR = path.join(ROOT_DIR, "dist-release");
const APP_NAME = "MCP本地控制";
const ASCII_NAME = "MCP-Local-Control";
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version || "0.2.0";

function copyFileChecked(src, dest) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required file: ${src}`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

async function main() {
  if (process.platform !== "darwin") {
    throw new Error("macOS release build must run on macOS.");
  }

  console.log("[mac-release] Building renderer UI...");
  execSync("npm run desktop:ui", { cwd: ROOT_DIR, stdio: "inherit" });

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const stageDir = path.join(RELEASE_DIR, "_mac-stage");
  const binDir = path.join(RELEASE_DIR, "_mac-extra-bin");
  const iconPng = path.join(RELEASE_DIR, "_mac-icon-512.png");
  const ebConfigPath = path.join(RELEASE_DIR, "_eb-mac.json");

  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.rmSync(binDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(stageDir, "desktop"), { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  try {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
    const prodPkg = {
      name: "mcp-local-control",
      productName: APP_NAME,
      version: PKG_VERSION,
      type: "module",
      main: "desktop/main.cjs",
      dependencies: { ...rootPkg.dependencies },
    };
    delete prodPkg.dependencies.cloudflared;
    fs.writeFileSync(path.join(stageDir, "package.json"), JSON.stringify(prodPkg, null, 2), "utf8");

    for (const rel of [
      "desktop/main.cjs",
      "desktop/preload.cjs",
      "desktop/runtime-manager.cjs",
      "desktop/frp-helper.cjs",
      "desktop/icon-gen.cjs",
    ]) {
      copyFileChecked(path.join(ROOT_DIR, rel), path.join(stageDir, rel));
    }

    fs.cpSync(path.join(ROOT_DIR, "desktop", "renderer-dist"), path.join(stageDir, "desktop", "renderer-dist"), {
      recursive: true,
    });
    fs.cpSync(path.join(ROOT_DIR, "src"), path.join(stageDir, "src"), { recursive: true });

    for (const forbidden of ["GUIDE.md", ".env"]) {
      if (fs.existsSync(path.join(stageDir, forbidden))) {
        throw new Error(`Refusing to package local private file: ${forbidden}`);
      }
    }

    console.log("[mac-release] Installing minimal production dependencies...");
    execSync("npm install --omit=dev --ignore-scripts --no-audit --no-fund", {
      cwd: stageDir,
      stdio: "inherit",
    });

    const cfSrc = await ensureCloudflaredBinary({ rootDir: ROOT_DIR, platform: "darwin", arch: "arm64" });
    copyFileChecked(cfSrc, path.join(binDir, "cloudflared"));
    fs.chmodSync(path.join(binDir, "cloudflared"), 0o755);

    const frpcSrc = await ensureReleaseFrpcBinary({ rootDir: ROOT_DIR, platform: "darwin", arch: "arm64" });
    copyFileChecked(frpcSrc, path.join(binDir, "frpc"));
    fs.chmodSync(path.join(binDir, "frpc"), 0o755);

    const { createAppIconPng } = require("./icon-gen.cjs");
    fs.writeFileSync(iconPng, createAppIconPng(512, null));

    const ebConfig = {
      appId: "vip.quietphoenix.mcp.control",
      productName: APP_NAME,
      asar: false,
      directories: {
        app: stageDir,
        output: RELEASE_DIR,
      },
      extraResources: [{ from: binDir, to: "bin", filter: ["cloudflared", "frpc"] }],
      mac: {
        category: "public.app-category.developer-tools",
        icon: iconPng,
        identity: null,
        target: [{ target: "dmg", arch: ["arm64"] }],
        artifactName: `${ASCII_NAME}-${PKG_VERSION}-mac-\${arch}.\${ext}`,
      },
    };
    fs.writeFileSync(ebConfigPath, JSON.stringify(ebConfig, null, 2), "utf8");

    console.log("[mac-release] Packaging arm64 DMG via electron-builder...");
    const ebBin = path.join(ROOT_DIR, "node_modules", ".bin", "electron-builder");
    execFileSync(ebBin, ["--mac", "--arm64", "--config", ebConfigPath], {
      cwd: ROOT_DIR,
      stdio: "inherit",
      env: {
        ...process.env,
        CSC_IDENTITY_AUTO_DISCOVERY: "false",
      },
    });
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
    fs.rmSync(ebConfigPath, { force: true });
    fs.rmSync(iconPng, { force: true });
  }
  console.log("[mac-release] Done! Output directory:", RELEASE_DIR);
}

main().catch((err) => {
  console.error("[mac-release] Failed:", err);
  process.exit(1);
});
