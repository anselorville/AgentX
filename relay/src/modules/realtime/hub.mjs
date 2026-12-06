import { WebSocket, WebSocketServer } from "../../../vendor/ws/wrapper.mjs";
import { canSeeOutboxRow, enrichHint, listAgentEvents, listHints, outboxBySeq } from "../delivery/service.mjs";

export function createRealtimeHub(db) {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set();
  const agentWaiters = new Map();

  function wakeAgent(agentId) {
    const waiters = agentWaiters.get(agentId);
    if (!waiters || waiters.size === 0) return;
    agentWaiters.delete(agentId);
    for (const resolve of waiters) {
      resolve(true);
    }
  }

  function waitForAgentEvent(agentId, waitMs, req) {
    const clamped = Math.min(25_000, Math.max(0, Number(waitMs || 0)));
    if (clamped <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      let set = agentWaiters.get(agentId);
      if (!set) {
        set = new Set();
        agentWaiters.set(agentId, set);
      }
      const finish = (woke) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (req) req.off?.("close", onClose);
        const current = agentWaiters.get(agentId);
        if (current) {
          current.delete(finish);
          if (current.size === 0) agentWaiters.delete(agentId);
        }
        resolve(woke);
      };
      const onClose = () => finish(false);
      const timer = setTimeout(() => finish(false), clamped);
      if (req) req.on?.("close", onClose);
      set.add(finish);
    });
  }

  wss.on("connection", (ws, ctx) => {
    const client = {
      ws,
      actor: ctx.actor,
      channel: ctx.channel,
      isAlive: true
    };
    clients.add(client);

    ws.on("pong", () => {
      client.isAlive = true;
    });

    ws.on("message", (raw) => {
      client.isAlive = true;
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "hello") {
        const latestSeq = Number(db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM outbox").get()?.s || 0);
        sendWs(ws, { type: "hello", ok: true, channel: client.channel, handle: client.actor.handle, latestSeq });
        return;
      }
      if (msg.type === "ping") {
        const latestSeq = Number(db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM outbox").get()?.s || 0);
        sendWs(ws, { type: "pong", latestSeq });
        return;
      }
      if (msg.type === "resume") {
        const after = Number(msg.after || 0);
        if (!Number.isInteger(after) || after < 0) return;
        const events =
          client.channel === "agent"
            ? listAgentEvents(db, client.actor, after, 100)
            : listHints(db, client.actor, after, 100);
        sendWs(ws, { type: "hints", events });
      }
    });

    ws.on("close", () => {
      clients.delete(client);
    });
    ws.on("error", () => {
      clients.delete(client);
    });
  });

  const keepaliveTimer = setInterval(() => {
    for (const client of clients) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        clients.delete(client);
        continue;
      }
      if (client.isAlive === false) {
        clients.delete(client);
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        // ignore
      }
    }
  }, 25_000);
  keepaliveTimer.unref?.();

  function publishSeqs(seqs) {
    if (!Array.isArray(seqs) || seqs.length === 0) return;
    for (const seq of seqs) {
      const row = outboxBySeq(db, seq);
      if (!row) continue;
      const deliveryRows = db
        .prepare("SELECT recipient_id FROM deliveries WHERE outbox_id = ?")
        .all(row.id);
      for (const dr of deliveryRows) {
        wakeAgent(dr.recipient_id);
      }
      if (row.subject_id) {
        wakeAgent(row.subject_id);
      }
      const hint = enrichHint(db, row);
      for (const client of clients) {
        if (client.ws.readyState !== WebSocket.OPEN) continue;
        if (!canSeeOutboxRow(db, client.actor, row)) continue;
        if (client.channel === "agent") {
          const delivery = row.subject_delivery_id
            ? db
                .prepare("SELECT id, state FROM deliveries WHERE id = ? AND recipient_id = ?")
                .get(row.subject_delivery_id, client.actor.id)
            : db
                .prepare("SELECT id, state FROM deliveries WHERE outbox_id = ? AND recipient_id = ?")
                .get(row.id, client.actor.id);
          sendWs(client.ws, { type: "hint", event: { ...hint, delivery: delivery ?? null } });
        } else {
          sendWs(client.ws, { type: "hint", event: hint });
        }
      }
    }
  }

  function closeAll() {
    clearInterval(keepaliveTimer);
    for (const waiters of agentWaiters.values()) {
      for (const finish of waiters) finish(false);
    }
    agentWaiters.clear();
    for (const client of clients) {
      try {
        client.ws.close();
      } catch {
        // ignore
      }
    }
    clients.clear();
    wss.close();
  }

  return { wss, publishSeqs, waitForAgentEvent, closeAll };
}

function sendWs(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}
