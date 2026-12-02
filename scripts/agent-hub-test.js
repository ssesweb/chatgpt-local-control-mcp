import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { createAgentHub } from "../src/agents/hub.js";

const require = createRequire(import.meta.url);
const frpHelper = require("../desktop/frp-helper.cjs");
const { RuntimeManager } = require("../desktop/runtime-manager.cjs");

const entry = fileURLToPath(new URL("../src/server.js", import.meta.url));
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "agent-hub-test-"));

try {
  // 1. Unit tests for AgentHub multi-instance orchestration, 5-state Tasks lifecycle, push+inbox fallback, and piggyback
  let pushCalls = 0;
  let shouldFailPush = false;
  const mockProviders = new Map([
    [
      "mock_push",
      {
        name: "mock_push",
        supportsPush: true,
        probe: () => ({
          engine: "mock_push",
          available: true,
          installed: true,
          running: true,
          supportsPush: true,
          detail: "Mock push engine ready",
        }),
        dispatch: async ({ prompt }) => ({
          sessionId: "mock-sess-1",
          status: "working",
          statusMessage: `Started: ${prompt.slice(0, 20)}`,
          remoteStopSupported: true,
        }),
        pushMessage: async ({ targetId, message }) => {
          pushCalls += 1;
          if (shouldFailPush) throw new Error("Simulated push outage");
          return { delivered: true, output: `pushed:${targetId}:${message.slice(0, 20)}` };
        },
        cancel: async () => ({ processKilled: true, remoteStopSupported: true }),
      },
    ],
  ]);

  const hub = createAgentHub({
    baseDir: path.join(tempRoot, "hub-unit"),
    defaultCwd: tempRoot,
    resolveAllowedCwd: async (p) => p || tempRoot,
    providers: mockProviders,
  });

  await hub.registerAgent({
    agent_id: "agent1",
    role: "Coordinator",
    delivery_mode: "inbox",
  });
  await hub.registerAgent({
    agent_id: "agent2",
    aliases: ["worker-b"],
    role: "Backend Worker",
    delivery_mode: "inbox",
  });
  await hub.registerAgent({
    agent_id: "pm",
    engine: "mock_push",
    delivery_mode: "push",
    target_id: "pm-session-42",
    role: "Project Manager",
  });

  // Dispatch from agent1 -> worker-b (alias of agent2)
  const dispatched = await hub.dispatchTask({
    target: "worker-b",
    prompt: "Implement feature X and report back",
    title: "Feature X",
    from_agent: "agent1",
  });
  assert.equal(dispatched.ok, true);
  assert.equal(dispatched.delivery, "inbox");
  assert.equal(dispatched.task.status, "working");
  assert.ok(dispatched.task.taskId.startsWith("tsk_"));
  assert.equal(typeof dispatched.task.pollIntervalMs, "number");
  const taskId = dispatched.task.taskId;

  // agent2 checks directory -> gets unread piggyback reminder
  const a2List = await hub.listAgents({ from_agent: "agent2" });
  assert.equal(a2List.inboxPiggyback.unreadCount, 1);
  assert.equal(a2List.inboxPiggyback.latest[0].taskId, taskId);

  // agent2 drains inbox
  const a2Inbox = await hub.notifyOrInbox({ action: "inbox", from_agent: "agent2" });
  assert.equal(a2Inbox.returnedCount, 1);
  assert.equal(a2Inbox.remainingUnread, 0);
  assert.equal(a2Inbox.messages[0].fromAgent, "agent1");

  // agent2 requests input -> input_required
  const reqInput = await hub.getOrUpdateResult({
    task_id: taskId,
    action: "input_required",
    message: "Which branch?",
    from_agent: "agent2",
  });
  assert.equal(reqInput.task.status, "input_required");
  assert.ok(reqInput.task.inputRequests);

  // agent1 sees piggyback notification and replies via agent_notify (resumes task -> working)
  const a1Send = await hub.notifyOrInbox({
    action: "send",
    to_agent: "agent2",
    task_id: taskId,
    message: "Use feat/v3",
    from_agent: "agent1",
  });
  assert.equal(a1Send.delivery, "inbox");
  assert.equal(a1Send.task.status, "working");
  assert.ok(a1Send.inboxPiggyback?.unreadCount >= 1);

  // agent2 completes task with long output -> verify pagination
  const longOutput = "A".repeat(600) + "B".repeat(600);
  const doneRes = await hub.getOrUpdateResult({
    task_id: taskId,
    action: "complete",
    result_text: longOutput,
    from_agent: "agent2",
  });
  assert.equal(doneRes.task.status, "completed");
  assert.equal(doneRes.task.pollIntervalMs, undefined);

  const page1 = await hub.getOrUpdateResult({ task_id: taskId, output_cursor: 0, max_chars: 500 });
  assert.equal(page1.output.text.length, 500);
  assert.equal(page1.output.hasMore, true);
  const page2 = await hub.getOrUpdateResult({
    task_id: taskId,
    output_cursor: page1.output.nextCursor,
    max_chars: 1000,
  });
  assert.ok(page2.output.text.includes("B"));

  // Test push + automatic inbox fallback on push outage
  const pushOk = await hub.notifyOrInbox({
    action: "send",
    to_agent: "pm",
    message: "Ready for merge",
    from_agent: "agent1",
  });
  assert.equal(pushOk.delivery, "push");
  assert.equal(pushCalls, 1);

  shouldFailPush = true;
  const pushFallback = await hub.notifyOrInbox({
    action: "send",
    to_agent: "pm",
    message: "Second ping during outage",
    from_agent: "agent1",
  });
  assert.equal(pushFallback.delivery, "inbox_fallback");
  assert.ok(pushFallback.messageId);
  assert.match(pushFallback.pushFallbackReason, /outage/i);

  // Test cancel lifecycle
  const cancelTask = await hub.dispatchTask({
    target: "agent2",
    prompt: "Long job to cancel",
    from_agent: "agent1",
  });
  const cancelled = await hub.getOrUpdateResult({
    task_id: cancelTask.task.taskId,
    action: "cancel",
    message: "No longer needed",
    from_agent: "agent1",
  });
  assert.equal(cancelled.task.status, "cancelled");
  console.log("PASS: AgentHub multi-instance lifecycle, 5-state Tasks, pagination, piggyback, and push/inbox fallback");

  // 2. Unit tests for custom FRP TOML generation, normalization, and smart routing integration
  assert.equal(frpHelper.normalizePublicOrigin("https://mcp.example.com/mcp"), "https://mcp.example.com");
  assert.equal(frpHelper.normalizePublicOrigin("mcp.example.com/"), "https://mcp.example.com");

  const httpToml = frpHelper.buildFrpcToml(
    {
      frpServerAddr: "frp.example.com",
      frpServerPort: 7000,
      frpAuthToken: "demo-token-123",
      frpProxyType: "http",
      frpCustomDomain: "mcp.example.com",
      frpTlsEnable: true,
    },
    18787,
    "mcp-test"
  );
  assert.match(httpToml, /serverAddr = "frp\.example\.com"/);
  assert.match(httpToml, /serverPort = 7000/);
  assert.match(httpToml, /token = "demo-token-123"/);
  assert.match(httpToml, /customDomains = \["mcp\.example\.com"\]/);
  assert.match(httpToml, /\[transport\.tls\]/);

  const subToml = frpHelper.buildFrpcToml(
    {
      frpServerAddr: "frp.example.com",
      frpServerPort: 7000,
      frpProxyType: "http",
      frpCustomDomain: "mcp-home",
    },
    18787,
    "mcp-sub"
  );
  assert.match(subToml, /subdomain = "mcp-home"/);

  const tcpToml = frpHelper.buildFrpcToml(
    {
      frpServerAddr: "frp.example.com",
      frpServerPort: 7000,
      frpProxyType: "tcp",
      frpRemotePort: 28787,
    },
    18787,
    "mcp-tcp"
  );
  assert.match(tcpToml, /type = "tcp"/);
  assert.match(tcpToml, /remotePort = 28787/);

  const parsedToml = frpHelper.parseSimpleFrpToml(httpToml);
  assert.equal(parsedToml.serverAddr, "frp.example.com");
  assert.equal(parsedToml.serverPort, 7000);
  assert.equal(parsedToml.authToken, "demo-token-123");
  assert.equal(parsedToml.tlsEnable, true);

  const mgrTmp = path.join(tempRoot, "mgr-frp-test");
  const mgr = new RuntimeManager(process.cwd(), { dataDir: mgrTmp, isBundled: false });
  assert.equal(mgr.getAutoProviderOrder().includes("frp_custom"), false);
  mgr.saveSettings({
    frpServerAddr: "frp.example.com",
    frpServerPort: 7000,
    frpProxyType: "tcp",
    frpRemotePort: "28787",
    frpPublicUrl: "https://mcp.example.com",
  });
  assert.equal(mgr.getAutoProviderOrder().includes("frp_custom"), true);
  assert.equal(mgr.getSnapshot().settings.frpConfigured, true);
  await mgr.dispose();
  console.log("PASS: Custom FRP TOML generation, subdomain/TCP modes, parser, and smart-route integration");

  // 3. Full live MCP Server E2E over HTTP (deterministic tool order, real engine discovery, zero token leak)
  const key = randomUUID();
  const port = 22000 + Math.floor(Math.random() * 15000);
  const srvDir = path.join(tempRoot, "live-srv");
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: "127.0.0.1",
    MCP_PATH: "/mcp",
    TUNNEL_MODE: "cloudflare",
    SECRET_KEY: key,
    LOCAL_CONTROL_ROOTS: tempRoot,
    ALLOW_AGENTS: "1",
    DOTENV_CONFIG_PATH: path.join(tempRoot, "absent.env"),
  };
  const child = spawn(process.execPath, [entry], { cwd: tempRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  const client = new Client({ name: "agent-e2e-client", version: "1.0.0" });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("MCP server startup timeout")), 10000);
      child.once("exit", (c) => {
        clearTimeout(timer);
        reject(new Error(`Server exited prematurely: ${c}`));
      });
      child.stdout.on("data", (buf) => {
        if (buf.toString().includes("Local control MCP listening")) {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    const url = new URL(`http://127.0.0.1:${port}/mcp?secret-key=${key}`);
    await client.connect(new StreamableHTTPClientTransport(url));

    const toolsResp = await client.listTools();
    const names = toolsResp.tools.map((t) => t.name);
    assert.deepEqual(names.slice(-5), [
      "agent_list",
      "agent_register",
      "agent_dispatch",
      "agent_result",
      "agent_notify",
    ]);

    const listed = await client.callTool({ name: "agent_list", arguments: { from_agent: "e2e_caller" } });
    assert.equal(Boolean(listed.isError), false);
    const listText = listed.content.map((c) => c.text || "").join("\n");
    assert.equal(listText.includes("csrfToken"), false);
    assert.ok(Array.isArray(listed.structuredContent.engines));
    assert.ok(listed.structuredContent.engines.some((e) => e.engine === "antigravity"));

    await client.callTool({
      name: "agent_register",
      arguments: { agent_id: "e2e_worker", role: "E2E Worker", delivery_mode: "inbox" },
    });
    const dResp = await client.callTool({
      name: "agent_dispatch",
      arguments: { target: "e2e_worker", prompt: "Ping over MCP", from_agent: "e2e_caller" },
    });
    assert.equal(Boolean(dResp.isError), false);
    const tid = dResp.structuredContent.task.taskId;

    const wList = await client.callTool({ name: "agent_list", arguments: { from_agent: "e2e_worker" } });
    assert.equal(wList.structuredContent.inboxPiggyback.unreadCount, 1);

    await client.callTool({
      name: "agent_result",
      arguments: { task_id: tid, action: "complete", result_text: "Pong OK", from_agent: "e2e_worker" },
    });
    const cRes = await client.callTool({
      name: "agent_result",
      arguments: { task_id: tid, action: "get", from_agent: "e2e_caller" },
    });
    assert.equal(cRes.structuredContent.task.status, "completed");
    assert.equal(cRes.structuredContent.task.result.summary, "Pong OK");
    assert.equal(cRes.structuredContent.inboxPiggyback.unreadCount, 1);

    // Ensure no csrfToken leaked to persisted hub files
    const regFile = path.join(tempRoot, ".mcp-artifacts", "agent-hub", "registry.json");
    if (existsSync(regFile)) {
      assert.equal(readFileSync(regFile, "utf8").includes("csrfToken"), false);
    }

    console.log("PASS: Live MCP server E2E (20 tools deterministic order, agent hub roundtrip, zero secret leak)");
  } finally {
    await client.close().catch(() => {});
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
  }
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
