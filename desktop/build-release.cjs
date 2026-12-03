"use strict";

const { execFileSync, execSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const rceditMod = require("rcedit");
const {
  ensureCloudflaredBinary,
  ensureReleaseFrpcBinary,
  resolveWindowsOpenSsh,
} = require("./release-bins.cjs");

const rcedit = typeof rceditMod === "function" ? rceditMod : rceditMod.rcedit;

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

async function buildBaseUnpacked(targetDir, { portable }) {
  const electronDist = path.join(ROOT_DIR, "node_modules", "electron", "dist");
  const icoPath = path.join(ROOT_DIR, "app", "windows", "mcp-desktop.ico");
  const exePath = path.join(targetDir, `${APP_NAME}.exe`);

  const electronExeSrc = path.join(electronDist, "electron.exe");
  const electronInstallScript = path.join(ROOT_DIR, "node_modules", "electron", "install.js");
  if (!fs.existsSync(electronExeSrc) && fs.existsSync(electronInstallScript)) {
    console.log("[release] Electron runtime binary missing; running node_modules/electron/install.js...");
    execFileSync(process.execPath, [electronInstallScript], {
      cwd: ROOT_DIR,
      stdio: "inherit",
      env: process.env,
    });
  }
  if (!fs.existsSync(electronExeSrc)) {
    throw new Error("Missing electron.exe in node_modules/electron/dist.");
  }

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.cpSync(electronDist, targetDir, { recursive: true });
  const rawElectronExe = path.join(targetDir, "electron.exe");

  await rcedit(rawElectronExe, {
    icon: icoPath,
    "file-version": `${PKG_VERSION}.0`,
    "product-version": `${PKG_VERSION}.0`,
    "version-string": {
      CompanyName: "QuietPhoenix",
      FileDescription: "MCP 本地控制",
      ProductName: "MCP 本地控制",
      InternalName: "MCPControl",
      OriginalFilename: `${APP_NAME}.exe`,
    },
  });
  fs.renameSync(rawElectronExe, exePath);

  const defaultAsar = path.join(targetDir, "resources", "default_app.asar");
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar, { force: true });
  }

  const appResDir = path.join(targetDir, "resources", "app");
  fs.mkdirSync(path.join(appResDir, "desktop"), { recursive: true });

  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
  const prodPkg = {
    name: "mcp-local-control",
    productName: "MCP 本地控制",
    version: PKG_VERSION,
    type: "module",
    main: "desktop/main.cjs",
    dependencies: { ...rootPkg.dependencies },
  };
  delete prodPkg.dependencies.cloudflared;
  fs.writeFileSync(path.join(appResDir, "package.json"), JSON.stringify(prodPkg, null, 2), "utf8");

  for (const rel of [
    "desktop/main.cjs",
    "desktop/preload.cjs",
    "desktop/runtime-manager.cjs",
    "desktop/frp-helper.cjs",
    "desktop/icon-gen.cjs",
  ]) {
    copyFileChecked(path.join(ROOT_DIR, rel), path.join(appResDir, rel));
  }

  fs.cpSync(path.join(ROOT_DIR, "desktop", "renderer-dist"), path.join(appResDir, "desktop", "renderer-dist"), {
    recursive: true,
  });
  fs.cpSync(path.join(ROOT_DIR, "src"), path.join(appResDir, "src"), { recursive: true });

  console.log(`[release] Installing minimal production dependencies into ${appResDir}...`);
  execSync("npm install --omit=dev --ignore-scripts --no-audit --no-fund", {
    cwd: appResDir,
    stdio: "inherit",
  });

  const binDir = path.join(targetDir, "resources", "bin");
  fs.mkdirSync(binDir, { recursive: true });

  const cfSrc = await ensureCloudflaredBinary({ rootDir: ROOT_DIR, platform: "win32", arch: "x64" });
  copyFileChecked(cfSrc, path.join(binDir, "cloudflared.exe"));

  const sshInfo = resolveWindowsOpenSsh();
  if (sshInfo) {
    copyFileChecked(sshInfo.sshPath, path.join(binDir, "ssh.exe"));
    for (const meta of ["LICENSE.txt", "NOTICE.txt"]) {
      const mSrc = path.join(sshInfo.sshDir, meta);
      if (fs.existsSync(mSrc)) {
        fs.copyFileSync(mSrc, path.join(binDir, `openssh-${meta}`));
      }
    }
  } else {
    console.warn("[release] Warning: Windows System32 OpenSSH ssh.exe not found; runtime will fall back to PATH.");
  }

  const frpcSrc = await ensureReleaseFrpcBinary({ rootDir: ROOT_DIR, platform: "win32", arch: "x64" });
  copyFileChecked(frpcSrc, path.join(binDir, "frpc.exe"));

  for (const forbidden of ["GUIDE.md", ".env"]) {
    if (fs.existsSync(path.join(appResDir, forbidden))) {
      throw new Error(`Refusing to package local private file: ${forbidden}`);
    }
  }

  if (portable) {
    fs.writeFileSync(path.join(targetDir, "portable.flag"), "portable=1\n", "utf8");
    fs.mkdirSync(path.join(targetDir, "data"), { recursive: true });
  }
}

async function main() {
  if (process.platform !== "win32") {
    throw new Error("Windows release build must run on Windows.");
  }

  const skipMsi = process.argv.includes("--portable-only");

  console.log("[release] Building renderer UI and Windows icon...");
  execSync("npm run desktop:ui", { cwd: ROOT_DIR, stdio: "inherit" });
  require("./build-ico.cjs");

  fs.mkdirSync(RELEASE_DIR, { recursive: true });

  const portableDir = path.join(RELEASE_DIR, `${ASCII_NAME}-${PKG_VERSION}-win-x64-portable`);
  const portableZip = path.join(RELEASE_DIR, `${ASCII_NAME}-${PKG_VERSION}-win-x64-portable.zip`);
  await buildBaseUnpacked(portableDir, { portable: true });

  if (fs.existsSync(portableZip)) {
    fs.rmSync(portableZip, { force: true });
  }
  console.log(`[release] Creating UTF-8 portable zip: ${portableZip}`);
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:ZIP_SRC, $env:ZIP_DEST, [System.IO.Compression.CompressionLevel]::Optimal, $true, [System.Text.Encoding]::UTF8)",
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        ZIP_SRC: portableDir,
        ZIP_DEST: portableZip,
      },
    }
  );

  if (!skipMsi) {
    const msiExeBase = "MCP-Local-Control";
    const msiStageDir = path.join(RELEASE_DIR, "_msi-unpacked");
    fs.rmSync(msiStageDir, { recursive: true, force: true });
    fs.cpSync(portableDir, msiStageDir, { recursive: true });
    fs.rmSync(path.join(msiStageDir, "portable.flag"), { force: true });
    fs.rmSync(path.join(msiStageDir, "data"), { recursive: true, force: true });
    fs.renameSync(
      path.join(msiStageDir, `${APP_NAME}.exe`),
      path.join(msiStageDir, `${msiExeBase}.exe`)
    );

    const asciiMsiName = `${msiExeBase}-${PKG_VERSION}-win-x64.msi`;
    const finalMsiPath = path.join(RELEASE_DIR, asciiMsiName);
    const ebConfigPath = path.join(RELEASE_DIR, "_eb-msi.json");
    const ebConfig = {
      appId: "vip.quietphoenix.mcp.control",
      productName: "MCP Local Control",
      copyright: "Copyright (c) 2026 QuietPhoenix",
      directories: {
        output: RELEASE_DIR,
      },
      win: {
        target: [{ target: "msi", arch: ["x64"] }],
        icon: path.join(ROOT_DIR, "app", "windows", "mcp-desktop.ico"),
        executableName: msiExeBase,
      },
      msi: {
        oneClick: false,
        perMachine: false,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: "MCP Local Control",
        artifactName: asciiMsiName,
      },
    };
    fs.writeFileSync(ebConfigPath, JSON.stringify(ebConfig, null, 2), "utf8");

    console.log("[release] Building Windows MSI installer via electron-builder...");
    const ebBin = path.join(ROOT_DIR, "node_modules", ".bin", "electron-builder.cmd");
    execSync(`"${ebBin}" --win msi --x64 --prepackaged "${msiStageDir}" --config "${ebConfigPath}"`, {
      cwd: ROOT_DIR,
      stdio: "inherit",
    });

    const generatedMsi = path.join(RELEASE_DIR, asciiMsiName);
    if (generatedMsi !== finalMsiPath && fs.existsSync(generatedMsi)) {
      if (fs.existsSync(finalMsiPath)) fs.rmSync(finalMsiPath, { force: true });
      fs.renameSync(generatedMsi, finalMsiPath);
    }

    fs.rmSync(msiStageDir, { recursive: true, force: true });
    fs.rmSync(ebConfigPath, { force: true });
  }

  console.log("[release] Done! Output directory:", RELEASE_DIR);
}

main().catch((err) => {
  console.error("[release] Failed:", err);
  process.exit(1);
});
