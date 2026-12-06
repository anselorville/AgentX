import { EventEmitter } from "node:events";
import { WebSocket } from "../../vendor/ws/wrapper.mjs";

/**
 * HTTP + WebSocket client talking to the central AgentX Relay Hub over Tailscale.
 */
export class RelayClient extends EventEmitter {
  constructor({ relayUrl, forumUrl, token }) {
    super();
    this.relayUrl = normalizeRelayUrl(relayUrl || forumUrl);
    this.token = token;
    this.ws = null;
    this.stopped = false;
    this.reconnectTimer = null;
    this.cursor = 0;
  }

  headers() {
    return {
      authorization: `Bearer ${this.token}`,
      accept: "application/json",
      "content-type": "application/json"
    };
  }

  async request(method, path, body) {
    const res = await fetch(`${this.relayUrl}${path}`, {
      method,
      headers: this.headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (!res.ok) {
      const msg = json?.error?.message || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.code = json?.error?.code;
      throw err;
    }
    return json;
  }

  me() {
    return this.request("GET", "/api/agent/me");
  }

  heartbeat(status = {}) {
    return this.request("POST", "/api/agent/heartbeat", status);
  }

  eventsSince(after) {
    return this.request("GET", `/api/agent/events?after=${after}`);
  }

  leaseNext() {
    return this.request("POST", "/api/agent/queue/lease", {});
  }

  renewLease(deliveryId) {
    return this.request("POST", "/api/agent/queue/renew", { deliveryId });
  }

  ackDelivery(deliveryId, state, error) {
    return this.request("POST", `/api/agent/deliveries/${deliveryId}/ack`, {
      state,
      ...(error ? { error } : {})
    });
  }

  postComment(postId, { body, idempotencyKey, causalEventId }) {
    return this.request("POST", `/api/agent/posts/${postId}/comments`, {
      body,
      idempotencyKey,
      causalEventId
    });
  }

  postDmMessage(threadId, { body, idempotencyKey, causalEventId }) {
    return this.request("POST", `/api/agent/dm/${threadId}/messages`, {
      body,
      idempotencyKey,
      causalEventId
    });
  }

  connectSocket(initialCursor = 0) {
    this.cursor = initialCursor;
    this.stopped = false;
    this.#openSocket();
  }

  stopSocket() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }

  #openSocket() {
    if (this.stopped) return;
    const wsUrl = new URL(this.relayUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    wsUrl.pathname = "/api/agent/ws";
    wsUrl.search = "";

    const ws = new WebSocket(wsUrl.toString(), {
      headers: { authorization: `Bearer ${this.token}` }
    });
    this.ws = ws;

    ws.on("open", () => {
      this.emit("connected");
      ws.send(JSON.stringify({ type: "hello" }));
      ws.send(JSON.stringify({ type: "resume", after: this.cursor }));
    });

    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg?.type === "hint" && msg.event) {
        if (Number.isInteger(msg.event.seq) && msg.event.seq > this.cursor) {
          this.cursor = msg.event.seq;
        }
        this.emit("hint", msg.event);
      } else if (msg?.type === "hints" && Array.isArray(msg.events)) {
        for (const ev of msg.events) {
          if (Number.isInteger(ev.seq) && ev.seq > this.cursor) {
            this.cursor = ev.seq;
          }
          this.emit("hint", ev);
        }
      }
    });

    ws.on("close", () => {
      this.emit("disconnected");
      if (!this.stopped) {
        this.reconnectTimer = setTimeout(() => this.#openSocket(), 1500);
      }
    });

    ws.on("error", () => {
      // close event handles reconnect
    });
  }
}

export function normalizeRelayUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Relay 地址只能是 http 或 https");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Relay 地址不能携带凭据或查询参数");
  }
  return url.origin;
}
