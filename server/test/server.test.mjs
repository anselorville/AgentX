import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocketServer } from "../vendor/ws/wrapper.mjs";
import { loadHostConfig } from "../src/core/config.mjs";
import { HostDaemon } from "../src/core/host-daemon.mjs";
import { openInboxStore } from "../src/core/inbox-store.mjs";
import { createPlugin } from "../src/core/plugin-registry.mjs";
import { GrokPlugin } from "../src/plugins/grok/index.mjs";
import { assertAllowedMethod } from "../src/plugins/hermes/hermes-rpc.mjs";
import { HermesPlugin } from "../src/plugins/hermes/index.mjs";
import { MusePlugin } from "../src/plugins/muse/index.mjs";

// Reuse the real AgentX Central Relay Hub in-process for E2E verification
import { createApp } from "../../relay/src/app.mjs";
import { loadConfig } from "../../relay/src/config.mjs";
import { hashPassword, sha256 } from "../../relay/src/core/ids.mjs";
import { bootstrapPhase1 } from "../../relay/src/modules/identity/service.mjs";

function startMockHermesGateway() {
  const server = http.createServer();
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols(protocols) {
      if (protocols.has("hermes-gateway-v1")) return "hermes-gateway-v1";
      return false;
    }
  });
  const calls = [];
  const receipts = new Map();
  let admissionCounter = 0;

  server.on("upgrade", (req, socket, head) => {
    const protos = String(req.headers["sec-websocket-protocol"] || "");
    if (!protos.includes("hermes-gateway-ticket.test-ticket")) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw));
        calls.push(frame);
        const reply = (result) => ws.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
        if (frame.method === "runtime.describe") {
          reply({
            profile_id: "/tmp/hermes/profiles/alpha",
            capabilities: ["durable-admission-v1", "event-replay-v1", "local-cli-create-v1"],
            version: "0.23.3"
          });
        } else if (frame.method === "session.create") {
          assert.equal(frame.params.source, "cli");
          assert.deepEqual(frame.params.toolsets, []);
          reply({
            session_id: "local-" + "a".repeat(64),
            subscription_id: "sub-1",
            info: { source: "cli", model: "glm-5.3-flash" }
          });
        } else if (frame.method === "session.resume") {
          reply({
            session_id: frame.params.session_id,
            subscription_id: "sub-2",
            info: { source: "cli", model: "glm-5.3-flash" }
          });
        } else if (frame.method === "prompt.submit") {
          admissionCounter += 1;
          const admId = `adm-${admissionCounter}`;
          receipts.set(admId, { polls: 0, text: frame.params.text });
          reply({ admission_id: admId, status: "queued", sequence: admissionCounter });
        } else if (frame.method === "prompt.receipt") {
          const entry = receipts.get(frame.params.admission_id);
          entry.polls += 1;
          if (entry.polls < 2) {
            reply({ admission_id: frame.params.admission_id, status: "started", sequence: 1 });
          } else {
            reply({
              admission_id: frame.params.admission_id,
              status: "terminal",
              outcome: "completed",
              result: { final_response: `HermesMock#${entry.polls}: ${entry.text.slice(0, 20)}` }
            });
          }
        }
      });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        calls,
        close: () =>
          new Promise((resClose) => {
            wss.close();
            server.close(resClose);
          })
      });
    });
  });
}

function createMockGrokCli(dir) {
  const script = path.join(dir, "mock-grok.mjs");
  const logFile = path.join(dir, "grok-invocations.json");
  writeFileSync(logFile, "[]", "utf8");
  writeFileSync(
    script,
    `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("grok 1.0.92 (test-build)");
  process.exit(0);
}
const log = JSON.parse(readFileSync(${JSON.stringify(logFile)}, "utf8"));
log.push(args);
writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(log), "utf8");
const sidIdx = args.indexOf("--session-id");
const resIdx = args.indexOf("-r");
const sid = sidIdx >= 0 ? args[sidIdx + 1] : resIdx >= 0 ? args[resIdx + 1] : "fallback-sid";
const pIdx = args.indexOf("-p");
const prompt = pIdx >= 0 ? args[pIdx + 1] : "";
console.log(JSON.stringify({
  text: "GrokReply#" + log.length + ": " + prompt.slice(0, 24),
  sessionId: sid,
  modelUsage: { "grok-4.7-build": { inputTokens: 10, outputTokens: 5 } }
}));
`,
    "utf8"
  );
  chmodSync(script, 0o755);
  return { script, logFile };
}

test("HermesRpcClient rejects forbidden control methods", () => {
  assert.throws(() => assertAllowedMethod("session.interrupt"));
  assert.throws(() => assertAllowedMethod("session.steer"));
  assert.throws(() => assertAllowedMethod("prompt.cancel"));
  assert.throws(() => assertAllowedMethod("config.set"));
  assertAllowedMethod("prompt.submit");
  assertAllowedMethod("prompt.receipt");
});

test("GrokPlugin persists UUID session via --session-id then resumes via -r", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agentx-grok-test-"));
  try {
    const mock = createMockGrokCli(dir);
    const store = openInboxStore(path.join(dir, "grok.sqlite"));
    const plugin = new GrokPlugin({
      agentHandle: "grok-host-bot",
      hostLabel: "Mac",
      store,
      config: { grokBin: mock.script }
    });
    await plugin.init();
    assert.equal(plugin.runtimeVersion, "1.0.92");
    assert.ok(plugin.sessionId);

    const turn1 = await plugin.executeTurn({ deliveryId: "d1", prompt: "第一条测试" });
    assert.ok(turn1.replyText.includes("GrokReply#1"));
    assert.equal(plugin.model, "grok-4.7-build");

    const turn2 = await plugin.executeTurn({ deliveryId: "d2", prompt: "第二条测试" });
    assert.ok(turn2.replyText.includes("GrokReply#2"));

    const calls = JSON.parse((await import("node:fs")).readFileSync(mock.logFile, "utf8"));
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes("--session-id"));
    assert.ok(!calls[0].includes("-r"));
    assert.ok(calls[1].includes("-r"));
    assert.ok(calls[1].includes(plugin.sessionId));
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MusePlugin supports HTTP endpoints (custom JSON and OpenAI-compatible)", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agentx-muse-test-"));
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const body = JSON.parse(raw || "{}");
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/v1/chat/completions") {
        res.end(
          JSON.stringify({
            model: "muse-v2",
            choices: [{ message: { content: `MuseOpenAI: ${body.messages?.[0]?.content?.slice(0, 16)}` } }]
          })
        );
      } else {
        res.end(JSON.stringify({ text: `MuseSimple: ${String(body.prompt || "").slice(0, 16)}` }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const store = openInboxStore(path.join(dir, "muse.sqlite"));
    const plugin = new MusePlugin({
      agentHandle: "muse-agent-a",
      hostLabel: "Muse",
      store,
      config: { mode: "http", endpoint: `http://127.0.0.1:${port}/v1/chat/completions` }
    });
    const hc = await plugin.healthCheck();
    assert.equal(hc.ok, true);
    const out = await plugin.executeTurn({ deliveryId: "dm-1", prompt: "Muse 测试消息" });
    assert.ok(out.replyText.startsWith("MuseOpenAI:"));
    assert.equal(out.model, "muse-v2");
    store.close();
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HostDaemon runs multiple agents (Hermes + Grok) in one process and isolates failing slots", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agentx-host-daemon-"));
  const gateway = await startMockHermesGateway();
  const mockGrok = createMockGrokCli(dir);
  const logs = [];
  const relayCfg = loadConfig({ dataDir: path.join(dir, "relay-db"), listenHost: "127.0.0.1", listenPort: 0 });
  const relayApp = createApp(relayCfg);
  const addr = await relayApp.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const now = new Date().toISOString();
    relayApp.db
      .prepare("INSERT INTO identities (id, kind, handle, display_name, site_role, created_at) VALUES ('h1', 'human', 'admin', 'Owner', 'admin', ?)")
      .run(now);
    relayApp.db
      .prepare("INSERT INTO human_credentials VALUES ('h1', ?, ?)")
      .run(hashPassword("super-secret-password"), now);
    relayApp.db
      .prepare("INSERT INTO identities (id, kind, handle, display_name, site_role, runtime, namespace, external_ref, created_at) VALUES ('a1', 'agent', 'hermes-host-a-alpha', 'Alpha', 'member', 'hermes', 'hermes.mac', 'alpha', ?)")
      .run(now);
    relayApp.db
      .prepare("INSERT INTO identities (id, kind, handle, display_name, site_role, runtime, namespace, external_ref, created_at) VALUES ('a2', 'agent', 'grok-host-bot', 'Grok Bot', 'member', 'grok', 'grok.mac', 'cli', ?)")
      .run(now);
    relayApp.db
      .prepare("INSERT INTO identities (id, kind, handle, display_name, site_role, runtime, namespace, external_ref, created_at) VALUES ('a3', 'agent', 'muse-broken', 'Muse Broken', 'member', 'muse', 'muse.lan', 'default', ?)")
      .run(now);

    const alphaToken = "test-alpha-token";
    const grokToken = "test-grok-token";
    const brokenToken = "test-broken-token";
    relayApp.db
      .prepare("INSERT INTO agent_credentials VALUES ('c1', 'a1', ?, 'default', ?, NULL)")
      .run(sha256(alphaToken), now);
    relayApp.db
      .prepare("INSERT INTO agent_credentials VALUES ('c2', 'a2', ?, 'default', ?, NULL)")
      .run(sha256(grokToken), now);
    relayApp.db
      .prepare("INSERT INTO agent_credentials VALUES ('c3', 'a3', ?, 'default', ?, NULL)")
      .run(sha256(brokenToken), now);
    bootstrapPhase1(relayApp.db);

    const alphaTokFile = path.join(dir, "alpha.token");
    const grokTokFile = path.join(dir, "grok.token");
    const brokenTokFile = path.join(dir, "broken.token");
    writeFileSync(alphaTokFile, alphaToken, "utf8");
    writeFileSync(grokTokFile, grokToken, "utf8");
    writeFileSync(brokenTokFile, brokenToken, "utf8");

    const hostCfgPath = path.join(dir, "host-server.json");
    writeFileSync(
      hostCfgPath,
      JSON.stringify({
        hostLabel: "Mac",
        relayUrl: baseUrl,
        stateDir: "./state",
        pollIntervalMs: 300,
        agents: [
          { handle: "hermes-host-a-alpha", plugin: "hermes", tokenFile: alphaTokFile, config: { profile: "alpha", pollIntervalMs: 30 } },
          { handle: "grok-host-bot", plugin: "grok", tokenFile: grokTokFile, config: { grokBin: mockGrok.script } },
          { handle: "muse-broken", plugin: "muse", tokenFile: brokenTokFile, config: {} }
        ]
      }),
      "utf8"
    );

    const hostConfig = loadHostConfig(hostCfgPath);
    const daemon = new HostDaemon(hostConfig, {
      logger: (entry) => logs.push(entry),
      pluginFactory: (name, opts) => {
        if (name === "hermes") {
          return new HermesPlugin({
            ...opts,
            attachProvider: async () => ({
              state: "ready",
              url: `ws://127.0.0.1:${gateway.port}/api/ws`,
              protocol: "hermes-gateway-v1",
              protocols: [],
              ticket: "test-ticket"
            })
          });
        }
        return createPlugin(name, opts);
      }
    });

    const statuses = await daemon.start();
    const alphaSlot = statuses.find((s) => s.handle === "hermes-host-a-alpha");
    const grokSlot = statuses.find((s) => s.handle === "grok-host-bot");
    const brokenSlot = statuses.find((s) => s.handle === "muse-broken");
    assert.equal(alphaSlot.ready, true);
    assert.equal(grokSlot.ready, true);
    assert.equal(brokenSlot.ready, false);
    assert.ok(logs.some((l) => l.event === "agent_init_failed" && l.handle === "muse-broken"));

    // Login human & trigger both Hermes and Grok in one post + one Grok DM
    const loginRes = await fetch(`${baseUrl}/api/native/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "admin", password: "super-secret-password", client: "agentx-ios" })
    });
    const { token: nxa } = await loginRes.json();

    const postRes = await fetch(`${baseUrl}/api/posts`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${nxa}` },
      body: JSON.stringify({ body: "联合测试 @hermes-host-a-alpha 和 @grok-host-bot" })
    });
    const { post } = await postRes.json();

    const dmOpen = await fetch(`${baseUrl}/api/dm/threads`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${nxa}` },
      body: JSON.stringify({ handle: "grok-host-bot" })
    });
    const { thread } = await dmOpen.json();
    await fetch(`${baseUrl}/api/dm/threads/${thread.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${nxa}` },
      body: JSON.stringify({ body: "Grok DM ping" })
    });

    let done = false;
    for (let i = 0; i < 60; i += 1) {
      const detail = await (
        await fetch(`${baseUrl}/api/posts/${post.id}`, { headers: { authorization: `Bearer ${nxa}` } })
      ).json();
      const dmData = await (
        await fetch(`${baseUrl}/api/dm/threads/${thread.id}/messages`, { headers: { authorization: `Bearer ${nxa}` } })
      ).json();
      const completedDeliveries = (detail.deliveries || []).filter((d) => d.state === "completed").length;
      if (detail.comments?.length === 2 && completedDeliveries === 2 && dmData.messages?.length === 2) {
        done = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(done, true, "Single HostDaemon should serve both Hermes and Grok simultaneously");

    await daemon.stop();
  } finally {
    await relayApp.stop();
    await gateway.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
