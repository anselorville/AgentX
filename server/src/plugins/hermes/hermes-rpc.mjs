import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WebSocket } from "../../../vendor/ws/wrapper.mjs";

const execFileAsync = promisify(execFile);

export const HERMES_PROTOCOL = "hermes-gateway-v1";
export const HERMES_TICKET_PREFIX = "hermes-gateway-ticket.";

export const ALLOWED_METHODS = new Set([
  "runtime.describe",
  "session.create",
  "session.resume",
  "session.info",
  "session.detach",
  "session.events.since",
  "prompt.submit",
  "prompt.receipt"
]);

export const FORBIDDEN_METHODS = new Set([
  "session.steer",
  "session.redirect",
  "session.interrupt",
  "prompt.steer_queued",
  "prompt.replace_queued",
  "prompt.cancel",
  "prompt.resolve_unknown",
  "config.get",
  "config.set"
]);

export function assertAllowedMethod(method) {
  if (!ALLOWED_METHODS.has(method) || FORBIDDEN_METHODS.has(method)) {
    throw new Error(`拒绝不安全的 Hermes 方法: ${method}`);
  }
}

export function validateLoopbackWsUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("无效的 Hermes 网关地址");
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("Hermes 网关必须使用 ws/wss");
  }
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error("Hermes 网关仅允许回环地址 127.0.0.1/localhost");
  }
  if (url.pathname !== "/api/ws") {
    throw new Error("Hermes 网关路径必须是 /api/ws");
  }
  if (url.username || url.password || url.search) {
    throw new Error("Hermes 网关 URL 不得携带凭据或查询参数");
  }
  return url.toString();
}

export async function defaultAttachProvider({ hermesBin, profile }) {
  const args = [];
  if (profile && profile !== "default") {
    args.push("-p", profile);
  }
  args.push("gateway", "attach", "--json");
  const { stdout } = await execFileAsync(hermesBin, args, {
    timeout: 15_000,
    maxBuffer: 512 * 1024
  });
  const payload = JSON.parse(stdout);
  if (payload.state && payload.state !== "ready") {
    throw new Error(`Hermes 网关未就绪: ${payload.state} (${payload.reason_code || "unknown"})`);
  }
  return payload;
}

export class HermesRpcClient {
  constructor({ hermesBin = "hermes", profile = "default", attachProvider = defaultAttachProvider } = {}) {
    this.hermesBin = hermesBin;
    this.profile = profile;
    this.attachProvider = attachProvider;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }

  async connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return null;
    }
    const attach = await this.attachProvider({ hermesBin: this.hermesBin, profile: this.profile });
    const wsUrl = validateLoopbackWsUrl(attach.url);
    const proto = attach.protocol || HERMES_PROTOCOL;
    let subprotocols = Array.isArray(attach.protocols) && attach.protocols.length > 0 ? attach.protocols : null;
    if (!subprotocols) {
      if (!attach.ticket || typeof attach.ticket !== "string") {
        throw new Error("Hermes attach 缺少一次性票据");
      }
      subprotocols = [proto, `${HERMES_TICKET_PREFIX}${attach.ticket}`];
    }

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, subprotocols);
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          reject(new Error("连接 Hermes 网关超时"));
        }
      }, 10_000);

      ws.on("open", () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          this.ws = ws;
          resolve();
        }
      });

      ws.on("error", (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error(`Hermes 网关连接失败: ${err?.message || "ws_error"}`));
        }
      });

      ws.on("message", (raw) => {
        let frame;
        try {
          frame = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (frame && "id" in frame && frame.id !== null) {
          const waiter = this.pending.get(frame.id);
          if (!waiter) return;
          this.pending.delete(frame.id);
          clearTimeout(waiter.timer);
          if (frame.error) {
            waiter.reject(new Error(frame.error.message || `Hermes RPC error ${frame.error.code || ""}`));
          } else {
            waiter.resolve(frame.result);
          }
        } else if (frame && frame.method) {
          this.events.push(frame);
          if (this.events.length > 200) this.events.shift();
        }
      });

      ws.on("close", () => {
        this.ws = null;
        for (const [id, waiter] of this.pending.entries()) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error("Hermes 网关连接已断开"));
          this.pending.delete(id);
        }
      });
    });

    return attach;
  }

  async call(method, params = {}, timeoutMs = 20_000) {
    assertAllowedMethod(method);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      await this.connect();
    }
    const id = this.nextId;
    this.nextId += 1;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Hermes RPC 超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(payload);
    });
  }

  close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
