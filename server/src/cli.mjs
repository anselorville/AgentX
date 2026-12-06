import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { loadHostConfig } from "./core/config.mjs";
import { HostDaemon } from "./core/host-daemon.mjs";
import { getCursor, getMeta, openInboxStore } from "./core/inbox-store.mjs";
import { createPlugin } from "./core/plugin-registry.mjs";
import { normalizeRelayUrl, RelayClient } from "./core/relay-client.mjs";

const execFileAsync = promisify(execFile);

const [, , rawCmd, ...rest] = process.argv;
const cmd = rawCmd && !rawCmd.startsWith("-") ? rawCmd : "run";
const args = rawCmd && !rawCmd.startsWith("-") ? rest : process.argv.slice(2);

const parsed = parseArgs({
  args,
  options: {
    config: { type: "string" },
    "host-label": { type: "string" },
    relay: { type: "string" },
    out: { type: "string" }
  },
  allowPositionals: true
});

if (cmd === "init") {
  const hostLabel = parsed.values["host-label"] || os.hostname() || "Host";
  const relayUrl = normalizeRelayUrl(parsed.values.relay || "http://relay.example.xxx:47831");
  const agents = [];

  const hermesCandidates = [
    path.join(os.homedir(), ".hermes/hermes-agent/.hermes/bin/hermes"),
    path.join(os.homedir(), ".local/bin/hermes"),
    "hermes"
  ];
  const hermesBin = hermesCandidates.find((p) => p === "hermes" || existsSync(p)) || "hermes";
  const profileDir = path.join(os.homedir(), ".hermes/profiles");
  const profiles = ["default"];
  if (existsSync(profileDir)) {
    for (const entry of readdirSync(profileDir, { withFileTypes: true })) {
      if (entry.isDirectory()) profiles.push(entry.name);
    }
  }
  for (const profile of profiles) {
    const suffix = profile === "default" ? "default" : profile;
    agents.push({
      handle: `hermes-${hostLabel.toLowerCase()}-${suffix}`,
      plugin: "hermes",
      enabled: false,
      tokenFile: `./credentials/hermes-${hostLabel.toLowerCase()}-${suffix}.token`,
      config: { hermesBin, profile }
    });
  }

  let hasGrok = false;
  const grokCandidates = [path.join(os.homedir(), ".local/bin/grok"), path.join(os.homedir(), ".grok/bin/grok")];
  const grokBin = grokCandidates.find((p) => existsSync(p)) || "grok";
  try {
    await execFileAsync(grokBin, ["--version"], { timeout: 3000 });
    hasGrok = true;
  } catch {
    hasGrok = false;
  }
  if (hasGrok) {
    agents.push({
      handle: `grok-${hostLabel.toLowerCase()}-bot`,
      plugin: "grok",
      enabled: false,
      tokenFile: `./credentials/grok-${hostLabel.toLowerCase()}-bot.token`,
      config: { grokBin }
    });
  }

  const template = {
    hostLabel,
    relayUrl,
    stateDir: "./state",
    pollIntervalMs: 8000,
    heartbeatIntervalMs: 15000,
    agents
  };
  const body = JSON.stringify(template, null, 2) + "\n";
  if (parsed.values.out) {
    const outPath = path.resolve(parsed.values.out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, body, { mode: 0o600 });
    console.log(JSON.stringify({ ok: true, out: outPath, agents: agents.length }));
  } else {
    process.stdout.write(body);
  }
  process.exit(0);
}

const configPath = parsed.values.config || process.env.AGENTX_HOST_CONFIG;
if (!configPath) {
  console.error("--config <host-server.json> required");
  process.exit(2);
}

const config = loadHostConfig(configPath);

if (cmd === "status") {
  const results = config.agents.map((a) => {
    const store = openInboxStore(a.stateFile);
    const info = {
      handle: a.handle,
      plugin: a.plugin,
      enabled: a.enabled,
      cursor: getCursor(store),
      hermesSessionId: getMeta(store, "hermes_session_id"),
      grokSessionId: getMeta(store, "grok_session_id"),
      museSessionId: getMeta(store, "muse_session_id")
    };
    store.close();
    return info;
  });
  console.log(JSON.stringify({ ok: true, hostLabel: config.hostLabel, relayUrl: config.relayUrl, agents: results }, null, 2));
  process.exit(0);
}

if (cmd === "doctor") {
  let relayHealth = null;
  try {
    const res = await fetch(`${normalizeRelayUrl(config.relayUrl)}/api/health`, { signal: AbortSignal.timeout(5000) });
    relayHealth = await res.json();
  } catch (err) {
    console.error(JSON.stringify({ ok: false, stage: "relay_health", error: String(err?.message || err) }));
    process.exit(1);
  }

  const checks = [];
  let allOk = Boolean(relayHealth?.ok);
  for (const agentCfg of config.agents) {
    if (!agentCfg.enabled) {
      checks.push({ handle: agentCfg.handle, plugin: agentCfg.plugin, enabled: false, skipped: true });
      continue;
    }
    const store = openInboxStore(agentCfg.stateFile);
    let plugin = null;
    try {
      const token = readFileSync(agentCfg.tokenFile, "utf8").trim();
      const client = new RelayClient({ relayUrl: config.relayUrl, token });
      const me = await client.me();
      plugin = createPlugin(agentCfg.plugin, {
        agentHandle: me.handle || agentCfg.handle,
        hostLabel: config.hostLabel,
        store,
        config: agentCfg.config
      });
      const probe = await plugin.healthCheck();
      checks.push({ handle: me.handle || agentCfg.handle, plugin: agentCfg.plugin, ok: true, probe });
    } catch (err) {
      allOk = false;
      checks.push({
        handle: agentCfg.handle,
        plugin: agentCfg.plugin,
        ok: false,
        error: String(err?.message || err)
      });
    } finally {
      await plugin?.close?.().catch(() => {});
      store.close();
    }
  }
  console.log(JSON.stringify({ ok: allOk, hostLabel: config.hostLabel, relayHealth, checks }, null, 2));
  process.exit(allOk ? 0 : 1);
}

if (cmd === "run") {
  const daemon = new HostDaemon(config);
  const statuses = await daemon.start();
  console.log(
    JSON.stringify({
      event: "host_server_started",
      hostLabel: config.hostLabel,
      relayUrl: config.relayUrl,
      agents: statuses
    })
  );

  const shutdown = async () => {
    await daemon.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} else {
  console.error(`Unknown command: ${cmd}`);
  process.exit(2);
}
