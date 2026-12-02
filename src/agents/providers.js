import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { sanitizeSensitiveText } from "./store.js";

const execFileAsync = promisify(execFile);
const PLATFORM = os.platform();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_FIND_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function isUuid(value) {
  return UUID_RE.test(String(value ?? "").trim());
}

export function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export async function killProcessTree(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  if (!isPidAlive(pid)) return false;
  try {
    if (PLATFORM === "win32") {
      await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        timeout: 5000,
        windowsHide: true,
      }).catch(() => {});
      return !isPidAlive(pid);
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      process.kill(pid, "SIGTERM");
    }
    await new Promise((r) => setTimeout(r, 300));
    if (isPidAlive(pid)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        process.kill(pid, "SIGKILL");
      }
    }
    return !isPidAlive(pid);
  } catch {
    return !isPidAlive(pid);
  }
}

function commonBinDirs() {
  const home = os.homedir();
  const pathDirs = String(process.env.PATH || "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);

  const extra =
    PLATFORM === "win32"
      ? [
          path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Programs", "antigravity", "resources", "bin"),
          path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Programs", "antigravity", "bin"),
          path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "npm"),
          path.join(home, ".local", "bin"),
          path.join(home, ".codex", "bin"),
        ]
      : [
          "/opt/homebrew/bin",
          "/usr/local/bin",
          path.join(home, ".local", "bin"),
          path.join(home, ".npm-global", "bin"),
          "/Applications/Antigravity.app/Contents/Resources/bin",
          "/Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin",
        ];

  return Array.from(new Set([...pathDirs, ...extra]));
}

function findExecutable(baseNames, extraCandidates = []) {
  for (const cand of extraCandidates) {
    if (cand && existsSync(cand)) return cand;
  }
  const exts = PLATFORM === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const dirs = commonBinDirs();
  for (const dir of dirs) {
    for (const base of baseNames) {
      for (const ext of exts) {
        const full = path.join(dir, base.endsWith(ext) ? base : `${base}${ext}`);
        if (existsSync(full)) return full;
      }
    }
  }
  return "";
}

function resolveAntigravityDaemonDir() {
  return path.join(os.homedir(), ".gemini", "antigravity", "daemon");
}

function resolveAntigravityBrainDir() {
  return path.join(os.homedir(), ".gemini", "antigravity", "brain");
}

function findActiveAntigravityHub() {
  const daemonDir = resolveAntigravityDaemonDir();
  if (!existsSync(daemonDir)) return null;
  let files = [];
  try {
    files = readdirSync(daemonDir)
      .filter((name) => /^hub_.*\.json$/i.test(name))
      .map((name) => {
        const full = path.join(daemonDir, name);
        return { full, mtimeMs: statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return null;
  }

  for (const item of files) {
    try {
      const data = JSON.parse(readFileSync(item.full, "utf8"));
      const pid = Number(data?.pid);
      const httpPort = Number(data?.httpPort);
      const csrfToken = String(data?.csrfToken || "");
      if (isPidAlive(pid) && httpPort > 0 && csrfToken) {
        return { pid, httpPort, csrfToken };
      }
    } catch {
      continue;
    }
  }
  return null;
}

function readTranscriptTail(conversationId, maxLines = 12) {
  const brainDir = resolveAntigravityBrainDir();
  const compactPath = path.join(brainDir, conversationId, ".system_generated", "logs", "transcript.jsonl");
  const fullPath = path.join(brainDir, conversationId, ".system_generated", "logs", "transcript_full.jsonl");
  const target = existsSync(compactPath) ? compactPath : existsSync(fullPath) ? fullPath : "";
  if (!target) return { entries: [], mtimeMs: 0 };

  try {
    const st = statSync(target);
    const raw = readFileSync(target, "utf8");
    const lines = raw.split(/\r?\n/).filter(Boolean).slice(-maxLines);
    const entries = [];
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line));
      } catch {
        continue;
      }
    }
    return { entries, mtimeMs: st.mtimeMs };
  } catch {
    return { entries: [], mtimeMs: 0 };
  }
}

function inferAntigravityState(entries, mtimeMs) {
  if (!entries.length) {
    return { status: "working", summary: "", inputRequests: null };
  }
  const last = entries[entries.length - 1];
  const ageMs = Date.now() - mtimeMs;
  const lastPlanner = [...entries].reverse().find((e) => e.type === "PLANNER_RESPONSE");
  const contentPreview = sanitizeSensitiveText(lastPlanner?.content || last?.content || "").trim();

  if (last.type === "PLANNER_RESPONSE") {
    const toolCalls = Array.isArray(last.tool_calls) ? last.tool_calls : [];
    const askCall = toolCalls.find((tc) => tc?.name === "ask_question");
    if (askCall) {
      return {
        status: "input_required",
        summary: contentPreview.slice(0, 600) || "Waiting for user input via ask_question.",
        inputRequests: {
          ask_question: {
            kind: "question",
            prompt: contentPreview.slice(0, 600) || "Agent requested user input.",
          },
        },
      };
    }
    if (toolCalls.length === 0 && last.status === "DONE") {
      return {
        status: "completed",
        summary: contentPreview.slice(0, 2000),
        inputRequests: null,
      };
    }
  }

  if (ageMs > 180_000 && lastPlanner && (!Array.isArray(lastPlanner.tool_calls) || lastPlanner.tool_calls.length === 0)) {
    return {
      status: "completed",
      summary: contentPreview.slice(0, 2000),
      inputRequests: null,
    };
  }

  return {
    status: "working",
    summary: contentPreview.slice(0, 600) || `Last step: ${last.type || "running"}`,
    inputRequests: null,
  };
}

function createAntigravityAdapter() {
  const findLsExe = () => {
    const home = os.homedir();
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const extras =
      PLATFORM === "win32"
        ? [path.join(localAppData, "Programs", "antigravity", "resources", "bin", "language_server.exe")]
        : [
            "/Applications/Antigravity.app/Contents/Resources/bin/language_server",
            "/Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin/language_server",
          ];
    return findExecutable(["language_server"], extras);
  };

  const findAgyCli = () => findExecutable(["agy"]);

  const runAgentApi = async (args, timeoutMs = 20_000) => {
    const lsExe = findLsExe();
    if (!lsExe) {
      throw new Error("Antigravity language_server binary not found on this machine.");
    }
    const hub = findActiveAntigravityHub();
    if (!hub) {
      throw new Error("Antigravity is not running (no active daemon hub found).");
    }
    const env = {
      ...process.env,
      ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${hub.httpPort}`,
      ANTIGRAVITY_CSRF_TOKEN: hub.csrfToken,
    };
    const { stdout, stderr } = await execFileAsync(lsExe, ["agentapi", ...args], {
      env,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return {
      stdout: sanitizeSensitiveText(stdout || ""),
      stderr: sanitizeSensitiveText(stderr || ""),
    };
  };

  return {
    name: "antigravity",
    supportsPush: true,

    probe() {
      const lsExe = findLsExe();
      const agyCli = findAgyCli();
      const hub = lsExe ? findActiveAntigravityHub() : null;
      return {
        engine: "antigravity",
        available: Boolean(lsExe && hub),
        installed: Boolean(lsExe || agyCli),
        running: Boolean(hub),
        supportsPush: Boolean(lsExe && hub),
        hasAgyCli: Boolean(agyCli),
        detail: !lsExe
          ? "Antigravity not installed"
          : !hub
          ? "Antigravity installed but daemon not running"
          : "Active Antigravity daemon ready (agentapi)",
      };
    },

    listSessions({ limit = 10 } = {}) {
      const brainDir = resolveAntigravityBrainDir();
      if (!existsSync(brainDir)) return [];
      const hubActive = Boolean(findLsExe() && findActiveAntigravityHub());
      let dirs = [];
      try {
        dirs = readdirSync(brainDir)
          .filter((name) => isUuid(name))
          .map((name) => {
            const full = path.join(brainDir, name);
            const st = statSync(full);
            return { id: name, full, mtimeMs: st.mtimeMs, isDir: st.isDirectory() };
          })
          .filter((d) => d.isDir)
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, Math.max(1, Math.min(Number(limit) || 10, 30)));
      } catch {
        return [];
      }

      return dirs.map((d) => {
        const { entries, mtimeMs } = readTranscriptTail(d.id, 8);
        const inferred = inferAntigravityState(entries, mtimeMs || d.mtimeMs);
        const busyState = inferred.status === "working" ? "busy" : inferred.status === "input_required" ? "waiting" : "idle";
        return {
          agentId: `ag:${d.id.slice(0, 8)}`,
          sessionId: d.id,
          engine: "antigravity",
          status: busyState,
          supportsPush: hubActive,
          updatedAt: new Date(mtimeMs || d.mtimeMs).toISOString(),
          preview: inferred.summary.slice(0, 140),
        };
      });
    },

    async dispatch({ prompt, title = "MCP Agent Task", model = "", profile = "" }) {
      const args = ["new-conversation", `--title=${title || "MCP Agent Task"}`];
      if (model) args.push(`--model=${model}`);
      if (profile) args.push(`--profile=${profile}`);
      args.push(prompt);
      const { stdout, stderr } = await runAgentApi(args, 25_000);
      const combined = `${stdout}\n${stderr}`.trim();
      const match = combined.match(UUID_FIND_RE);
      const sessionId = match ? match[0] : "";
      if (!sessionId) {
        throw new Error(`Antigravity new-conversation did not return a conversation ID: ${combined.slice(0, 240)}`);
      }
      return {
        sessionId,
        status: "working",
        statusMessage: `Antigravity conversation started (${sessionId.slice(0, 8)})`,
        remoteStopSupported: false,
        initialOutput: combined,
      };
    },

    async inspect(task) {
      if (!task.sessionId) {
        return { status: task.status, statusMessage: task.statusMessage };
      }
      let metadataText = "";
      try {
        const { stdout } = await runAgentApi(["get-conversation-metadata", task.sessionId], 10_000);
        metadataText = stdout.trim();
      } catch {
        // Fallback purely to transcript if metadata call fails transiently.
      }
      const { entries, mtimeMs } = readTranscriptTail(task.sessionId, 16);
      const inferred = inferAntigravityState(entries, mtimeMs);

      const runningHint = /"running"\s*:\s*true|STATUS_RUNNING|in_progress/i.test(metadataText);
      let status = inferred.status;
      if (runningHint && status === "completed") {
        status = "working";
      }

      if (status === "completed") {
        return {
          status: "completed",
          statusMessage: "Antigravity turn completed",
          result: {
            summary: inferred.summary,
            sessionId: task.sessionId,
          },
        };
      }
      if (status === "input_required") {
        return {
          status: "input_required",
          statusMessage: inferred.summary.slice(0, 200) || "Waiting for user input",
          inputRequests: inferred.inputRequests,
        };
      }
      return {
        status: "working",
        statusMessage: inferred.summary.slice(0, 200) || "Antigravity conversation is running",
      };
    },

    async pushMessage({ targetId, title = "External Notification", message }) {
      const { stdout, stderr } = await runAgentApi(
        ["send-message", `--title=${title || "External Notification"}`, targetId, message],
        20_000
      );
      return {
        delivered: true,
        output: `${stdout}\n${stderr}`.trim().slice(0, 400),
      };
    },

    async cancel(task, reason = "") {
      if (task.sessionId && reason) {
        await runAgentApi(
          ["send-message", "--title=Task Cancelled", task.sessionId, `[Cancelled] ${reason}`],
          10_000
        ).catch(() => {});
      }
      return {
        processKilled: false,
        remoteStopSupported: false,
      };
    },
  };
}

function spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine, onDone }) {
  const needsShell = PLATFORM === "win32" && /\.(cmd|bat)$/i.test(bin);
  const child = spawn(bin, args, {
    cwd,
    shell: needsShell,
    detached: PLATFORM !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, FORCE_COLOR: "0" },
  });

  store.updateTask(taskId, { pid: child.pid || null, status: "working" });

  let stdoutBuf = "";
  let stderrTail = "";
  const state = { sessionId: "", finalMessage: "" };

  const handleChunk = (isErr, chunk) => {
    const text = chunk.toString("utf8");
    store.appendTaskOutput(taskId, text);
    if (isErr) {
      stderrTail = `${stderrTail}${text}`.slice(-2000);
      return;
    }
    stdoutBuf += text;
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? "";
    for (const line of lines) {
      if (parseLine) parseLine(line, state);
    }
    if (state.sessionId) {
      const cur = store.getTask(taskId);
      if (cur && !cur.sessionId) {
        store.updateTask(taskId, { sessionId: state.sessionId });
      }
    }
  };

  child.stdout?.on("data", (c) => handleChunk(false, c));
  child.stderr?.on("data", (c) => handleChunk(true, c));

  child.once("error", (err) => {
    store.updateTask(taskId, {
      status: "failed",
      statusMessage: err.message,
      error: { code: -32000, message: err.message },
      pid: null,
    });
  });

  child.once("exit", (code) => {
    if (stdoutBuf.trim() && parseLine) {
      parseLine(stdoutBuf.trim(), state);
    }
    const latest = store.getTask(taskId);
    if (!latest || latest.status === "cancelled") {
      return;
    }
    if (code === 0) {
      const out = store.readTaskOutput(taskId, { maxChars: 4000 });
      const summary = (state.finalMessage || out.text || "").trim().slice(-2000);
      store.updateTask(taskId, {
        status: "completed",
        statusMessage: "CLI agent completed",
        sessionId: state.sessionId || latest.sessionId,
        pid: null,
        result: {
          summary,
          exitCode: 0,
          sessionId: state.sessionId || latest.sessionId || undefined,
        },
      });
    } else {
      const errMsg = sanitizeSensitiveText(stderrTail.trim() || `CLI exited with code ${code ?? 1}`).slice(0, 600);
      store.updateTask(taskId, {
        status: "failed",
        statusMessage: errMsg,
        sessionId: state.sessionId || latest.sessionId,
        pid: null,
        error: { code: -32000, message: errMsg, data: { exitCode: code ?? 1 } },
      });
    }
    if (onDone) onDone(code);
  });

  return child;
}

function createCodexAdapter() {
  const findBin = () => findExecutable(["codex"]);
  const parseCodexLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      if (obj.thread_id) state.sessionId = String(obj.thread_id);
      if (obj.item?.type === "agent_message" && obj.item?.text) {
        state.finalMessage = String(obj.item.text);
      } else if (typeof obj.message === "string") {
        state.finalMessage = obj.message;
      }
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "codex",
    supportsPush: true,
    probe() {
      const bin = findBin();
      return {
        engine: "codex",
        available: Boolean(bin),
        installed: Boolean(bin),
        running: false,
        supportsPush: Boolean(bin),
        detail: bin ? `Codex CLI detected (${path.basename(bin)})` : "Codex CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Codex CLI is not installed on this machine.");
      const args = ["exec", "--json"];
      if (model) args.push("-m", model);
      if (cwd) args.push("-C", cwd);
      args.push(prompt);
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseCodexLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Codex CLI task started",
        remoteStopSupported: true,
      };
    },
    async pushMessage({ targetId, message, cwd, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Codex CLI is not installed on this machine.");
      const args = ["exec", "resume", targetId, "--json", message];
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseCodexLine });
      return { delivered: true, pid: child.pid || null };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "Codex process exited unexpectedly",
          error: { code: -32000, message: "Codex process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

function createClaudeAdapter() {
  const findBin = () => findExecutable(["claude"]);
  const parseClaudeLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      if (obj.session_id) state.sessionId = String(obj.session_id);
      if (obj.type === "result" && typeof obj.result === "string") {
        state.finalMessage = obj.result;
      }
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "claude",
    supportsPush: true,
    probe() {
      const bin = findBin();
      return {
        engine: "claude",
        available: Boolean(bin),
        installed: Boolean(bin),
        running: false,
        supportsPush: Boolean(bin),
        detail: bin ? `Claude Code CLI detected (${path.basename(bin)})` : "Claude Code CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Claude Code CLI is not installed on this machine.");
      const args = ["-p", prompt, "--output-format", "stream-json", "--verbose"];
      if (model) args.push("--model", model);
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseClaudeLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Claude Code CLI task started",
        remoteStopSupported: true,
      };
    },
    async pushMessage({ targetId, message, cwd, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Claude Code CLI is not installed on this machine.");
      const args = ["-p", message, "--resume", targetId, "--output-format", "stream-json", "--verbose"];
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseClaudeLine });
      return { delivered: true, pid: child.pid || null };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "Claude Code process exited unexpectedly",
          error: { code: -32000, message: "Claude Code process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

function createGeminiCliAdapter() {
  const findBin = () => findExecutable(["gemini"]);
  const parseGeminiLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      if (typeof obj.response === "string") state.finalMessage = obj.response;
      if (obj.session_id) state.sessionId = String(obj.session_id);
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "gemini",
    supportsPush: false,
    probe() {
      const bin = findBin();
      return {
        engine: "gemini",
        available: Boolean(bin),
        installed: Boolean(bin),
        running: false,
        supportsPush: false,
        detail: bin ? `Gemini CLI detected (${path.basename(bin)})` : "Gemini CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Gemini CLI is not installed on this machine.");
      const args = ["-p", prompt, "--output-format", "json"];
      if (model) args.push("-m", model);
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseGeminiLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Gemini CLI task started",
        remoteStopSupported: true,
      };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "Gemini CLI process exited unexpectedly",
          error: { code: -32000, message: "Gemini CLI process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

export function createDefaultProviders() {
  const list = [
    createAntigravityAdapter(),
    createCodexAdapter(),
    createClaudeAdapter(),
    createGeminiCliAdapter(),
  ];
  return new Map(list.map((p) => [p.name, p]));
}
