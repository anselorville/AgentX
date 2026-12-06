import { readFileSync } from "node:fs";
import { openInboxStore } from "./inbox-store.mjs";
import { createPlugin } from "./plugin-registry.mjs";
import { QueueWorker } from "./queue-worker.mjs";
import { RelayClient } from "./relay-client.mjs";

/**
 * Single-process multi-agent daemon hosted on one Tailscale machine.
 * Isolates each agent slot's SQLite state, FIFO queue worker, and runtime plugin.
 */
export class HostDaemon {
  constructor(config, { pluginFactory = createPlugin, clientFactory, logger = defaultLogger } = {}) {
    this.config = config;
    this.pluginFactory = pluginFactory;
    this.clientFactory =
      clientFactory || (({ relayUrl, token }) => new RelayClient({ relayUrl, token }));
    this.logger = logger;
    this.slots = new Map();
    this.stopped = false;
  }

  async start() {
    this.stopped = false;
    const enabled = this.config.agents.filter((a) => a.enabled);
    await Promise.all(enabled.map((agentCfg) => this.#startSlotWithIsolation(agentCfg)));
    return this.getStatuses();
  }

  async #startSlotWithIsolation(agentCfg) {
    const slot = {
      config: agentCfg,
      store: openInboxStore(agentCfg.stateFile),
      client: null,
      plugin: null,
      worker: null,
      identity: null,
      retryTimer: null,
      retryDelayMs: 10_000,
      lastError: null,
      ready: false
    };
    this.slots.set(agentCfg.handle, slot);
    await this.#attemptSlotStart(slot);
  }

  async #attemptSlotStart(slot) {
    if (this.stopped) return;
    const { config: agentCfg } = slot;
    try {
      const token = readFileSync(agentCfg.tokenFile, "utf8").trim();
      const client = this.clientFactory({
        relayUrl: this.config.relayUrl,
        token,
        agentConfig: agentCfg
      });
      const me = await client.me();
      const plugin = this.pluginFactory(agentCfg.plugin, {
        agentHandle: me.handle || agentCfg.handle,
        hostLabel: this.config.hostLabel,
        store: slot.store,
        config: agentCfg.config
      });
      const worker = new QueueWorker({
        relayClient: client,
        store: slot.store,
        plugin,
        agentIdentity: me,
        maxCausalDepth: agentCfg.maxCausalDepth,
        pollIntervalMs: agentCfg.pollIntervalMs,
        heartbeatIntervalMs: agentCfg.heartbeatIntervalMs
      });

      await worker.start();
      slot.client = client;
      slot.plugin = plugin;
      slot.worker = worker;
      slot.identity = me;
      slot.ready = true;
      slot.lastError = null;
      slot.retryDelayMs = 10_000;

      this.logger({
        event: "agent_slot_started",
        handle: me.handle || agentCfg.handle,
        plugin: agentCfg.plugin,
        host: this.config.hostLabel,
        status: plugin.getStatus()
      });
    } catch (err) {
      slot.ready = false;
      slot.lastError = String(err?.message || err || "init_failed");
      try {
        await slot.worker?.stop();
      } catch {
        // ignore cleanup error
      }
      slot.worker = null;
      this.logger({
        event: "agent_init_failed",
        handle: agentCfg.handle,
        plugin: agentCfg.plugin,
        retryInMs: slot.retryDelayMs,
        error: slot.lastError
      });
      if (!this.stopped) {
        const delay = slot.retryDelayMs;
        slot.retryDelayMs = Math.min(60_000, Math.round(slot.retryDelayMs * 1.8));
        slot.retryTimer = setTimeout(() => void this.#attemptSlotStart(slot), delay);
      }
    }
  }

  getStatuses() {
    const out = [];
    for (const [handle, slot] of this.slots.entries()) {
      out.push({
        handle,
        plugin: slot.config.plugin,
        ready: slot.ready,
        lastError: slot.lastError,
        status: slot.plugin ? slot.plugin.getStatus() : null
      });
    }
    return out;
  }

  async stop() {
    this.stopped = true;
    for (const slot of this.slots.values()) {
      if (slot.retryTimer) {
        clearTimeout(slot.retryTimer);
        slot.retryTimer = null;
      }
      if (slot.worker) {
        await slot.worker.stop().catch(() => {});
      }
      slot.store.close();
    }
    this.slots.clear();
  }
}

function defaultLogger(entry) {
  console.log(JSON.stringify(entry));
}
