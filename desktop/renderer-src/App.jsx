import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useMotionValue, useSpring } from "framer-motion";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Folder,
  Minus,
  Moon,
  Power,
  Shield,
  SlidersHorizontal,
  Square,
  Sun,
  Terminal,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";

const VERNIER_TICKS = Array.from({ length: 60 }, (_, i) => i);

const api = window.mcpDesktop;
const SNAP = { type: "spring", stiffness: 520, damping: 38, mass: 0.65 };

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

function getPermDefs(platform) {
  const list = [
    { key: "ALLOW_WRITES", title: "文件写入", code: "FS.WRITE" },
    { key: "ALLOW_SHELL", title: "命令执行", code: "SH.EXEC" },
    { key: "ALLOW_SCREENSHOT", title: "屏幕截图", code: "UI.CAP" },
    { key: "ALLOW_OPEN", title: "打开应用与链接", code: "OS.OPEN" },
  ];
  list.push(
    platform === "darwin"
      ? { key: "ALLOW_APPLESCRIPT", title: "AppleScript 自动化", code: "OS.AS" }
      : { key: "ALLOW_GUI", title: "键鼠控制", code: "UI.HID" }
  );
  list.push({ key: "ALLOW_AGENTS", title: "智能体调度与通知", code: "AG.HUB" });
  return list;
}

const TUNNEL_PROVIDERS = [
  {
    id: "auto",
    name: "智能路由",
    short: "自动择优",
    meta: "断线自动切备",
  },
  {
    id: "tunnl_gg",
    name: "Tunnl.gg",
    short: "免注册 · 24h",
    meta: "SSH · 5GB/天",
  },
  {
    id: "localhost_run",
    name: "localhost.run",
    short: "免注册 · 备用",
    meta: "SSH · 即开即用",
  },
  {
    id: "cloudflare_quick",
    name: "CF 临时隧道",
    short: "免登录 · 直连快",
    meta: "代理偶发限流",
  },
  {
    id: "cloudflare_auth",
    name: "CF 账号授权",
    short: "固定域名 · 0限流",
    meta: "需自有域名",
  },
  {
    id: "frp_custom",
    name: "自定义 FRP",
    short: "自建 frps · 稳",
    meta: "frpc · 固定入口",
  },
];

const GUIDE_QUICK_CHIPS = [
  { label: "+ 中文回复", text: "- 默认使用简洁中文回复，先给结论再给步骤。" },
  { label: "+ 修改前先确认", text: "- 修改或覆盖本地文件前，先说明改动范围。" },
  { label: "+ 删除仅移回收站", text: "- 删除文件时优先移动到回收站，避免直接永久删除。" },
  { label: "+ 优先复用本地 Skills", text: "- 执行复杂任务前，优先检索并复用本机已安装的 Skills。" },
  { label: "+ 禁止回显密钥", text: "- 读取配置文件或日志时，禁止回显任何密钥、密码或 Token。" },
];

export default function App() {
  const [state, setState] = useState(null);
  const [view, setView] = useState("connect");
  const [isDark, setIsDark] = useState(false);
  const [clockText, setClockText] = useState("00:00");
  const [guideText, setGuideText] = useState("");
  const [deviceNameDraft, setDeviceNameDraft] = useState("");
  const [cfHostDraft, setCfHostDraft] = useState("");
  const [secretDraft, setSecretDraft] = useState("");
  const [frpDraft, setFrpDraft] = useState({
    frpServerAddr: "",
    frpServerPort: "7000",
    frpAuthToken: "",
    frpProxyType: "http",
    frpRemotePort: "",
    frpCustomDomain: "",
    frpSubdomain: "",
    frpPublicUrl: "",
  });
  const [showFrpToken, setShowFrpToken] = useState(false);
  const [cfAuthorizing, setCfAuthorizing] = useState(false);
  const [copiedFlag, setCopiedFlag] = useState(false);
  const [showUrlSecret, setShowUrlSecret] = useState(false);
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [providerOpen, setProviderOpen] = useState(false);
  const [discoveredSources, setDiscoveredSources] = useState([]);
  const [selectedSourceId, setSelectedSourceId] = useState("all");

  const [logSource, setLogSource] = useState("audit");
  const [logRecords, setLogRecords] = useState([]);
  const [logKeyword, setLogKeyword] = useState("");
  const [followTail, setFollowTail] = useState(true);
  const logBodyRef = useRef(null);

  const [toasts, setToasts] = useState([]);
  const lastPhaseRef = useRef("idle");
  const stageRef = useRef(null);
  const panelRef = useRef(null);
  const coreFrameRef = useRef(null);
  const coordRef = useRef(null);
  const lastAngleRef = useRef(-45);

  const coreXRaw = useMotionValue(0);
  const coreYRaw = useMotionValue(0);
  const coreRotXRaw = useMotionValue(0);
  const coreRotYRaw = useMotionValue(0);
  const gimbalAngleRaw = useMotionValue(-45);
  const coreSpring = { stiffness: 320, damping: 28, mass: 0.55 };
  const coreX = useSpring(coreXRaw, coreSpring);
  const coreY = useSpring(coreYRaw, coreSpring);
  const coreRotX = useSpring(coreRotXRaw, coreSpring);
  const coreRotY = useSpring(coreRotYRaw, coreSpring);
  const gimbalAngle = useSpring(gimbalAngleRaw, { stiffness: 170, damping: 24, mass: 0.8 });

  const handleStageMouseMove = (e) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);
    el.style.setProperty("--sx", `${x}px`);
    el.style.setProperty("--sy", `${y}px`);
    if (coordRef.current) {
      coordRef.current.textContent = `X:${String(x).padStart(3, "0")}  Y:${String(y).padStart(3, "0")}`;
    }
    const coreEl = coreFrameRef.current;
    if (coreEl) {
      const cRect = coreEl.getBoundingClientRect();
      const cx = cRect.left + cRect.width / 2;
      const cy = cRect.top + cRect.height / 2;
      const deg = (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI + 90;
      const delta = ((deg - lastAngleRef.current + 540) % 360) - 180;
      const nextAngle = lastAngleRef.current + delta;
      lastAngleRef.current = nextAngle;
      gimbalAngleRaw.set(nextAngle);
    }
  };

  const handlePanelMouseMove = (e) => {
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--px", `${e.clientX - rect.left}px`);
    el.style.setProperty("--py", `${e.clientY - rect.top}px`);
  };

  const handleCoreMouseMove = (e) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const rx = e.clientX - rect.left;
    const ry = e.clientY - rect.top;
    el.style.setProperty("--mx", `${rx}px`);
    el.style.setProperty("--my", `${ry}px`);
    const nx = (rx / rect.width - 0.5) * 2;
    const ny = (ry / rect.height - 0.5) * 2;
    coreXRaw.set(nx * 4.5);
    coreYRaw.set(ny * 4.5);
    coreRotXRaw.set(-ny * 6);
    coreRotYRaw.set(nx * 6);
  };

  const handleCoreMouseLeave = () => {
    coreXRaw.set(0);
    coreYRaw.set(0);
    coreRotXRaw.set(0);
    coreRotYRaw.set(0);
  };

  const pushToast = (message, isError = false) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { id, message, isError }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2200);
  };

  useEffect(() => {
    let mounted = true;
    Promise.all([
      api.invoke("getState"),
      api.invoke("getGuide"),
      api.invoke("discoverLocalTools").catch(() => ({ sources: [] })),
    ]).then(([initState, guideResp, discResp]) => {
      if (!mounted) return;
      setState(initState);
      lastPhaseRef.current = initState.phase;
      setDeviceNameDraft(initState.settings?.deviceName || "");
      setCfHostDraft(initState.settings?.cfAuthHostname || "");
      setSecretDraft(initState.settings?.customSecretKey || "");
      setFrpDraft({
        frpServerAddr: initState.settings?.frpServerAddr || "",
        frpServerPort: String(initState.settings?.frpServerPort || 7000),
        frpAuthToken: initState.settings?.frpAuthToken || "",
        frpProxyType: initState.settings?.frpProxyType || "http",
        frpRemotePort: initState.settings?.frpRemotePort || "",
        frpCustomDomain: initState.settings?.frpCustomDomain || "",
        frpSubdomain: initState.settings?.frpSubdomain || "",
        frpPublicUrl: initState.settings?.frpPublicUrl || "",
      });
      setGuideText(guideResp.content || "");
      setDiscoveredSources(discResp?.sources || []);
    });

    const offState = api.onState((next) => {
      const becameConnected = lastPhaseRef.current !== "connected" && next.phase === "connected";
      lastPhaseRef.current = next.phase;
      setState(next);
      if (becameConnected) {
        api
          .invoke("copyConnectorUrl")
          .then(() => pushToast("已连接并自动复制地址"))
          .catch(() => {});
      }
    });

    const offAudit = api.onAuditEvent(() => {
      if (view === "logs" && logSource === "audit") {
        void loadLogs("audit");
      }
    });

    const offLog = api.onLogLine((entry) => {
      if (view === "logs" && entry.source === logSource) {
        setLogRecords((prev) => [
          ...prev.slice(-399),
          {
            id: `${Date.now()}-${Math.random()}`,
            time: new Date().toISOString(),
            level: /\b(ERR|ERROR|FTL)\b/i.test(entry.line) ? "error" : "info",
            message: entry.line,
            raw: entry.line,
          },
        ]);
      }
    });

    return () => {
      mounted = false;
      offState?.();
      offAudit?.();
      offLog?.();
    };
  }, [view, logSource]);

  useEffect(() => {
    const mode = state?.settings?.theme || "auto";
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const dark = mode === "dark" || (mode === "auto" && mq.matches);
      document.documentElement.classList.toggle("dark", dark);
      setIsDark(dark);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [state?.settings?.theme]);

  useEffect(() => {
    if (state?.phase !== "connected" || !state.connectedAt) return;
    setClockText(formatDuration(state.connectedAt));
    const timer = setInterval(() => {
      setClockText(formatDuration(state.connectedAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [state?.phase, state?.connectedAt]);

  const loadLogs = async (src = logSource) => {
    try {
      const { records } = await api.invoke("getLogs", { source: src, limit: 300 });
      setLogRecords(records || []);
    } catch (err) {
      pushToast(err.message || String(err), true);
    }
  };

  useEffect(() => {
    if (view === "logs") {
      setFollowTail(true);
      void loadLogs(logSource);
    }
  }, [view, logSource]);

  useEffect(() => {
    if (followTail && logBodyRef.current) {
      logBodyRef.current.scrollTop = logBodyRef.current.scrollHeight;
    }
  }, [logRecords, logKeyword, followTail]);

  const permDefs = useMemo(() => getPermDefs(state?.platform || "win32"), [state?.platform]);

  const filteredLogs = useMemo(() => {
    const kw = logKeyword.trim().toLowerCase();
    if (!kw) return logRecords;
    return logRecords.filter((r) => String(r.message || "").toLowerCase().includes(kw));
  }, [logRecords, logKeyword]);

  if (!state) return null;

  const uiKey = state.platform === "darwin" ? "ALLOW_APPLESCRIPT" : "ALLOW_GUI";
  const curProvider =
    state.settings.tunnelProvider === "cloudflare"
      ? "cloudflare_quick"
      : state.settings.tunnelProvider || "auto";
  const activeProviderMeta =
    TUNNEL_PROVIDERS.find((p) => p.id === curProvider) || TUNNEL_PROVIDERS[0];
  const resolvedProviderMeta = TUNNEL_PROVIDERS.find((p) => p.id === state.activeProvider);

  const handleCoreClick = async () => {
    if (state.phase === "disconnecting") return;
    if (state.phase === "connected" || state.phase === "connecting") {
      const next = await api.invoke("stopSession");
      setState(next);
      return;
    }
    void api.invoke("startSession");
  };

  const toggleSinglePerm = async (key, enabled) => {
    try {
      const next = await api.invoke("updatePermission", { key, enabled });
      setState(next);
    } catch (err) {
      pushToast(err.message || String(err), true);
    }
  };

  const toggleScreenGui = async (enabled) => {
    try {
      const next = await api.invoke("updatePermissionsBatch", {
        permissions: { ALLOW_SCREENSHOT: enabled, [uiKey]: enabled },
      });
      setState(next);
    } catch (err) {
      pushToast(err.message || String(err), true);
    }
  };

  const updateSetting = async (patch) => {
    try {
      const next = await api.invoke("updateDesktopSettings", patch);
      setState(next);
      if (next?.settings?.customSecretKey !== undefined) {
        setSecretDraft(next.settings.customSecretKey);
      }
      return next;
    } catch (err) {
      pushToast(err.message || String(err), true);
      return null;
    }
  };

  const commitSecretDraft = async () => {
    const cleaned = secretDraft.trim();
    if (cleaned === (state.settings.customSecretKey || "")) return;
    if (cleaned.length < 8 || /\s/.test(cleaned)) {
      pushToast("密钥至少 8 位且不能含空格", true);
      setSecretDraft(state.settings.customSecretKey || "");
      return;
    }
    const ok = await updateSetting({ customSecretKey: cleaned });
    if (ok) pushToast("自定义密钥已保存");
  };

  const coreFrameClass =
    state.phase === "connected"
      ? "hg-core-frame is-connected"
      : state.phase === "connecting" || state.phase === "disconnecting"
      ? "hg-core-frame is-connecting"
      : state.phase === "error"
      ? "hg-core-frame is-error"
      : "hg-core-frame";

  const statusTag =
    state.phase === "connected"
      ? "LINK ACTIVE"
      : state.phase === "connecting"
      ? "SYNCING"
      : state.phase === "disconnecting"
      ? "CLOSING"
      : state.phase === "error"
      ? "FAULT"
      : "STANDBY";

  const coreTitle =
    state.phase === "connected"
      ? clockText
      : state.phase === "connecting"
      ? "连接中"
      : state.phase === "disconnecting"
      ? "断开中"
      : state.phase === "error"
      ? "重试"
      : "开启连接";

  const coreHint =
    state.phase === "connected"
      ? "点击断开链路"
      : state.phase === "connecting"
      ? state.phaseDetail || "建立公网链路"
      : state.phase === "disconnecting"
      ? "关闭出口进程"
      : state.phase === "error"
      ? state.errorMessage || "链路异常"
      : "待机就绪";

  const navItems = [
    { id: "connect", code: "01", label: "连接", icon: Power },
    { id: "perms", code: "02", label: "权限", icon: Shield },
    { id: "dirs", code: "03", label: "目录", icon: Folder },
    { id: "guide", code: "04", label: "引导", icon: FileText },
    { id: "logs", code: "05", label: "日志", icon: Terminal },
  ];

  const guideRuleCount = guideText
    .split(/\r?\n/)
    .filter((l) => l.trim()).length;

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header className={`win-dragbar${state.platform === "darwin" ? " is-mac" : ""}`}>
        <div className="flex h-full items-center">
          {state.platform === "darwin" && <span className="mac-divider" aria-hidden="true" />}
          <div className="flex items-center gap-2.5">
            <span className="hg-accent-chip inline-flex size-5 items-center justify-center rounded-[1px]">
              <Terminal size={12} strokeWidth={2.4} />
            </span>
            <span className="text-xs font-semibold tracking-tight text-foreground">MCP 本地控制</span>
            <span className="font-mono text-[10px] tracking-wider text-muted-foreground">
              // {isDark ? "PRTS.TERM" : "ENDFIELD.TERM"}
            </span>
          </div>
        </div>

        <div className="flex h-full items-center gap-3">
          <span
            className={`font-mono text-[10px] font-medium tracking-wider ${
              state.phase === "connected"
                ? "text-emerald-600 dark:text-[#38bdf8]"
                : state.phase === "error"
                ? "text-destructive"
                : "text-muted-foreground"
            }`}
          >
            [ {statusTag} ]
          </span>

          {state.platform !== "darwin" && (
            <div className="win-controls">
              <button type="button" className="win-btn" aria-label="最小化" onClick={() => api.invoke("winMinimize")}>
                <Minus size={14} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="win-btn"
                aria-label="最大化"
                onClick={() => api.invoke("winToggleMaximize")}
              >
                <Square size={11} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="win-btn is-close"
                aria-label="隐藏到托盘"
                onClick={() => api.invoke("winClose")}
              >
                <X size={14} strokeWidth={1.7} />
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hg-rail flex w-[136px] shrink-0 flex-col border-r border-border" aria-label="主导航">
          <div className="flex flex-col border-b border-border py-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`relative flex h-10 w-full cursor-pointer items-center gap-2 px-3 text-[13px] transition-colors duration-120 ${
                    active
                      ? "font-semibold text-background dark:text-foreground"
                      : "font-normal text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  }`}
                  onClick={() => setView(item.id)}
                >
                  {active && (
                    <motion.span
                      layoutId="hg-nav-active"
                      className="absolute inset-y-0.5 inset-x-1.5 bg-foreground dark:bg-white/[0.06]"
                      transition={SNAP}
                    >
                      <span className="absolute inset-y-0 left-0 w-[3px] bg-[#ffe600] dark:bg-[#38bdf8]" />
                    </motion.span>
                  )}
                  <span className="relative z-10 font-mono text-[10px] opacity-65">{item.code}</span>
                  <Icon size={14} strokeWidth={1.8} className="relative z-10" />
                  <span className="relative z-10">{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-auto flex flex-col border-t border-border py-1.5">
            <button
              type="button"
              className="flex h-9 w-full cursor-pointer items-center gap-2 px-3 text-[12px] font-normal text-muted-foreground transition-colors duration-120 hover:bg-accent/60 hover:text-foreground"
              onClick={() => updateSetting({ theme: isDark ? "light" : "dark" })}
            >
              {isDark ? <Sun size={14} strokeWidth={1.7} /> : <Moon size={14} strokeWidth={1.7} />}
              <span>{isDark ? "终末地 · 浅" : "罗德岛 · 暗"}</span>
            </button>
            <button
              type="button"
              className={`relative flex h-9 w-full cursor-pointer items-center gap-2 px-3 text-[12px] transition-colors duration-120 ${
                view === "settings"
                  ? "font-semibold text-background dark:text-foreground"
                  : "font-normal text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
              onClick={() => setView("settings")}
            >
              {view === "settings" && (
                <motion.span
                  layoutId="hg-nav-active"
                  className="absolute inset-y-0.5 inset-x-1.5 bg-foreground dark:bg-white/[0.06]"
                  transition={SNAP}
                >
                  <span className="absolute inset-y-0 left-0 w-[3px] bg-[#ffe600] dark:bg-[#38bdf8]" />
                </motion.span>
              )}
              <SlidersHorizontal size={14} strokeWidth={1.7} className="relative z-10" />
              <span className="relative z-10">系统设置</span>
              {state.updateInfo?.hasUpdate && (
                <span
                  className="relative z-10 ml-auto size-1.5 rounded-full bg-[#ffe600] dark:bg-[#38bdf8]"
                  title={`发现新版本 v${state.updateInfo.latestVersion}`}
                />
              )}
            </button>
          </div>
        </aside>

        <main
          ref={stageRef}
          onMouseMove={handleStageMouseMove}
          className="hg-stage relative flex min-w-0 flex-1 flex-col overflow-hidden"
        >
          <span className="hg-crosshair-x" aria-hidden="true" />
          <span className="hg-crosshair-y" aria-hidden="true" />

          <AnimatePresence mode="wait">
            {view === "connect" && (
              <motion.section
                key="connect"
                className="flex h-full items-center justify-center gap-12 px-10"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14 }}
              >
                <div className="flex flex-col items-center">
                  <div ref={coreFrameRef} className={coreFrameClass}>
                    <span className="hg-pulse-wave" aria-hidden="true" />
                    <span className="hg-pulse-wave is-delayed" aria-hidden="true" />
                    <span className="hg-comet-ring" aria-hidden="true" />

                    <svg className="hg-ring-outer" viewBox="0 0 268 268" aria-hidden="true">
                      <circle cx="134" cy="134" r="126" fill="none" stroke="currentColor" strokeWidth="0.75" opacity="0.18" />
                      {[0, 90, 180, 270].map((deg) => (
                        <line
                          key={deg}
                          x1="134"
                          y1="3"
                          x2="134"
                          y2="13"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          opacity="0.55"
                          transform={`rotate(${deg} 134 134)`}
                        />
                      ))}
                    </svg>

                    <svg className="hg-ring-vernier" viewBox="0 0 268 268" aria-hidden="true">
                      {VERNIER_TICKS.map((i) => {
                        const major = i % 5 === 0;
                        return (
                          <line
                            key={i}
                            x1="134"
                            y1={major ? "16" : "19"}
                            x2="134"
                            y2="23"
                            stroke="currentColor"
                            strokeWidth={major ? "1.3" : "0.75"}
                            opacity={major ? "0.7" : "0.35"}
                            transform={`rotate(${i * 6} 134 134)`}
                          />
                        );
                      })}
                    </svg>

                    <svg className="hg-ring-caliper" viewBox="0 0 268 268" aria-hidden="true">
                      {[0, 90, 180, 270].map((deg) => (
                        <path
                          key={deg}
                          d="M 114 28 A 106 106 0 0 1 154 28"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.4"
                          strokeLinecap="butt"
                          transform={`rotate(${deg + 45} 134 134)`}
                        />
                      ))}
                    </svg>

                    <motion.svg
                      className="hg-ring-gimbal"
                      viewBox="0 0 268 268"
                      style={{ rotate: gimbalAngle }}
                      aria-hidden="true"
                    >
                      <polygon
                        points="134,5 139,14 129,14"
                        fill="var(--hg-accent)"
                        stroke="var(--foreground)"
                        strokeWidth="1"
                      />
                      <circle cx="134" cy="259" r="2.2" fill="var(--foreground)" opacity="0.55" />
                    </motion.svg>

                    <motion.button
                      type="button"
                      className="hg-core-disc"
                      style={{ x: coreX, y: coreY, rotateX: coreRotX, rotateY: coreRotY }}
                      whileHover={{ scale: 1.018 }}
                      whileTap={{ scale: 0.955 }}
                      transition={SNAP}
                      onMouseMove={handleCoreMouseMove}
                      onMouseLeave={handleCoreMouseLeave}
                      onClick={handleCoreClick}
                    >
                      <span className="hg-core-sheen" aria-hidden="true" />
                      <span className="relative z-10">
                        <Power
                          size={24}
                          strokeWidth={1.7}
                          className={
                            state.phase === "connected"
                              ? "text-[#ffe600] dark:text-[#38bdf8]"
                              : state.phase === "error"
                              ? "text-destructive"
                              : "text-foreground/85"
                          }
                        />
                      </span>
                      <AnimatePresence mode="wait">
                        <motion.span
                          key={state.phase === "connected" ? "clock" : state.phase}
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -6 }}
                          transition={{ duration: 0.14 }}
                          className={
                            state.phase === "connected"
                              ? "relative z-10 font-mono text-[24px] font-semibold tracking-tight tabular-nums"
                              : "relative z-10 text-[15px] font-semibold tracking-[0.12em]"
                          }
                        >
                          {coreTitle}
                        </motion.span>
                      </AnimatePresence>

                      {state.phase === "connected" ? (
                        <span className="hg-eq relative z-10" aria-hidden="true">
                          <span className="hg-eq-bar" />
                          <span className="hg-eq-bar" />
                          <span className="hg-eq-bar" />
                          <span className="hg-eq-bar" />
                          <span className="hg-eq-bar" />
                        </span>
                      ) : (
                        <span className="hg-core-divider relative z-10" aria-hidden="true" />
                      )}

                      <span className="relative z-10 max-w-[134px] truncate text-[11px] opacity-65">
                        {coreHint}
                      </span>
                    </motion.button>
                  </div>
                </div>

                <div
                  ref={panelRef}
                  onMouseMove={handlePanelMouseMove}
                  className="hg-panel flex w-[308px] flex-col"
                >
                  <span className="hg-panel-sheen" aria-hidden="true" />
                  <div className="hg-hatch relative z-10 flex items-center justify-between gap-2 border-b border-border px-4 py-2">
                    <span className="whitespace-nowrap font-mono text-[10px] font-semibold tracking-wider text-foreground">
                      {state.phase === "connected" ? "ChatGPT / Gemini 地址" : "CHANNEL // 链路通道"}
                    </span>
                    <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-muted-foreground">
                      {state.phase === "connected" && resolvedProviderMeta
                        ? curProvider === "auto"
                          ? `AUTO · ${resolvedProviderMeta.name}`
                          : resolvedProviderMeta.name
                        : "01"}
                    </span>
                  </div>

                  <div className="relative z-10 flex flex-col px-4 py-3">
                    {state.phase === "connected" ? (
                      <div className="flex flex-col gap-2">
                        <div className="flex items-start gap-1.5 border border-border bg-muted/60 px-2.5 py-2">
                          <div className="min-w-0 flex-1 break-all font-mono text-[11px] leading-[1.45] font-medium text-foreground select-text">
                            {showUrlSecret
                              ? state.connectorUrl || state.publicOrigin
                              : state.publicOrigin
                              ? `${state.publicOrigin}/mcp?secret-key=••••••••`
                              : ""}
                          </div>
                          <button
                            type="button"
                            className="mt-0.5 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                            aria-label={showUrlSecret ? "隐藏密钥" : "显示明文密钥"}
                            title={showUrlSecret ? "隐藏密钥" : "显示明文密钥"}
                            onClick={() => setShowUrlSecret((v) => !v)}
                          >
                            {showUrlSecret ? <Eye size={13} strokeWidth={1.8} /> : <EyeOff size={13} strokeWidth={1.8} />}
                          </button>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          className="hg-accent-chip h-7 w-full border border-foreground/20 font-semibold hover:opacity-90"
                          onClick={async () => {
                            await api.invoke("copyConnectorUrl");
                            setCopiedFlag(true);
                            pushToast("已复制完整地址（含真实密钥）");
                            setTimeout(() => setCopiedFlag(false), 1600);
                          }}
                        >
                          {copiedFlag ? "已复制到剪贴板" : "复制完整地址"}
                        </Button>
                      </div>
                    ) : (
                      <Popover open={providerOpen} onOpenChange={setProviderOpen}>
                        <PopoverTrigger asChild>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={state.phase === "connecting" || state.phase === "disconnecting"}
                            className="h-8 w-full justify-between px-2.5 text-[13px] font-medium"
                          >
                            <span className="flex min-w-0 items-baseline gap-2 truncate">
                              <span className="truncate font-semibold text-foreground">{activeProviderMeta.name}</span>
                              <span className="truncate font-mono text-[11px] font-normal text-muted-foreground">
                                {activeProviderMeta.short}
                              </span>
                            </span>
                            <ChevronDown
                              size={14}
                              className={`shrink-0 text-muted-foreground transition-transform duration-120 ${
                                providerOpen ? "rotate-180" : ""
                              }`}
                            />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent align="end" side="bottom" sideOffset={8} className="w-[528px] overflow-hidden p-0">
                          <div className="grid grid-cols-3 border-collapse">
                            {TUNNEL_PROVIDERS.map((p, idx) => {
                              const selected = curProvider === p.id;
                              return (
                                <button
                                  key={p.id}
                                  type="button"
                                  onClick={() => {
                                    setProviderOpen(false);
                                    void updateSetting({ tunnelProvider: p.id });
                                  }}
                                  className={`relative flex cursor-pointer flex-col gap-2 px-3 py-3 text-left transition-colors outline-none ${
                                    idx % 3 !== 0 ? "border-l border-border" : ""
                                  } ${idx >= 3 ? "border-t border-border" : ""} ${
                                    selected
                                      ? "bg-foreground text-background dark:bg-[#00d2ff]/14 dark:text-foreground"
                                      : "bg-transparent hover:bg-muted/60"
                                  }`}
                                >
                                  {selected && (
                                    <span className="absolute inset-x-0 top-0 h-[3px] bg-[#ffe600] dark:bg-[#00d2ff]" />
                                  )}
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="truncate text-[13px] font-semibold">{p.name}</span>
                                    {selected && (
                                      <Check size={13} className="shrink-0 text-[#ffe600] dark:text-[#00d2ff]" />
                                    )}
                                  </div>
                                  <div
                                    className={`flex flex-col gap-0.5 text-[11.5px] leading-snug ${
                                      selected ? "opacity-85" : "text-muted-foreground"
                                    }`}
                                  >
                                    <span>{p.short}</span>
                                    <span className="font-mono text-[10.5px] opacity-75">{p.meta}</span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </PopoverContent>
                      </Popover>
                    )}

                    <Separator className="mt-3" />

                    <div className="flex h-10 items-center justify-between">
                      <span className="text-[13px] text-muted-foreground">文件写入</span>
                      <Switch
                        checked={Boolean(state.permissions.ALLOW_WRITES)}
                        onCheckedChange={(checked) => toggleSinglePerm("ALLOW_WRITES", checked)}
                      />
                    </div>
                    <Separator />

                    <div className="flex h-10 items-center justify-between">
                      <span className="text-[13px] text-muted-foreground">命令执行</span>
                      <Switch
                        checked={Boolean(state.permissions.ALLOW_SHELL)}
                        onCheckedChange={(checked) => toggleSinglePerm("ALLOW_SHELL", checked)}
                      />
                    </div>
                    <Separator />

                    <div className="flex h-10 items-center justify-between">
                      <span className="text-[13px] text-muted-foreground">截屏与键鼠</span>
                      <Switch
                        checked={Boolean(state.permissions.ALLOW_SCREENSHOT || state.permissions[uiKey])}
                        onCheckedChange={(checked) => toggleScreenGui(checked)}
                      />
                    </div>
                    <Separator />

                    <div className="flex h-10 items-center justify-between">
                      <span className="text-[13px] text-muted-foreground">每次换新密钥</span>
                      <Switch
                        checked={Boolean(state.settings.rotateKeyEachSession)}
                        onCheckedChange={(checked) => updateSetting({ rotateKeyEachSession: checked })}
                      />
                    </div>
                    {!state.settings.rotateKeyEachSession && (
                      <div className="flex items-center gap-1.5 pb-2.5">
                        <div className="relative flex-1">
                          <Input
                            type={showKeyInput ? "text" : "password"}
                            className="h-7 w-full pr-7 font-mono text-[11.5px]"
                            placeholder="自定义密钥 (≥8位)"
                            value={secretDraft}
                            onChange={(e) => setSecretDraft(e.target.value)}
                            onBlur={commitSecretDraft}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.currentTarget.blur();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                            aria-label={showKeyInput ? "隐藏密钥" : "显示明文密钥"}
                            onClick={() => setShowKeyInput((v) => !v)}
                          >
                            {showKeyInput ? <Eye size={13} strokeWidth={1.8} /> : <EyeOff size={13} strokeWidth={1.8} />}
                          </button>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="h-7 shrink-0"
                          onClick={async () => {
                            const ok = await updateSetting({ randomizeSecretKey: true });
                            if (ok) pushToast("已随机生成新密钥");
                          }}
                        >
                          随机
                        </Button>
                      </div>
                    )}
                    <Separator />

                    <button
                      type="button"
                      className="flex h-10 w-full cursor-pointer items-center justify-between text-left transition-colors hover:text-foreground"
                      onClick={() => setView("dirs")}
                    >
                      <span className="text-[13px] text-muted-foreground">授权目录</span>
                      <span className="inline-flex items-center gap-1 font-mono text-xs text-foreground">
                        {state.allowedRoots.length} DIR
                        <ChevronRight size={14} strokeWidth={1.7} />
                      </span>
                    </button>
                    <Separator />

                    <button
                      type="button"
                      className="flex h-10 w-full cursor-pointer items-center justify-between text-left transition-colors hover:text-foreground"
                      onClick={() => setView("guide")}
                    >
                      <span className="text-[13px] text-muted-foreground">连接引导</span>
                      <span className="inline-flex items-center gap-1 font-mono text-xs text-foreground">
                        {guideRuleCount > 0 ? `${guideRuleCount} RULES` : "EDIT"}
                        <ChevronRight size={14} strokeWidth={1.7} />
                      </span>
                    </button>
                  </div>
                </div>
              </motion.section>
            )}

            {view === "perms" && (
              <motion.section
                key="perms"
                className="flex h-full flex-col gap-4 overflow-y-auto p-6"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14 }}
              >
                <div className="flex items-baseline justify-between border-b border-border pb-2">
                  <h2 className="text-[15px] font-semibold">默认与实时权限</h2>
                  <span className="font-mono text-[10px] text-muted-foreground">[ 02 // PERMISSIONS ]</span>
                </div>
                <div className="hg-panel flex flex-col divide-y divide-border px-4">
                  {permDefs.map((d) => (
                    <div key={d.key} className="flex h-12 items-center justify-between">
                      <div className="flex items-baseline gap-2.5">
                        <span className="text-[13px] text-foreground">{d.title}</span>
                        <span className="font-mono text-[10px] text-muted-foreground">{d.code}</span>
                      </div>
                      <Switch
                        checked={Boolean(state.permissions[d.key])}
                        onCheckedChange={(checked) => toggleSinglePerm(d.key, checked)}
                      />
                    </div>
                  ))}
                </div>
              </motion.section>
            )}

            {view === "dirs" && (
              <motion.section
                key="dirs"
                className="flex h-full flex-col gap-4 overflow-y-auto p-6"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14 }}
              >
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <div className="flex items-baseline gap-2.5">
                    <h2 className="text-[15px] font-semibold">授权访问目录</h2>
                    <span className="font-mono text-[10px] text-muted-foreground">[ 03 // ROOTS ]</span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const picked = await api.invoke("pickDirectory");
                      if (picked.canceled || !picked.path) return;
                      const next = await api.invoke("updateAllowedRoots", {
                        roots: [...state.allowedRoots, picked.path],
                      });
                      setState(next);
                    }}
                  >
                    + 添加目录
                  </Button>
                </div>
                <div className="hg-panel flex flex-col divide-y divide-border px-4">
                  {state.allowedRoots.map((dir) => (
                    <div key={dir} className="flex h-12 items-center justify-between gap-3">
                      <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={dir}>
                        {dir}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => api.invoke("openPath", { path: dir })}
                        >
                          打开
                        </Button>
                        {state.allowedRoots.length > 1 && (
                          <Button
                            type="button"
                            variant="destructive"
                            size="xs"
                            onClick={async () => {
                              const next = await api.invoke("updateAllowedRoots", {
                                roots: state.allowedRoots.filter((r) => r !== dir),
                              });
                              setState(next);
                            }}
                          >
                            移除
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </motion.section>
            )}

            {view === "guide" && (
              <motion.section
                key="guide"
                className="flex h-full flex-col gap-3 p-6"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14 }}
              >
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <div className="flex items-baseline gap-2.5">
                    <h2 className="text-[15px] font-semibold">连接首步引导</h2>
                    <span className="font-mono text-[10px] text-muted-foreground">[ 04 // GUIDE.MD ]</span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    className="hg-accent-chip border border-foreground/20 font-semibold hover:opacity-90"
                    onClick={async () => {
                      const nextName = deviceNameDraft.trim();
                      if (nextName !== (state.settings.deviceName || "")) {
                        await updateSetting({ deviceName: nextName });
                      }
                      await api.invoke("saveGuide", { content: guideText });
                      pushToast("配置已保存");
                    }}
                  >
                    保存配置
                  </Button>
                </div>

                <div className="hg-panel flex items-center justify-between gap-3 px-3 py-2">
                  <span className="shrink-0 font-mono text-[11px] font-medium text-muted-foreground">
                    设备名称
                  </span>
                  <Input
                    type="text"
                    className="h-7 max-w-[360px] flex-1 font-mono text-xs"
                    placeholder={`留空默认：${state.settings.defaultDeviceName || "Local Control"}`}
                    value={deviceNameDraft}
                    onChange={(e) => setDeviceNameDraft(e.target.value)}
                    onBlur={() => {
                      const nextName = deviceNameDraft.trim();
                      if (nextName !== (state.settings.deviceName || "")) {
                        void updateSetting({ deviceName: nextName });
                        pushToast(nextName ? "设备名称已更新" : "已恢复默认主机名");
                      }
                    }}
                  />
                </div>

                {discoveredSources.length > 0 && (
                  <div className="hg-panel flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className="font-mono text-[11px] font-medium text-muted-foreground">SKILLS 发现</span>
                    <Select value={selectedSourceId} onValueChange={setSelectedSourceId}>
                      <SelectTrigger size="sm" className="h-7 w-[170px] rounded-[2px] bg-card text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="rounded-[2px]">
                        <SelectItem value="all">全部来源 ({discoveredSources.length})</SelectItem>
                        {discoveredSources.map((src) => (
                          <SelectItem key={src.id} value={src.id}>
                            {src.label} ({src.skillCount})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        const targets =
                          selectedSourceId === "all"
                            ? discoveredSources
                            : discoveredSources.filter((s) => s.id === selectedSourceId);
                        const lines = targets.map(
                          (s) => `- 本机已发现 ${s.label} Skills (${s.skillCount} 个): ${s.path}`
                        );
                        setGuideText((prev) => {
                          const existing = prev.trim();
                          const toAdd = lines.filter((l) => !existing.includes(l));
                          if (toAdd.length === 0) return prev;
                          return existing ? `${existing}\n${toAdd.join("\n")}` : toAdd.join("\n");
                        });
                        pushToast("已追加到引导词，记得点保存");
                      }}
                    >
                      写入引导
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={async () => {
                        const targets =
                          selectedSourceId === "all"
                            ? discoveredSources
                            : discoveredSources.filter((s) => s.id === selectedSourceId);
                        const merged = Array.from(new Set([...state.allowedRoots, ...targets.map((s) => s.path)]));
                        const next = await api.invoke("updateAllowedRoots", { roots: merged });
                        setState(next);
                        pushToast("已加入授权目录");
                      }}
                    >
                      加入授权目录
                    </Button>
                  </div>
                )}

                <Textarea
                  className="hg-panel min-h-0 flex-1 resize-none font-mono text-xs leading-relaxed"
                  spellCheck={false}
                  value={guideText}
                  onChange={(e) => setGuideText(e.target.value)}
                  placeholder="每行一条连接后自动下发给模型的引导规则"
                />

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 font-mono text-[10px] text-muted-foreground">QUICK</span>
                  {GUIDE_QUICK_CHIPS.map((chip) => (
                    <Button
                      key={chip.label}
                      type="button"
                      variant="outline"
                      size="xs"
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        setGuideText((prev) => {
                          const trimmed = prev.trim();
                          if (trimmed.includes(chip.text)) return prev;
                          return trimmed ? `${trimmed}\n${chip.text}` : chip.text;
                        });
                      }}
                    >
                      {chip.label}
                    </Button>
                  ))}
                </div>
              </motion.section>
            )}

            {view === "logs" && (
              <motion.section
                key="logs"
                className="flex h-full flex-col gap-3 p-6"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14 }}
              >
                <div className="flex items-center gap-2">
                  <div className="inline-flex border border-border bg-card p-0.5">
                    {[
                      { id: "audit", label: "调用" },
                      { id: "tunnel", label: "隧道" },
                      { id: "backend", label: "服务" },
                    ].map((s) => (
                      <Button
                        key={s.id}
                        type="button"
                        variant={logSource === s.id ? "default" : "ghost"}
                        size="xs"
                        onClick={() => setLogSource(s.id)}
                      >
                        {s.label}
                      </Button>
                    ))}
                  </div>
                  <Input
                    type="search"
                    className="h-7 max-w-[180px] text-xs"
                    placeholder="筛选日志"
                    value={logKeyword}
                    onChange={(e) => setLogKeyword(e.target.value)}
                  />
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={async () => {
                        await api.invoke("copyText", {
                          text: filteredLogs.map((r) => r.raw || r.message).join("\n"),
                        });
                        pushToast("已复制日志");
                      }}
                    >
                      复制
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={async () => {
                        await api.invoke("clearLogs", { source: logSource });
                        await loadLogs(logSource);
                        pushToast("已清空");
                      }}
                    >
                      清空
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => api.invoke("openPath", { which: logSource === "audit" ? "audit" : "logs" })}
                    >
                      目录
                    </Button>
                  </div>
                </div>

                <div className="hg-panel relative flex min-h-0 flex-1 flex-col overflow-hidden">
                  {!followTail && (
                    <div className="absolute right-3 bottom-3 z-10 flex items-center gap-2 border border-border bg-popover px-3 py-1 text-xs shadow-sm">
                      <span className="text-muted-foreground">已暂停贴底</span>
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        className="h-auto p-0"
                        onClick={() => {
                          setFollowTail(true);
                          if (logBodyRef.current) {
                            logBodyRef.current.scrollTop = logBodyRef.current.scrollHeight;
                          }
                        }}
                      >
                        最新
                      </Button>
                    </div>
                  )}
                  <div
                    ref={logBodyRef}
                    className="flex-1 overflow-y-auto p-3 font-mono text-xs leading-relaxed select-text"
                    onScroll={(e) => {
                      const el = e.currentTarget;
                      setFollowTail(el.scrollHeight - el.scrollTop - el.clientHeight <= 24);
                    }}
                  >
                    {filteredLogs.length === 0 ? (
                      <div className="text-muted-foreground">--:--:-- NO_RECORDS</div>
                    ) : (
                      filteredLogs.map((r) => (
                        <div key={r.id} className="break-all py-0.5">
                          {r.time && <span className="mr-2 text-muted-foreground">{formatShortTime(r.time)}</span>}
                          <span
                            className={`mr-2 font-semibold ${
                              r.level === "error" ? "text-destructive" : "text-emerald-600 dark:text-[#00d2ff]"
                            }`}
                          >
                            {(r.level || "info").toUpperCase()}
                          </span>
                          <span>{r.message}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </motion.section>
            )}

            {view === "settings" && (
              <motion.section
                key="settings"
                className="flex h-full flex-col gap-4 overflow-y-auto p-6"
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.14 }}
              >
                <div className="flex items-baseline justify-between border-b border-border pb-2">
                  <h2 className="text-[15px] font-semibold">系统设置</h2>
                  <span className="font-mono text-[10px] text-muted-foreground">[ SYS // CONFIG ]</span>
                </div>
                <div className="hg-panel flex flex-col divide-y divide-border px-4">
                  <div className="flex flex-col gap-2 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-baseline gap-2">
                        <span className="text-[13px] text-foreground">应用版本</span>
                        <span className="font-mono text-xs text-muted-foreground">
                          v{state.updateInfo?.currentVersion || "0.2.0"}
                        </span>
                        {state.updateInfo?.hasUpdate && (
                          <span className="hg-accent-chip px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                            NEW v{state.updateInfo.latestVersion}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="gap-1 text-muted-foreground hover:text-foreground"
                          title="打开 GitHub 仓库"
                          onClick={() =>
                            api.invoke("openExternalUrl", {
                              url: "https://github.com/ssesweb/chatgpt-local-control-mcp",
                            })
                          }
                        >
                          <span>GitHub</span>
                          <ArrowUpRight size={12} strokeWidth={2} />
                        </Button>
                        {state.updateInfo?.hasUpdate && (
                          <Button
                            type="button"
                            size="xs"
                            className="hg-accent-chip border border-foreground/20 font-semibold hover:opacity-90"
                            onClick={() =>
                              api.invoke("openExternalUrl", {
                                url: state.updateInfo.downloadUrl || state.updateInfo.releasePage,
                              })
                            }
                          >
                            下载新版
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={Boolean(state.updateInfo?.checking)}
                          onClick={async () => {
                            const info = await api.invoke("checkUpdates");
                            if (info?.error) {
                              pushToast(info.error, true);
                            } else if (info?.hasUpdate) {
                              pushToast(`发现新版本 v${info.latestVersion}`);
                            } else {
                              pushToast("当前已是最新版本");
                            }
                          }}
                        >
                          {state.updateInfo?.checking ? "检查中..." : "检查更新"}
                        </Button>
                      </div>
                    </div>
                    {state.updateInfo?.hasUpdate && state.updateInfo.notes?.length > 0 && (
                      <div className="border-l-2 border-foreground/30 pl-2.5 text-xs leading-relaxed text-muted-foreground">
                        {state.updateInfo.notes.map((line, i) => (
                          <div key={i}>- {line}</div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex h-12 items-center justify-between gap-3">
                    <span className="text-[13px] text-foreground">固定连接密钥 (≥8位)</span>
                    <div className="flex items-center gap-1.5">
                      <div className="relative">
                        <Input
                          type={showKeyInput ? "text" : "password"}
                          className="h-7 w-[186px] pr-7 font-mono text-xs"
                          placeholder="输入 8 位以上密钥"
                          value={secretDraft}
                          onChange={(e) => setSecretDraft(e.target.value)}
                          onBlur={commitSecretDraft}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.currentTarget.blur();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                          aria-label={showKeyInput ? "隐藏密钥" : "显示明文密钥"}
                          onClick={() => setShowKeyInput((v) => !v)}
                        >
                          {showKeyInput ? <Eye size={13} strokeWidth={1.8} /> : <EyeOff size={13} strokeWidth={1.8} />}
                        </button>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="h-7 shrink-0"
                        onClick={async () => {
                          const ok = await updateSetting({ randomizeSecretKey: true });
                          if (ok) pushToast("已随机生成新密钥");
                        }}
                      >
                        随机
                      </Button>
                    </div>
                  </div>
                  <div className="flex h-12 items-center justify-between gap-3">
                    <span className="text-[13px] text-foreground">Cloudflare 浏览器授权</span>
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-xs text-muted-foreground">
                        {state.settings.cfAuthAuthorized ? "AUTHORIZED" : "UNAUTH"}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={cfAuthorizing}
                        onClick={async () => {
                          setCfAuthorizing(true);
                          try {
                            await api.invoke("authorizeCloudflare");
                            const next = await api.invoke("getState");
                            setState(next);
                            pushToast("Cloudflare 授权成功");
                          } catch (err) {
                            pushToast(err.message || String(err), true);
                          } finally {
                            setCfAuthorizing(false);
                          }
                        }}
                      >
                        {cfAuthorizing ? "授权中..." : "授权登录"}
                      </Button>
                    </div>
                  </div>
                  <div className="flex h-12 items-center justify-between gap-3">
                    <span className="text-[13px] text-foreground">Cloudflare 绑定域名</span>
                    <Input
                      type="text"
                      className="h-7 w-[220px] font-mono text-xs"
                      placeholder="mcp.你的域名.com"
                      value={cfHostDraft}
                      onChange={(e) => setCfHostDraft(e.target.value)}
                      onBlur={() => {
                        if (cfHostDraft.trim() !== (state.settings.cfAuthHostname || "")) {
                          void updateSetting({ cfAuthHostname: cfHostDraft.trim() });
                          pushToast("绑定域名已保存");
                        }
                      }}
                    />
                  </div>
                  <div className="flex h-12 items-center justify-between">
                    <span className="text-[13px] text-foreground">登录系统时开机自启</span>
                    <Switch
                      checked={Boolean(state.settings.launchAtStartup)}
                      onCheckedChange={(checked) => updateSetting({ launchAtStartup: checked })}
                    />
                  </div>
                  <div className="flex h-12 items-center justify-between">
                    <span className="text-[13px] text-foreground">启动时静默驻留托盘</span>
                    <Switch
                      checked={Boolean(state.settings.silentStartup)}
                      onCheckedChange={(checked) => updateSetting({ silentStartup: checked })}
                    />
                  </div>
                  <div className="flex h-12 items-center justify-between">
                    <span className="text-[13px] text-foreground">关闭窗口进入轻量模式</span>
                    <Switch
                      checked={state.settings.lightweightModeOnClose !== false}
                      onCheckedChange={(checked) => updateSetting({ lightweightModeOnClose: checked })}
                    />
                  </div>
                  <div className="flex h-12 items-center justify-between">
                    <span className="text-[13px] text-foreground">终端主题</span>
                    <div className="inline-flex border border-border bg-muted/40 p-0.5">
                      {[
                        { id: "auto", label: "自动" },
                        { id: "light", label: "终末地·浅" },
                        { id: "dark", label: "罗德岛·暗" },
                      ].map((t) => (
                        <Button
                          key={t.id}
                          type="button"
                          variant={state.settings.theme === t.id ? "default" : "ghost"}
                          size="xs"
                          onClick={() => updateSetting({ theme: t.id })}
                        >
                          {t.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="hg-panel flex flex-col divide-y divide-border px-4">
                  <div className="flex h-12 items-center justify-between gap-3">
                    <div className="flex items-baseline gap-2">
                      <span className="text-[13px] font-medium text-foreground">自定义 FRP 隧道</span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {state.settings.frpConfigured ? "READY" : "UNSET"}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={async () => {
                        try {
                          const found = await api.invoke("importLocalFrpcConfig");
                          if (!found?.found) {
                            pushToast("未检测到本机 Frpc-Desktop 配置", true);
                            return;
                          }
                          const nextPatch = {
                            frpServerAddr: found.serverAddr || "",
                            frpServerPort: Number(found.serverPort) || 7000,
                            frpAuthToken: found.authToken || "",
                            frpUser: found.user || "",
                            frpProtocol: found.protocol || "tcp",
                            frpTlsEnable: Boolean(found.tlsEnable),
                          };
                          setFrpDraft((prev) => ({
                            ...prev,
                            frpServerAddr: nextPatch.frpServerAddr,
                            frpServerPort: String(nextPatch.frpServerPort),
                            frpAuthToken: nextPatch.frpAuthToken,
                          }));
                          await updateSetting(nextPatch);
                          pushToast("已导入本机 Frpc 服务端配置");
                        } catch (err) {
                          pushToast(err.message || String(err), true);
                        }
                      }}
                    >
                      导入本机 Frpc
                    </Button>
                  </div>
                  <div className="flex h-12 items-center justify-between gap-3">
                    <span className="text-[13px] text-foreground">FRP 服务器与端口</span>
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="text"
                        className="h-7 w-[166px] font-mono text-xs"
                        placeholder="frp.example.com"
                        value={frpDraft.frpServerAddr}
                        onChange={(e) => setFrpDraft((p) => ({ ...p, frpServerAddr: e.target.value }))}
                        onBlur={() => {
                          const v = frpDraft.frpServerAddr.trim();
                          if (v !== (state.settings.frpServerAddr || "")) {
                            void updateSetting({ frpServerAddr: v });
                            pushToast("FRP 服务器地址已保存");
                          }
                        }}
                      />
                      <Input
                        type="text"
                        className="h-7 w-[68px] font-mono text-xs"
                        placeholder="7000"
                        value={frpDraft.frpServerPort}
                        onChange={(e) => setFrpDraft((p) => ({ ...p, frpServerPort: e.target.value }))}
                        onBlur={() => {
                          const n = parseInt(frpDraft.frpServerPort, 10) || 7000;
                          if (n !== (state.settings.frpServerPort || 7000)) {
                            void updateSetting({ frpServerPort: n });
                            pushToast("FRP 端口已保存");
                          }
                        }}
                      />
                    </div>
                  </div>
                  <div className="flex h-12 items-center justify-between gap-3">
                    <span className="text-[13px] text-foreground">FRP 鉴权 Token</span>
                    <div className="relative flex items-center">
                      <Input
                        type={showFrpToken ? "text" : "password"}
                        className="h-7 w-[240px] pr-7 font-mono text-xs"
                        placeholder="留空表示无 Token"
                        value={frpDraft.frpAuthToken}
                        onChange={(e) => setFrpDraft((p) => ({ ...p, frpAuthToken: e.target.value }))}
                        onBlur={() => {
                          const v = frpDraft.frpAuthToken.trim();
                          if (v !== (state.settings.frpAuthToken || "")) {
                            void updateSetting({ frpAuthToken: v });
                            pushToast("FRP Token 已保存");
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                        aria-label={showFrpToken ? "隐藏 Token" : "显示 Token"}
                        onClick={() => setShowFrpToken((v) => !v)}
                      >
                        {showFrpToken ? <Eye size={13} strokeWidth={1.8} /> : <EyeOff size={13} strokeWidth={1.8} />}
                      </button>
                    </div>
                  </div>
                  <div className="flex h-12 items-center justify-between gap-3">
                    <span className="text-[13px] text-foreground">代理模式与映射</span>
                    <div className="flex items-center gap-1.5">
                      <div className="inline-flex border border-border bg-muted/40 p-0.5">
                        {[
                          { id: "http", label: "HTTP" },
                          { id: "tcp", label: "TCP" },
                        ].map((m) => (
                          <Button
                            key={m.id}
                            type="button"
                            variant={frpDraft.frpProxyType === m.id ? "default" : "ghost"}
                            size="xs"
                            onClick={() => {
                              setFrpDraft((p) => ({ ...p, frpProxyType: m.id }));
                              void updateSetting({ frpProxyType: m.id });
                            }}
                          >
                            {m.label}
                          </Button>
                        ))}
                      </div>
                      {frpDraft.frpProxyType === "tcp" ? (
                        <Input
                          type="text"
                          className="h-7 w-[144px] font-mono text-xs"
                          placeholder="远端端口 如 18787"
                          value={frpDraft.frpRemotePort}
                          onChange={(e) => setFrpDraft((p) => ({ ...p, frpRemotePort: e.target.value }))}
                          onBlur={() => {
                            const v = frpDraft.frpRemotePort.trim();
                            if (v !== (state.settings.frpRemotePort || "")) {
                              void updateSetting({ frpRemotePort: v });
                              pushToast("FRP 远端端口已保存");
                            }
                          }}
                        />
                      ) : (
                        <Input
                          type="text"
                          className="h-7 w-[144px] font-mono text-xs"
                          placeholder="绑定域名或子域"
                          value={frpDraft.frpCustomDomain}
                          onChange={(e) => setFrpDraft((p) => ({ ...p, frpCustomDomain: e.target.value }))}
                          onBlur={() => {
                            const v = frpDraft.frpCustomDomain.trim();
                            if (v !== (state.settings.frpCustomDomain || "")) {
                              void updateSetting({ frpCustomDomain: v });
                              pushToast("FRP 代理域名已保存");
                            }
                          }}
                        />
                      )}
                    </div>
                  </div>
                  <div className="flex h-12 items-center justify-between gap-3">
                    <span className="text-[13px] text-foreground">公网 HTTPS 地址</span>
                    <Input
                      type="text"
                      className="h-7 w-[240px] font-mono text-xs"
                      placeholder="https://mcp.example.com"
                      value={frpDraft.frpPublicUrl}
                      onChange={(e) => setFrpDraft((p) => ({ ...p, frpPublicUrl: e.target.value }))}
                      onBlur={() => {
                        const v = frpDraft.frpPublicUrl.trim();
                        if (v !== (state.settings.frpPublicUrl || "")) {
                          void updateSetting({ frpPublicUrl: v });
                          pushToast("公网访问地址已保存");
                        }
                      }}
                    />
                  </div>
                </div>
              </motion.section>
            )}
          </AnimatePresence>

          <div className="pointer-events-none absolute right-4 bottom-2.5 z-10 flex items-center gap-3 font-mono text-[10px] tracking-wider text-muted-foreground/75">
            <span ref={coordRef}>X:000  Y:000</span>
            <span>// MCP.LOCAL</span>
          </div>
        </main>
      </div>

      <div className="pointer-events-none fixed right-4 bottom-8 z-50 flex flex-col items-end gap-2" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              className={`border px-3 py-1.5 font-mono text-xs font-medium shadow-[3px_3px_0_rgba(0,0,0,0.18)] ${
                t.isError
                  ? "border-destructive bg-destructive text-white"
                  : "border-foreground/30 bg-foreground text-background dark:border-[#00d2ff]/60 dark:bg-[#121820] dark:text-[#00d2ff]"
              }`}
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 10 }}
              transition={{ duration: 0.14 }}
            >
              {t.message}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
