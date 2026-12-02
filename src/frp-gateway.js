import http from "node:http";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import "dotenv/config";

const CWD = process.cwd();
process.stdout?.on?.("error", () => {});
process.stderr?.on?.("error", () => {});
const ENV_FILE = path.join(CWD, ".env");
const LOG_DIR = path.join(CWD, ".mcp-logs");
const ARTIFACT_DIR = path.join(CWD, ".mcp-artifacts");
mkdirSync(LOG_DIR, { recursive: true });
mkdirSync(ARTIFACT_DIR, { recursive: true });

let gatewayPort = Number(process.env.GATEWAY_PORT ?? 8787);
let upstreamPort = Number(process.env.PORT ?? 18787);
let secret = String(process.env.SECRET_KEY ?? "").trim();
let lastMtimeMs = -1;
let lastCheckAt = 0;

function syncGatewayEnv(force = false) {
  const now = Date.now();
  if (!force && now - lastCheckAt < 300) return;
  lastCheckAt = now;
  try {
    if (!existsSync(ENV_FILE)) return;
    const st = statSync(ENV_FILE);
    if (!force && st.mtimeMs === lastMtimeMs) return;
    lastMtimeMs = st.mtimeMs;
    const parsed = dotenv.parse(readFileSync(ENV_FILE, "utf8"));
    if (parsed.SECRET_KEY?.trim()) secret = parsed.SECRET_KEY.trim();
    if (parsed.PORT && Number.isFinite(Number(parsed.PORT))) {
      const nextUpstream = Number(parsed.PORT);
      if (nextUpstream !== gatewayPort) upstreamPort = nextUpstream;
    }
  } catch {
    // Keep last valid gateway config.
  }
}

syncGatewayEnv(true);
if (!secret) {
  try {
    secret = readFileSync(path.join(ARTIFACT_DIR, "secret-key.txt"), "utf8").trim();
  } catch {
    // Handled below.
  }
}
if (!secret) {
  throw new Error("SECRET_KEY is required before starting the FRP gateway.");
}

const log = (entry) => {
  try {
    appendFileSync(
      path.join(LOG_DIR, "frp-gateway.jsonl"),
      `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`,
      "utf8"
    );
  } catch {
    // Ignore logging errors.
  }
};

const server = http.createServer((request, response) => {
  syncGatewayEnv();
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${gatewayPort}`);
  const id = String(request.headers["x-request-id"] ?? randomUUID());
  const entry = {
    id,
    method: request.method,
    path: url.pathname,
    accept: request.headers.accept ?? null,
    contentType: request.headers["content-type"] ?? null,
    userAgent: request.headers["user-agent"] ?? null,
    origin: request.headers.origin ?? null,
    protocolVersion: request.headers["mcp-protocol-version"] ?? null,
    hasQuerySecret: url.searchParams.has("secret-key"),
    hasHeaderSecret: Boolean(request.headers["x-secret-key"]),
    hasBearer: String(request.headers.authorization ?? "").startsWith("Bearer "),
  };
  log({ event: "request", ...entry });

  const reply = (status, message, headers = {}) => {
    log({ event: "response", id, status, contentType: "application/json", handledBy: "frp-adapter" });
    response.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...headers,
    });
    response.end(request.method === "HEAD" ? undefined : JSON.stringify({ message }));
  };

  if (
    url.pathname.startsWith("/.well-known/") ||
    url.pathname.startsWith("/oauth/") ||
    url.pathname.startsWith("/__local_admin/")
  ) {
    reply(404, "This endpoint uses a connector URL key and does not offer OAuth.");
    request.resume();
    return;
  }

  const authenticated =
    url.searchParams.get("secret-key") === secret || request.headers["x-secret-key"] === secret;
  if (url.pathname !== "/health" && !authenticated) {
    reply(401, "A valid connector key is required.");
    request.resume();
    return;
  }

  if (
    url.pathname === "/mcp" &&
    (request.method === "HEAD" ||
      (request.method === "GET" && !String(request.headers.accept ?? "").includes("text/event-stream")))
  ) {
    if (request.method === "HEAD") reply(200, "MCP endpoint is available.");
    else {
      reply(405, "Use MCP POST requests or an SSE GET with the appropriate Accept header.", {
        allow: "POST, GET, HEAD, OPTIONS",
      });
    }
    request.resume();
    return;
  }

  let body = Buffer.alloc(0);
  request.on("data", (chunk) => {
    if (body.length < 1048576) body = Buffer.concat([body, chunk]);
  });
  request.on("end", () => {
    if (!body.length || !String(request.headers["content-type"]).includes("application/json")) return;
    try {
      const rpc = JSON.parse(body.toString("utf8"));
      log({
        event: "rpc",
        id,
        rpcMethod: rpc.method ?? null,
        tool: rpc.method === "tools/call" ? rpc.params?.name ?? null : null,
      });
    } catch {
      // Ignore non-JSON bodies.
    }
  });

  const proxyHeaders = {
    ...request.headers,
    "x-forwarded-for": request.socket?.remoteAddress ?? "127.0.0.1",
  };
  const upstream = http.request(
    {
      hostname: "127.0.0.1",
      port: upstreamPort,
      path: request.url,
      method: request.method,
      headers: proxyHeaders,
    },
    (incoming) => {
      response.writeHead(incoming.statusCode ?? 502, incoming.headers);
      response.flushHeaders();
      log({
        event: "response",
        id,
        status: incoming.statusCode,
        contentType: incoming.headers["content-type"] ?? null,
      });
      incoming.pipe(response);
      response.on("close", () => incoming.destroy());
    }
  );

  upstream.on("error", (error) => {
    log({ event: "upstream_error", id, code: error.code });
    if (!response.headersSent) response.writeHead(502, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "Local MCP upstream is unavailable" }));
  });

  request.on("aborted", () => upstream.destroy());
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
});

server.listen(gatewayPort, "127.0.0.1", () => {
  writeFileSync(
    path.join(ARTIFACT_DIR, "frp-gateway-process.json"),
    JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      port: gatewayPort,
      upstreamPort,
    }),
    "utf8"
  );
  log({ event: "listening", pid: process.pid, port: gatewayPort, upstreamPort });
  console.log(`FRP gateway listening on 127.0.0.1:${gatewayPort} -> 127.0.0.1:${upstreamPort}`);
});
