"use strict";

const fs = require("node:fs");
const path = require("node:path");
const rceditMod = require("rcedit");
const rcedit = typeof rceditMod === "function" ? rceditMod : rceditMod.rcedit;

async function main() {
  if (process.platform !== "win32") {
    console.log("Skip Windows runtime branding on non-Windows host.");
    return;
  }

  const rootDir = path.resolve(__dirname, "..");
  require("./build-ico.cjs");

  const electronDist = path.join(rootDir, "node_modules", "electron", "dist");
  const icoPath = path.join(rootDir, "app", "windows", "mcp-desktop.ico");
  const outDir = path.join(rootDir, ".desktop-runtime");
  const exePath = path.join(outDir, "MCP本地控制.exe");

  if (!fs.existsSync(path.join(electronDist, "electron.exe"))) {
    throw new Error("Missing electron binary in node_modules/electron/dist.");
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(electronDist, outDir, { recursive: true });

  fs.renameSync(path.join(outDir, "electron.exe"), exePath);

  const defaultAsar = path.join(outDir, "resources", "default_app.asar");
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar, { force: true });
  }

  const appResDir = path.join(outDir, "resources", "app");
  fs.mkdirSync(appResDir, { recursive: true });
  fs.writeFileSync(
    path.join(appResDir, "package.json"),
    JSON.stringify(
      {
        name: "mcp-local-control",
        productName: "MCP 本地控制",
        version: "0.2.0",
        main: "index.cjs",
      },
      null,
      2
    ),
    "utf8"
  );
  fs.writeFileSync(
    path.join(appResDir, "index.cjs"),
    '"use strict";\nrequire("../../../desktop/main.cjs");\n',
    "utf8"
  );

  await rcedit(exePath, {
    icon: icoPath,
    "file-version": "0.2.0.0",
    "product-version": "0.2.0.0",
    "version-string": {
      CompanyName: "QuietPhoenix",
      FileDescription: "MCP 本地控制",
      ProductName: "MCP 本地控制",
      InternalName: "MCPControl",
      OriginalFilename: "MCP本地控制.exe",
    },
  });

  console.log(`Branded Windows runtime ready: ${exePath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
