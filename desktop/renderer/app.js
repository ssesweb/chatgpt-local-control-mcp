"use strict";

(() => {
  const api = window.mcpDesktop;

  const ICONS = {
    power:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v9"/><path d="M18.36 6.64a9 9 0 1 1-12.72 0"/></svg>',
    shield:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
    note:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>',
    terminal:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 16 10 11 5 6"/><line x1="12" y1="18" x2="19" y2="18"/></svg>',
    sliders:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2" fill="var(--rail-bg)"/><circle cx="15" cy="12" r="2" fill="var(--rail-bg)"/><circle cx="10" cy="18" r="2" fill="var(--rail-bg)"/></svg>',
    sun:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
    chevronRight:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
    minus:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    square:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  };

  const NEAR_BOTTOM_PX = 24;

  let currentState = null;
  let lastPhase = "idle";
  let activeView = "connect";
  let draftPerms = {};
  let activeLogSource = "audit";
  let logRecords = [];
  let logKeyword = "";
  let followTail = true;
  let searchTimer = null;
  let uptimeTimer = null;

  const $ = (id) => document.getElementById(id);

  function mountIcons() {
    document.querySelectorAll("[data-icon]").forEach((el) => {
      const name = el.getAttribute("data-icon");
      if (ICONS[name]) el.innerHTML = ICONS[name];
    });
  }

  function toast(message, isError = false) {
    const box = $("toastStack");
    const item = document.createElement("div");
    item.className = `toast-pill${isError ? " is-error" : ""}`;
    item.textContent = message;
    box.appendChild(item);
    setTimeout(() => item.remove(), 2200);
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function applyTheme(mode) {
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = mode === "dark" || (mode === "auto" && prefersDark);
    document.documentElement.classList.toggle("dark", isDark);
    const lbl = $("quickThemeLabel");
    if (lbl) lbl.textContent = isDark ? "浅色" : "深色";
    document.querySelectorAll("#prefThemeGroup .seg-item").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.theme === mode);
    });
  }

  function switchView(viewName) {
    activeView = viewName;
    document.querySelectorAll(".rail-item").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.view === viewName);
    });
    document.querySelectorAll(".page").forEach((sec) => {
      sec.classList.toggle("is-active", sec.id === `view-${viewName}`);
    });
    if (viewName === "logs") {
      void refreshLogs();
    }
  }

  function getPermDefinitions(platform) {
    const defs = [
      { key: "ALLOW_WRITES", title: "文件写入" },
      { key: "ALLOW_SHELL", title: "命令执行" },
      { key: "ALLOW_SCREENSHOT", title: "屏幕截图" },
      { key: "ALLOW_OPEN", title: "打开应用与链接" },
    ];
    if (platform === "darwin") {
      defs.push({ key: "ALLOW_APPLESCRIPT", title: "AppleScript 自动化" });
    } else {
      defs.push({ key: "ALLOW_GUI", title: "键鼠控制" });
    }
    return defs;
  }

  function formatDuration(isoStart) {
    if (!isoStart) return "00:00";
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoStart).getTime()) / 1000));
    const hrs = Math.floor(diffSec / 3600);
    const mins = String(Math.floor((diffSec % 3600) / 60)).padStart(2, "0");
    const secs = String(diffSec % 60).padStart(2, "0");
    return hrs > 0 ? `${String(hrs).padStart(2, "0")}:${mins}:${secs}` : `${mins}:${secs}`;
  }

  function formatShortTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(11, 19);
    return d.toTimeString().slice(0, 8);
  }

  function updateClockText() {
    if (currentState?.phase === "connected" && currentState.connectedAt) {
      $("orbLabel").textContent = formatDuration(currentState.connectedAt);
    }
  }

  function renderState(state) {
    const becameConnected = lastPhase !== "connected" && state.phase === "connected";
    lastPhase = state.phase;
    currentState = state;

    if (state.platform === "darwin") {
      $("winControls").classList.add("hidden");
    }

    applyTheme(state.settings?.theme || "auto");

    // Zone 2: Center Giant Orb + 3-layer orbital aura
    const orbStage = $("orbStage");
    const orb = $("btnGiantOrb");
    const label = $("orbLabel");
    const hint = $("orbHint");
    orb.className = "giant-orb";
    orbStage.classList.toggle("is-running", state.phase === "connected");

    // Zone 3: Top-Right Tunnel Selector / Connected URL
    const kicker = $("tunnelCapsuleMeta");
    const capText = $("tunnelCapsuleText");
    const providerSel = $("selectTunnelProvider");
    const copyBtn = $("btnCopyCapsule");

    const curProvider = state.settings?.tunnelProvider || "localhost_run";
    providerSel.value = curProvider === "cloudflare" ? "cloudflare_quick" : curProvider;
    providerSel.disabled = state.phase === "connecting" || state.phase === "disconnecting";

    if (state.phase === "connected") {
      orb.classList.add("is-connected");
      updateClockText();
      hint.textContent = "已连接 · 点击断开";
      kicker.textContent = "已生成临时地址";
      providerSel.classList.add("hidden");
      capText.classList.remove("hidden");
      capText.textContent = state.publicOrigin.replace(/^https:\/\//, "");
      copyBtn.classList.remove("hidden");

      if (becameConnected) {
        void api
          .invoke("copyConnectorUrl")
          .then(() => toast("已连接并自动复制地址"))
          .catch(() => {});
      }
    } else if (state.phase === "connecting") {
      orb.classList.add("is-connecting");
      label.textContent = "连接中";
      hint.textContent = state.phaseDetail || "正在建立隧道";
      kicker.textContent = "正在握手";
      providerSel.classList.remove("hidden");
      capText.classList.add("hidden");
      copyBtn.classList.add("hidden");
    } else if (state.phase === "disconnecting") {
      orb.classList.add("is-connecting");
      label.textContent = "断开中";
      hint.textContent = "正在关闭入口";
      providerSel.classList.remove("hidden");
      capText.classList.add("hidden");
      copyBtn.classList.add("hidden");
    } else if (state.phase === "error") {
      orb.classList.add("is-error");
      label.textContent = "重试";
      hint.textContent = state.errorMessage || "连接未成功";
      kicker.textContent = "通道异常";
      providerSel.classList.remove("hidden");
      capText.classList.add("hidden");
      copyBtn.classList.add("hidden");
    } else {
      label.textContent = "开启连接";
      hint.textContent = "未连接";
      kicker.textContent = "通道类型";
      providerSel.classList.remove("hidden");
      capText.classList.add("hidden");
      copyBtn.classList.add("hidden");
    }

    // Zone 3: Direct Live Switches
    const p = state.permissions;
    $("swWrite").checked = Boolean(p.ALLOW_WRITES);
    $("swShell").checked = Boolean(p.ALLOW_SHELL);
    const uiKey = state.platform === "darwin" ? "ALLOW_APPLESCRIPT" : "ALLOW_GUI";
    $("swScreen").checked = Boolean(p.ALLOW_SCREENSHOT || p[uiKey]);
    $("chipDirsText").textContent = `${state.allowedRoots.length} 个目录`;

    // Page 2: Permissions
    renderPermissionsPage(state);

    // Page 3: Directories
    renderDirectoriesPage(state.allowedRoots);

    // Page 6: Settings
    $("cfAuthStatusText").textContent = state.settings.cfAuthAuthorized ? "已授权" : "未授权";
    if (document.activeElement !== $("inputCfAuthHost")) {
      $("inputCfAuthHost").value = state.settings.cfAuthHostname || "";
    }
    $("chkRotateKey").checked = Boolean(state.settings.rotateKeyEachSession);
    $("chkLaunchAtStartup").checked = Boolean(state.settings.launchAtStartup);
    $("chkSilentStartup").checked = Boolean(state.settings.silentStartup);
  }

  function renderPermissionsPage(state) {
    const defs = getPermDefinitions(state.platform);
    const box = $("pagePermList");
    box.innerHTML = defs
      .map(
        (d) => `<label class="row-card">
          <span>${escapeHtml(d.title)}</span>
          <input type="checkbox" class="switch page-perm-chk" data-key="${escapeHtml(d.key)}" ${
          state.permissions[d.key] ? "checked" : ""
        } />
        </label>`
      )
      .join("");

    box.querySelectorAll(".page-perm-chk").forEach((chk) => {
      chk.addEventListener("change", async (e) => {
        const key = e.target.dataset.key;
        const enabled = e.target.checked;
        try {
          const next = await api.invoke("updatePermission", { key, enabled });
          renderState(next);
        } catch (err) {
          e.target.checked = !enabled;
          toast(err.message || String(err), true);
        }
      });
    });
  }

  function renderDirectoriesPage(roots) {
    const box = $("rootsList");
    box.innerHTML = roots
      .map(
        (dir) => `<div class="row-card">
          <span class="mono-path" title="${escapeHtml(dir)}">${escapeHtml(dir)}</span>
          <span class="row-ops">
            <button type="button" class="text-op btn-open-root" data-root="${escapeHtml(dir)}">打开</button>
            ${
              roots.length > 1
                ? `<button type="button" class="text-op is-danger btn-remove-root" data-root="${escapeHtml(
                    dir
                  )}">移除</button>`
                : ""
            }
          </span>
        </div>`
      )
      .join("");

    box.querySelectorAll(".btn-open-root").forEach((btn) => {
      btn.addEventListener("click", () => {
        void api.invoke("openPath", { path: btn.dataset.root });
      });
    });

    box.querySelectorAll(".btn-remove-root").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nextRoots = currentState.allowedRoots.filter((r) => r !== btn.dataset.root);
        try {
          const next = await api.invoke("updateAllowedRoots", { roots: nextRoots });
          renderState(next);
        } catch (err) {
          toast(err.message || String(err), true);
        }
      });
    });
  }

  function openPreConnectDialog() {
    if (!currentState) return;
    draftPerms = { ...currentState.permissions };
    const defs = getPermDefinitions(currentState.platform);
    const box = $("confirmPermRows");
    box.innerHTML = defs
      .map(
        (d) => `<label class="row-card">
          <span>${escapeHtml(d.title)}</span>
          <input type="checkbox" class="switch confirm-perm-chk" data-key="${escapeHtml(d.key)}" ${
          draftPerms[d.key] ? "checked" : ""
        } />
        </label>`
      )
      .join("");

    box.querySelectorAll(".confirm-perm-chk").forEach((chk) => {
      chk.addEventListener("change", (e) => {
        draftPerms[e.target.dataset.key] = e.target.checked;
      });
    });

    $("preConnectScrim").classList.add("is-open");
  }

  function closePreConnectDialog() {
    $("preConnectScrim").classList.remove("is-open");
  }

  async function refreshLogs() {
    try {
      const { records } = await api.invoke("getLogs", { source: activeLogSource, limit: 300 });
      logRecords = records || [];
      renderLogTerminal();
    } catch (err) {
      toast(err.message || String(err), true);
    }
  }

  function highlightKeywordHtml(text, keyword) {
    if (!keyword) return escapeHtml(text);
    const lower = text.toLowerCase();
    const kLower = keyword.toLowerCase();
    let cursor = 0;
    let hit = lower.indexOf(kLower);
    let out = "";
    while (hit !== -1) {
      if (hit > cursor) out += escapeHtml(text.slice(cursor, hit));
      out += `<mark>${escapeHtml(text.slice(hit, hit + keyword.length))}</mark>`;
      cursor = hit + keyword.length;
      hit = lower.indexOf(kLower, cursor);
    }
    if (cursor < text.length) out += escapeHtml(text.slice(cursor));
    return out;
  }

  function renderLogTerminal() {
    const kw = logKeyword.trim().toLowerCase();
    const filtered = logRecords.filter(
      (r) => !kw || String(r.message || "").toLowerCase().includes(kw)
    );

    const body = $("logScrollBody");
    if (filtered.length === 0) {
      body.innerHTML = `<div class="log-line"><span class="log-ts">--:--:--</span>暂无记录</div>`;
      return;
    }

    const labelMap = { error: "ERR", warn: "WARN", info: "INFO" };
    body.innerHTML = filtered
      .map((r) => {
        const lv = r.level === "error" ? "error" : r.level === "warn" ? "warn" : "info";
        const ts = r.time ? formatShortTime(r.time) : "";
        return `<div class="log-line">${
          ts ? `<span class="log-ts">${escapeHtml(ts)}</span>` : ""
        }<span class="log-tag is-${lv}">${labelMap[lv]}</span>${highlightKeywordHtml(
          String(r.message || ""),
          logKeyword.trim()
        )}</div>`;
      })
      .join("");

    if (followTail) {
      body.scrollTop = body.scrollHeight;
    }
  }

  function bindEvents() {
    // Window controls
    $("btnWinMin").addEventListener("click", () => {
      void api.invoke("winMinimize");
    });
    $("btnWinMax").addEventListener("click", () => {
      void api.invoke("winToggleMaximize");
    });
    $("btnWinClose").addEventListener("click", () => {
      void api.invoke("winClose");
    });

    // Tunnel provider selector
    $("selectTunnelProvider").addEventListener("change", async (e) => {
      const next = await api.invoke("updateDesktopSettings", { tunnelProvider: e.target.value });
      renderState(next);
    });

    // Cloudflare OAuth Login & Hostname
    $("btnCfAuthLogin").addEventListener("click", async () => {
      const btn = $("btnCfAuthLogin");
      btn.disabled = true;
      btn.textContent = "浏览器授权中...";
      try {
        await api.invoke("authorizeCloudflare");
        const next = await api.invoke("getState");
        renderState(next);
        toast("Cloudflare 授权成功");
      } catch (err) {
        toast(err.message || String(err), true);
      } finally {
        btn.disabled = false;
        btn.textContent = "授权登录";
      }
    });

    $("inputCfAuthHost").addEventListener("change", async (e) => {
      const next = await api.invoke("updateDesktopSettings", {
        cfAuthHostname: e.target.value.trim(),
      });
      renderState(next);
      toast("绑定域名已保存");
    });

    // Quick Theme Toggle in Left Rail
    $("btnQuickTheme").addEventListener("click", async () => {
      const isDark = document.documentElement.classList.contains("dark");
      const next = await api.invoke("updateDesktopSettings", { theme: isDark ? "light" : "dark" });
      renderState(next);
    });

    // Right Column Direct Switches (Hot-update immediately)
    $("swWrite").addEventListener("change", async (e) => {
      const next = await api.invoke("updatePermission", { key: "ALLOW_WRITES", enabled: e.target.checked });
      renderState(next);
    });
    $("swShell").addEventListener("change", async (e) => {
      const next = await api.invoke("updatePermission", { key: "ALLOW_SHELL", enabled: e.target.checked });
      renderState(next);
    });
    $("swScreen").addEventListener("change", async (e) => {
      const enabled = e.target.checked;
      const uiKey = currentState?.platform === "darwin" ? "ALLOW_APPLESCRIPT" : "ALLOW_GUI";
      const next = await api.invoke("updatePermissionsBatch", {
        permissions: { ALLOW_SCREENSHOT: enabled, [uiKey]: enabled },
      });
      renderState(next);
    });

    // Left Rail Navigation
    document.querySelectorAll(".rail-item").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    document.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.jump));
    });

    // Center Giant Orb -> Pre-connect permission modal when idle, Disconnect when active
    $("btnGiantOrb").addEventListener("click", async () => {
      if (!currentState || currentState.phase === "disconnecting") return;
      if (currentState.phase === "connected" || currentState.phase === "connecting") {
        const next = await api.invoke("stopSession");
        renderState(next);
      } else {
        openPreConnectDialog();
      }
    });

    // Pre-Connect Confirmation Dialog
    $("btnCloseConfirm").addEventListener("click", closePreConnectDialog);
    $("btnCancelConfirm").addEventListener("click", closePreConnectDialog);
    $("preConnectScrim").addEventListener("click", (e) => {
      if (e.target === $("preConnectScrim")) closePreConnectDialog();
    });

    $("btnStartConfirm").addEventListener("click", () => {
      closePreConnectDialog();
      void api.invoke("startSession", { permissions: draftPerms });
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closePreConnectDialog();
    });

    // Copy URL from top-right capsule
    $("btnCopyCapsule").addEventListener("click", async () => {
      try {
        await api.invoke("copyConnectorUrl");
        toast("已复制完整连接地址");
      } catch (err) {
        toast(err.message || String(err), true);
      }
    });

    // Directories
    $("btnAddRootDir").addEventListener("click", async () => {
      const picked = await api.invoke("pickDirectory");
      if (picked.canceled || !picked.path) return;
      const nextRoots = [...(currentState?.allowedRoots || []), picked.path];
      try {
        const next = await api.invoke("updateAllowedRoots", { roots: nextRoots });
        renderState(next);
      } catch (err) {
        toast(err.message || String(err), true);
      }
    });

    // Guide
    $("btnSaveGuide").addEventListener("click", async () => {
      try {
        await api.invoke("saveGuide", { content: $("textareaGuide").value });
        toast("引导词已保存");
      } catch (err) {
        toast(err.message || String(err), true);
      }
    });

    // Settings
    document.querySelectorAll("#prefThemeGroup .seg-item").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const next = await api.invoke("updateDesktopSettings", { theme: btn.dataset.theme });
        renderState(next);
      });
    });

    const bindPrefChk = (id, key) => {
      $(id).addEventListener("change", async (e) => {
        const next = await api.invoke("updateDesktopSettings", { [key]: e.target.checked });
        renderState(next);
      });
    };
    bindPrefChk("chkRotateKey", "rotateKeyEachSession");
    bindPrefChk("chkLaunchAtStartup", "launchAtStartup");
    bindPrefChk("chkSilentStartup", "silentStartup");

    // Logs
    document.querySelectorAll("#logSourceGroup .seg-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeLogSource = btn.dataset.source;
        document.querySelectorAll("#logSourceGroup .seg-item").forEach((b) => {
          b.classList.toggle("is-active", b.dataset.source === activeLogSource);
        });
        followTail = true;
        $("logFollowHint").classList.add("hidden");
        void refreshLogs();
      });
    });

    $("inputLogSearch").addEventListener("input", (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        logKeyword = e.target.value || "";
        renderLogTerminal();
      }, 200);
    });

    $("logScrollBody").addEventListener("scroll", () => {
      const el = $("logScrollBody");
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
      followTail = nearBottom;
      $("logFollowHint").classList.toggle("hidden", nearBottom);
    });

    $("btnResumeTail").addEventListener("click", () => {
      followTail = true;
      $("logFollowHint").classList.add("hidden");
      const el = $("logScrollBody");
      el.scrollTop = el.scrollHeight;
    });

    $("btnCopyLogs").addEventListener("click", async () => {
      const kw = logKeyword.trim().toLowerCase();
      const text = logRecords
        .filter((r) => !kw || String(r.message || "").toLowerCase().includes(kw))
        .map((r) => r.raw || r.message)
        .join("\n");
      await api.invoke("copyText", { text });
      toast("已复制日志");
    });

    $("btnClearLogs").addEventListener("click", async () => {
      await api.invoke("clearLogs", { source: activeLogSource });
      await refreshLogs();
      toast("已清空");
    });

    $("btnOpenLogDir").addEventListener("click", () => {
      void api.invoke("openPath", { which: activeLogSource === "audit" ? "audit" : "logs" });
    });
  }

  async function init() {
    mountIcons();
    bindEvents();

    uptimeTimer = setInterval(updateClockText, 1000);
    window.addEventListener("beforeunload", () => clearInterval(uptimeTimer));

    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (currentState?.settings?.theme === "auto") applyTheme("auto");
    });

    api.onState((state) => renderState(state));
    api.onAuditEvent(() => {
      if (activeView === "logs" && activeLogSource === "audit") {
        void refreshLogs();
      }
    });
    api.onLogLine((entry) => {
      if (activeView === "logs" && entry.source === activeLogSource) {
        logRecords.push({
          id: `${Date.now()}-${Math.random()}`,
          time: new Date().toISOString(),
          level: /\b(ERR|ERROR|FTL)\b/i.test(entry.line) ? "error" : "info",
          message: entry.line,
          raw: entry.line,
        });
        if (logRecords.length > 400) logRecords.shift();
        renderLogTerminal();
      }
    });

    const [initialState, guideResp] = await Promise.all([
      api.invoke("getState"),
      api.invoke("getGuide"),
    ]);

    $("textareaGuide").value = guideResp.content || "";
    renderState(initialState);
  }

  void init();
})();
