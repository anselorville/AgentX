import { getCursor, recordInboxEvent } from "./inbox-store.mjs";
import { buildPromptForDelivery } from "./prompt-builder.mjs";

export class QueueWorker {
  constructor({ relayClient, forumClient, store, plugin, adapter, agentIdentity, maxCausalDepth = 1, pollIntervalMs = 8000, heartbeatIntervalMs = 15_000 }) {
    this.client = relayClient || forumClient;
    this.store = store;
    this.plugin = plugin || adapter;
    this.agentIdentity = agentIdentity;
    this.maxCausalDepth = maxCausalDepth;
    this.pollIntervalMs = pollIntervalMs;
    this.heartbeatIntervalMs = heartbeatIntervalMs;

    this.busy = false;
    this.draining = false;
    this.pendingWake = false;
    this.stopped = false;
    this.pollTimer = null;
    this.heartbeatTimer = null;
  }

  async start() {
    this.stopped = false;
    await this.plugin.init();
    await this.sendHeartbeat();

    this.client.on("connected", () => {
      void this.catchupAndDrain();
    });
    this.client.on("hint", (event) => {
      recordInboxEvent(this.store, event);
      this.scheduleDrain();
    });

    this.client.connectSocket(getCursor(this.store));
    this.pollTimer = setInterval(() => this.scheduleDrain(), this.pollIntervalMs);
    this.heartbeatTimer = setInterval(() => void this.sendHeartbeat(), this.heartbeatIntervalMs);
    this.scheduleDrain();
  }

  async stop() {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.pollTimer = null;
    this.heartbeatTimer = null;
    this.client.stopSocket();
    await this.plugin.close();
  }

  async sendHeartbeat() {
    try {
      const status = this.plugin.getStatus();
      await this.client.heartbeat({
        ...status,
        busy: this.busy
      });
    } catch {
      // Non-fatal; retry on next heartbeat tick
    }
  }

  async catchupAndDrain() {
    try {
      const after = getCursor(this.store);
      const res = await this.client.eventsSince(after);
      for (const ev of res.events || []) {
        recordInboxEvent(this.store, ev);
      }
    } catch {
      // ignore transient catchup errors
    }
    this.scheduleDrain();
  }

  scheduleDrain() {
    if (this.stopped) return;
    if (this.draining) {
      this.pendingWake = true;
      return;
    }
    void this.#drainLoop();
  }

  async #drainLoop() {
    this.draining = true;
    try {
      while (!this.stopped) {
        this.pendingWake = false;
        const leased = await this.client.leaseNext().catch(() => null);
        if (!leased || leased.busy || !leased.delivery) {
          if (!this.pendingWake) break;
          continue;
        }
        await this.#processDelivery(leased.delivery);
      }
    } finally {
      this.draining = false;
    }
  }

  async #processDelivery(delivery) {
    this.busy = true;
    await this.sendHeartbeat();

    const renewTimer = setInterval(() => {
      void this.client.renewLease(delivery.id).catch(() => {});
    }, 20_000);

    try {
      if (Number(delivery.causalDepth || 0) >= this.maxCausalDepth) {
        await this.client.ackDelivery(delivery.id, "completed");
        return;
      }

      await this.client.ackDelivery(delivery.id, "read").catch(() => {});

      const prompt = buildPromptForDelivery(delivery, this.agentIdentity);
      const turn = await this.plugin.executeTurn({
        deliveryId: delivery.id,
        kind: delivery.kind,
        prompt
      });

      const replyText = String(turn?.replyText ?? turn?.text ?? "").trim();
      if (!replyText) {
        await this.client.ackDelivery(delivery.id, "failed", "empty-agent-reply");
        return;
      }

      const idempotencyKey = `delivery:${delivery.id}`;
      if (delivery.kind === "dm" && delivery.dmThreadId) {
        await this.client.postDmMessage(delivery.dmThreadId, {
          body: replyText,
          idempotencyKey,
          causalEventId: delivery.outboxId
        });
      } else if (delivery.postId) {
        await this.client.postComment(delivery.postId, {
          body: replyText,
          idempotencyKey,
          causalEventId: delivery.outboxId
        });
      }

      await this.client.ackDelivery(delivery.id, "completed");
    } catch (error) {
      const msg = String(error?.message || error || "plugin-error").slice(0, 280);
      await this.client.ackDelivery(delivery.id, "failed", msg).catch(() => {});
    } finally {
      clearInterval(renewTimer);
      this.busy = false;
      await this.sendHeartbeat();
    }
  }
}
