import { AgentStore, DEFAULT_TASK_TTL_MS, TERMINAL_TASK_STATUSES } from "./store.js";
import { createDefaultProviders, isPidAlive, isUuid } from "./providers.js";

const ENGINE_NAMES = new Set(["antigravity", "codex", "claude", "gemini"]);

export class AgentHub {
  constructor({ baseDir, resolveAllowedCwd, defaultCwd, audit, providers } = {}) {
    this.store = new AgentStore(baseDir);
    this.providers = providers || createDefaultProviders();
    this.resolveAllowedCwd = resolveAllowedCwd || (async (p) => p || defaultCwd || process.cwd());
    this.defaultCwd = defaultCwd || process.cwd();
    this.audit = audit || (async () => {});
    this.reconcileStaleTasks();
  }

  reconcileStaleTasks() {
    const working = this.store.listTasks({ limit: 100, status: "working" });
    for (const task of working) {
      if (task.engine !== "antigravity" && task.engine !== "custom" && task.pid && !isPidAlive(task.pid)) {
        this.store.updateTask(task.taskId, {
          status: "failed",
          statusMessage: "Task process no longer running after server restart",
          pid: null,
          error: { code: -32000, message: "Background CLI process terminated while server was offline." },
        });
      }
    }
  }

  _withPiggyback(payload, fromAgent, skipPiggyback = false) {
    if (!fromAgent) return payload;
    this.store.touchAgent(fromAgent);
    if (skipPiggyback) return payload;
    const inbox = this.store.getUnreadSummary(fromAgent);
    if (!inbox) return payload;
    return { ...payload, inboxPiggyback: inbox };
  }

  probeEngines() {
    const out = [];
    for (const provider of this.providers.values()) {
      out.push(provider.probe());
    }
    return out;
  }

  pickAutoEngine() {
    const probes = this.probeEngines();
    const ready = probes.find((p) => p.available);
    return ready ? ready.engine : "";
  }

  async listAgents({ from_agent, engine, include_sessions = true, limit = 12 } = {}) {
    const engines = this.probeEngines();
    const registered = this.store.listRegistered({ engine });
    let discoveredSessions = [];
    if (include_sessions && (!engine || engine === "antigravity")) {
      const ag = this.providers.get("antigravity");
      if (ag?.listSessions) {
        discoveredSessions = ag.listSessions({ limit });
      }
    }
    const recentTasks = this.store.listTasks({ limit: Math.min(limit, 20) }).map((t) => ({
      taskId: t.taskId,
      status: t.status,
      engine: t.engine,
      targetAgent: t.targetAgent || undefined,
      sessionId: t.sessionId || undefined,
      title: t.title || undefined,
      lastUpdatedAt: t.lastUpdatedAt,
    }));

    return this._withPiggyback(
      {
        ok: true,
        engines,
        registered,
        discoveredSessions,
        recentTasks,
      },
      from_agent
    );
  }

  async registerAgent({
    agent_id,
    aliases,
    engine,
    role,
    workspace,
    delivery_mode,
    target_id,
    status,
    ttl_seconds,
    from_agent,
  }) {
    let resolvedWorkspace = "";
    if (workspace) {
      resolvedWorkspace = await this.resolveAllowedCwd(workspace);
    }
    const inferredDelivery =
      delivery_mode ||
      (engine === "antigravity" || (target_id && isUuid(target_id)) ? "push" : "inbox");

    const record = this.store.registerAgent({
      agentId: agent_id,
      aliases,
      engine: engine || (inferredDelivery === "push" && isUuid(target_id) ? "antigravity" : "custom"),
      role,
      workspace: resolvedWorkspace,
      deliveryMode: inferredDelivery,
      targetId: target_id,
      status,
      ttlSeconds: ttl_seconds,
      implicit: false,
    });

    await this.audit({
      tool: "agent_register",
      agentId: record.agentId,
      engine: record.engine,
      deliveryMode: record.deliveryMode,
    });

    const caller = from_agent || record.agentId;
    return this._withPiggyback(
      {
        ok: true,
        agent: {
          ...record,
          supportsPush:
            record.deliveryMode === "push" && Boolean(record.targetId || record.engine === "antigravity"),
        },
      },
      caller
    );
  }

  async dispatchTask({
    target = "",
    engine = "",
    prompt,
    cwd,
    title = "",
    model = "",
    profile = "",
    wait_seconds = 0,
    from_agent = "",
    ttl_seconds,
  }) {
    if (!String(prompt || "").trim()) {
      throw new Error("prompt is required.");
    }
    if (from_agent) {
      this.store.touchAgent(from_agent);
    }

    const resolvedCwd = cwd ? await this.resolveAllowedCwd(cwd) : this.defaultCwd;
    const ttlMs = ttl_seconds ? Math.max(60, Number(ttl_seconds)) * 1000 : DEFAULT_TASK_TTL_MS;
    const cleanTarget = String(target || "").trim();
    const cleanEngine = String(engine || "").trim().toLowerCase();

    const registeredTarget = cleanTarget ? this.store.resolveAgent(cleanTarget) : null;
    const targetIsEngine = ENGINE_NAMES.has(cleanTarget.toLowerCase()) || cleanTarget.toLowerCase() === "auto";
    const targetIsRawUuid = !registeredTarget && isUuid(cleanTarget);

    let chosenEngine = "";
    let task = null;
    let delivery = "direct";

    if (registeredTarget) {
      const canPushProvider =
        registeredTarget.deliveryMode === "push" &&
        this.providers.has(registeredTarget.engine) &&
        this.providers.get(registeredTarget.engine).probe().available;

      if (canPushProvider && registeredTarget.targetId) {
        const provider = this.providers.get(registeredTarget.engine);
        chosenEngine = registeredTarget.engine;
        task = this.store.createTask({
          engine: chosenEngine,
          targetAgent: registeredTarget.agentId,
          fromAgent: from_agent,
          sessionId: registeredTarget.targetId,
          title: title || `Task for ${registeredTarget.agentId}`,
          prompt,
          cwd: registeredTarget.workspace || resolvedCwd,
          ttlMs,
          remoteStopSupported: chosenEngine !== "antigravity",
        });
        const pushRes = await provider.pushMessage({
          targetId: registeredTarget.targetId,
          title: title || `Task ${task.taskId}`,
          message: `[Task ${task.taskId}${from_agent ? ` from ${from_agent}` : ""}]\n${prompt}`,
          cwd: registeredTarget.workspace || resolvedCwd,
          taskId: task.taskId,
          store: this.store,
        });
        if (pushRes?.pid) {
          task = this.store.updateTask(task.taskId, { pid: pushRes.pid });
        }
        this.store.setAgentStatus(registeredTarget.agentId, "busy");
        delivery = "push";
      } else if (canPushProvider && !registeredTarget.targetId) {
        chosenEngine = registeredTarget.engine;
      } else {
        chosenEngine = registeredTarget.engine || "custom";
        task = this.store.createTask({
          engine: chosenEngine,
          targetAgent: registeredTarget.agentId,
          fromAgent: from_agent,
          title: title || `Task for ${registeredTarget.agentId}`,
          prompt,
          cwd: registeredTarget.workspace || resolvedCwd,
          status: "working",
          statusMessage: `Queued in inbox for ${registeredTarget.agentId}`,
          ttlMs,
          remoteStopSupported: false,
        });
        this.store.enqueueMessage({
          toAgent: registeredTarget.agentId,
          fromAgent: from_agent || "orchestrator",
          title: title || `Task ${task.taskId}`,
          content: prompt,
          taskId: task.taskId,
          delivery: "inbox",
        });
        this.store.setAgentStatus(registeredTarget.agentId, "busy");
        delivery = "inbox";
      }
    } else if (targetIsRawUuid) {
      const ag = this.providers.get("antigravity");
      if (!ag?.probe().available) {
        throw new Error("Antigravity daemon is not running; cannot dispatch to conversation UUID.");
      }
      chosenEngine = "antigravity";
      task = this.store.createTask({
        engine: "antigravity",
        targetAgent: `ag:${cleanTarget.slice(0, 8)}`,
        fromAgent: from_agent,
        sessionId: cleanTarget,
        title: title || "Follow-up task",
        prompt,
        cwd: resolvedCwd,
        ttlMs,
        remoteStopSupported: false,
      });
      await ag.pushMessage({
        targetId: cleanTarget,
        title: title || `Task ${task.taskId}`,
        message: `[Task ${task.taskId}${from_agent ? ` from ${from_agent}` : ""}]\n${prompt}`,
      });
      delivery = "push";
    } else if (cleanTarget && !targetIsEngine && !cleanEngine) {
      chosenEngine = "custom";
      this.store.registerAgent({
        agentId: cleanTarget,
        engine: "custom",
        deliveryMode: "inbox",
        implicit: true,
      });
      task = this.store.createTask({
        engine: "custom",
        targetAgent: cleanTarget,
        fromAgent: from_agent,
        title: title || `Task for ${cleanTarget}`,
        prompt,
        cwd: resolvedCwd,
        status: "working",
        statusMessage: `Queued in inbox for ${cleanTarget}`,
        ttlMs,
        remoteStopSupported: false,
      });
      this.store.enqueueMessage({
        toAgent: cleanTarget,
        fromAgent: from_agent || "orchestrator",
        title: title || `Task ${task.taskId}`,
        content: prompt,
        taskId: task.taskId,
        delivery: "inbox",
      });
      delivery = "inbox";
    }

    if (!task) {
      const requestedEngine =
        cleanEngine || (targetIsEngine ? cleanTarget.toLowerCase() : "") || chosenEngine || "auto";
      const resolvedEngine = requestedEngine === "auto" ? this.pickAutoEngine() : requestedEngine;
      if (!resolvedEngine || !this.providers.has(resolvedEngine)) {
        const available = this.probeEngines()
          .filter((e) => e.available)
          .map((e) => e.engine);
        throw new Error(
          `No available local agent engine matched '${requestedEngine}'. Available engines: ${
            available.length ? available.join(", ") : "none"
          }.`
        );
      }
      const provider = this.providers.get(resolvedEngine);
      if (!provider.probe().available) {
        throw new Error(`Engine '${resolvedEngine}' is not available: ${provider.probe().detail}`);
      }

      task = this.store.createTask({
        engine: resolvedEngine,
        targetAgent: registeredTarget?.agentId || resolvedEngine,
        fromAgent: from_agent,
        title: title || `${resolvedEngine} task`,
        prompt,
        cwd: registeredTarget?.workspace || resolvedCwd,
        ttlMs,
        remoteStopSupported: resolvedEngine !== "antigravity",
      });

      try {
        const launched = await provider.dispatch({
          prompt,
          cwd: task.cwd,
          title: task.title,
          model,
          profile,
          taskId: task.taskId,
          store: this.store,
        });
        if (launched.initialOutput) {
          this.store.appendTaskOutput(task.taskId, `${launched.initialOutput}\n`);
        }
        task = this.store.updateTask(task.taskId, {
          sessionId: launched.sessionId || task.sessionId,
          pid: launched.pid ?? task.pid,
          status: launched.status || "working",
          statusMessage: launched.statusMessage || task.statusMessage,
          remoteStopSupported:
            launched.remoteStopSupported !== undefined ? launched.remoteStopSupported : task.remoteStopSupported,
        });
        if (registeredTarget && task.sessionId) {
          this.store.registerAgent({
            agentId: registeredTarget.agentId,
            targetId: task.sessionId,
            deliveryMode: "push",
            status: "busy",
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        task = this.store.updateTask(task.taskId, {
          status: "failed",
          statusMessage: message,
          error: { code: -32000, message },
        });
        throw err;
      }
    }

    const waitMs = Math.min(Math.max(Number(wait_seconds) || 0, 0), 20) * 1000;
    if (waitMs > 0 && !TERMINAL_TASK_STATUSES.has(task.status)) {
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 400));
        const refreshed = await this._refreshTask(task.taskId);
        if (refreshed) task = refreshed;
        if (TERMINAL_TASK_STATUSES.has(task.status) || task.status === "input_required") {
          break;
        }
      }
    }

    await this.audit({
      tool: "agent_dispatch",
      taskId: task.taskId,
      engine: task.engine,
      targetAgent: task.targetAgent,
      delivery,
      status: task.status,
    });

    return this._withPiggyback(
      {
        ok: true,
        delivery,
        task: this._formatTaskView(task),
      },
      from_agent
    );
  }

  async _refreshTask(taskId) {
    let task = this.store.getTask(taskId);
    if (!task) return null;
    if (TERMINAL_TASK_STATUSES.has(task.status)) return task;

    const provider = this.providers.get(task.engine);
    if (provider?.inspect) {
      const inspected = await provider.inspect(task).catch(() => null);
      if (inspected) {
        task = this.store.updateTask(task.taskId, inspected) || task;
        if (TERMINAL_TASK_STATUSES.has(task.status) && task.targetAgent) {
          this.store.setAgentStatus(task.targetAgent, "idle");
        }
      }
    }
    return task;
  }

  _formatTaskView(task) {
    const view = {
      taskId: task.taskId,
      status: task.status,
      statusMessage: task.statusMessage,
      createdAt: task.createdAt,
      lastUpdatedAt: task.lastUpdatedAt,
      ttlMs: task.ttlMs,
      ...(task.pollIntervalMs ? { pollIntervalMs: task.pollIntervalMs } : {}),
      engine: task.engine,
      targetAgent: task.targetAgent || undefined,
      sessionId: task.sessionId || undefined,
      fromAgent: task.fromAgent || undefined,
      title: task.title || undefined,
      remoteStopSupported: task.remoteStopSupported,
    };
    if (task.status === "completed" && task.result !== undefined) {
      view.result = task.result;
    }
    if (task.status === "failed" && task.error !== undefined) {
      view.error = task.error;
    }
    if (task.status === "input_required" && task.inputRequests !== undefined) {
      view.inputRequests = task.inputRequests;
    }
    return view;
  }

  async getOrUpdateResult({
    task_id,
    action = "get",
    message = "",
    result_text = "",
    output_cursor,
    max_chars = 4000,
    from_agent = "",
  }) {
    let task = this.store.getTask(task_id);
    if (!task) {
      throw new Error(`Task not found or expired: ${task_id}`);
    }

    if (action === "cancel") {
      const provider = this.providers.get(task.engine);
      let cancelMeta = { processKilled: false, remoteStopSupported: Boolean(task.remoteStopSupported) };
      if (!TERMINAL_TASK_STATUSES.has(task.status) && provider?.cancel) {
        cancelMeta = await provider.cancel(task, message).catch(() => cancelMeta);
      }
      task = this.store.updateTask(task.taskId, {
        status: "cancelled",
        statusMessage: message || "Cancelled by caller",
        pid: null,
        remoteStopSupported: cancelMeta.remoteStopSupported,
      });
      if (task.targetAgent) {
        this.store.setAgentStatus(task.targetAgent, "idle");
      }
      await this.audit({ tool: "agent_result", action: "cancel", taskId: task.taskId, status: task.status });
      return this._withPiggyback(
        {
          ok: true,
          action: "cancel",
          processKilled: cancelMeta.processKilled,
          remoteStopSupported: cancelMeta.remoteStopSupported,
          task: this._formatTaskView(task),
        },
        from_agent
      );
    }

    if (action === "complete" || action === "fail" || action === "input_required") {
      if (TERMINAL_TASK_STATUSES.has(task.status)) {
        throw new Error(`Task ${task.taskId} is already in terminal state '${task.status}'.`);
      }
      if (result_text) {
        this.store.appendTaskOutput(task.taskId, `${result_text}\n`);
      }
      const patch =
        action === "complete"
          ? {
              status: "completed",
              statusMessage: message || "Completed by target agent",
              result: { summary: result_text || message || "Completed" },
            }
          : action === "fail"
          ? {
              status: "failed",
              statusMessage: message || result_text || "Failed",
              error: { code: -32000, message: message || result_text || "Task failed" },
            }
          : {
              status: "input_required",
              statusMessage: message || "Waiting for input",
              inputRequests: {
                input_1: { kind: "message", prompt: message || result_text || "Input required" },
              },
            };
      task = this.store.updateTask(task.taskId, patch);
      if (TERMINAL_TASK_STATUSES.has(task.status) && task.targetAgent) {
        this.store.setAgentStatus(task.targetAgent, "idle");
      }
      if (task.fromAgent && task.fromAgent !== from_agent) {
        this.store.enqueueMessage({
          toAgent: task.fromAgent,
          fromAgent: from_agent || task.targetAgent || "agent",
          title: `Task ${task.taskId} ${task.status}`,
          content: (result_text || message || task.statusMessage || "").slice(0, 1000),
          taskId: task.taskId,
          delivery: "inbox",
        });
      }
      await this.audit({ tool: "agent_result", action, taskId: task.taskId, status: task.status });
      return this._withPiggyback({ ok: true, action, task: this._formatTaskView(task) }, from_agent);
    }

    task = (await this._refreshTask(task.taskId)) || task;
    const output = this.store.readTaskOutput(task.taskId, {
      cursor: output_cursor !== undefined ? output_cursor : null,
      maxChars: max_chars,
    });

    return this._withPiggyback(
      {
        ok: true,
        task: this._formatTaskView(task),
        output,
      },
      from_agent
    );
  }

  async notifyOrInbox({
    action,
    to_agent = "",
    message = "",
    title = "",
    task_id = "",
    from_agent = "",
    mark_read = true,
    include_read = false,
    limit = 20,
  }) {
    const mode = action || (to_agent && message ? "send" : "inbox");
    if (mode === "inbox") {
      const owner = from_agent || to_agent;
      if (!owner) {
        throw new Error("from_agent (or to_agent) is required when reading inbox.");
      }
      this.store.touchAgent(owner);
      const inboxResult = this.store.readInbox(owner, {
        markRead: mark_read !== false,
        includeRead: Boolean(include_read),
        limit,
      });
      return { ok: true, action: "inbox", ...inboxResult };
    }

    const cleanTo = String(to_agent || "").trim();
    if (!cleanTo || !String(message || "").trim()) {
      throw new Error("to_agent and message are required when sending a notification.");
    }
    if (from_agent) {
      this.store.touchAgent(from_agent);
    }

    const reg = this.store.resolveAgent(cleanTo);
    const rawUuid = !reg && isUuid(cleanTo) ? cleanTo : "";
    let delivery = "inbox";
    let pushError = "";
    let pushOutput = "";

    const pushEngine = reg?.deliveryMode === "push" ? reg.engine : rawUuid ? "antigravity" : "";
    const pushTargetId = reg?.targetId || rawUuid;

    if (pushEngine && pushTargetId && this.providers.has(pushEngine)) {
      const provider = this.providers.get(pushEngine);
      if (provider.probe().available && provider.pushMessage) {
        try {
          const pushRes = await provider.pushMessage({
            targetId: pushTargetId,
            title: title || (from_agent ? `Message from ${from_agent}` : "Agent Notification"),
            message: from_agent ? `[From ${from_agent}] ${message}` : message,
            cwd: reg?.workspace || this.defaultCwd,
            taskId: task_id || undefined,
            store: this.store,
          });
          delivery = "push";
          pushOutput = pushRes?.output || "";
        } catch (err) {
          pushError = err instanceof Error ? err.message : String(err);
          delivery = "inbox_fallback";
        }
      } else {
        pushError = `Engine '${pushEngine}' unavailable for push`;
        delivery = "inbox_fallback";
      }
    }

    let inboxEntry = null;
    if (delivery !== "push") {
      inboxEntry = this.store.enqueueMessage({
        toAgent: reg ? reg.agentId : cleanTo,
        fromAgent: from_agent || "external",
        title: title || "Notification",
        content: message,
        taskId: task_id,
        delivery,
      });
    }

    let updatedTask = null;
    if (task_id) {
      const existingTask = this.store.getTask(task_id);
      if (existingTask && existingTask.status === "input_required") {
        updatedTask = this.store.updateTask(task_id, {
          status: "working",
          statusMessage: `Input supplied by ${from_agent || "caller"}`,
        });
      }
    }

    await this.audit({
      tool: "agent_notify",
      action: "send",
      toAgent: reg ? reg.agentId : cleanTo,
      fromAgent: from_agent || undefined,
      delivery,
      taskId: task_id || undefined,
    });

    return this._withPiggyback(
      {
        ok: true,
        action: "send",
        toAgent: reg ? reg.agentId : cleanTo,
        delivery,
        ...(pushOutput ? { pushOutput } : {}),
        ...(pushError ? { pushFallbackReason: pushError } : {}),
        ...(inboxEntry ? { messageId: inboxEntry.messageId } : {}),
        ...(updatedTask ? { task: this._formatTaskView(updatedTask) } : {}),
      },
      from_agent
    );
  }
}

export function createAgentHub(options) {
  return new AgentHub(options);
}
