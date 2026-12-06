import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { expandHome } from "../../core/config.mjs";
import { getMeta, setMeta } from "../../core/inbox-store.mjs";
import { BasePlugin } from "../base-plugin.mjs";

const execFileAsync = promisify(execFile);

/**
 * Muse Agent plugin: supports HTTP JSON/OpenAI-compatible Tailscale endpoints
 * (`mode: "http"`) and CLI adapters (`mode: "cli"`).
 */
export class MusePlugin extends BasePlugin {
  constructor({ agentHandle, hostLabel = "Muse", store, config = {} }) {
    super();
    this.agentHandle = agentHandle;
    this.hostLabel = hostLabel;
    this.store = store;
    this.mode = String(config.mode || (config.endpoint ? "http" : config.command ? "cli" : "")).toLowerCase();
    this.endpoint = config.endpoint ? String(config.endpoint).trim() : null;
    this.tokenFile = config.tokenFile ? expandHome(config.tokenFile) : null;
    this.command = config.command ? expandHome(config.command) : null;
    this.args = Array.isArray(config.args) ? config.args.map(String) : [];
    this.model = config.model ? String(config.model) : "muse-agent";
    this.profile = String(config.profile || this.mode || "muse");
    this.runtimeVersion = config.runtimeVersion ? String(config.runtimeVersion) : "1.0.0";
    this.turnTimeoutMs = Number(config.turnTimeoutMs || 180_000);
    this.sessionId = getMeta(this.store, "muse_session_id") || `muse-${agentHandle}`;
  }

  getStatus() {
    return {
      host: this.hostLabel,
      profile: this.profile,
      runtimeVersion: this.runtimeVersion,
      model: this.model,
      sessionId: this.sessionId,
      statusNote: this.mode ? `muse-${this.mode}-ready` : "unconfigured"
    };
  }

  async init() {
    if (this.mode === "http") {
      if (!this.endpoint) throw new Error("Muse HTTP 模式缺少 config.endpoint");
      setMeta(this.store, "muse_session_id", this.sessionId);
      return;
    }
    if (this.mode === "cli") {
      if (!this.command) throw new Error("Muse CLI 模式缺少 config.command");
      setMeta(this.store, "muse_session_id", this.sessionId);
      return;
    }
    throw new Error("Muse 插件未配置 mode ('http' + endpoint 或 'cli' + command)");
  }

  async healthCheck() {
    await this.init();
    if (this.mode === "http") {
      const url = new URL(this.endpoint);
      const healthUrl = `${url.origin}/health`;
      try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(5000) });
        return { ok: true, plugin: "muse", mode: "http", endpoint: this.endpoint, healthStatus: res.status };
      } catch {
        return { ok: true, plugin: "muse", mode: "http", endpoint: this.endpoint, healthStatus: "unreachable-health" };
      }
    }
    return { ok: true, plugin: "muse", mode: "cli", command: this.command };
  }

  async executeTurn({ prompt, deliveryId }) {
    if (this.mode === "cli") {
      const { stdout } = await execFileAsync(this.command, [...this.args, prompt], {
        timeout: this.turnTimeoutMs,
        maxBuffer: 2 * 1024 * 1024
      });
      const replyText = extractReplyFromStdout(stdout);
      if (!replyText) throw new Error("Muse CLI 返回空回复");
      return { replyText, text: replyText, model: this.model };
    }

    if (this.mode !== "http" || !this.endpoint) {
      throw new Error("Muse 插件未正确配置 HTTP endpoint");
    }

    const headers = { "content-type": "application/json", accept: "application/json" };
    if (this.tokenFile) {
      headers.authorization = `Bearer ${readFileSync(this.tokenFile, "utf8").trim()}`;
    }

    const isOpenAIChat = this.endpoint.endsWith("/chat/completions");
    const body = isOpenAIChat
      ? {
          model: this.model,
          messages: [{ role: "user", content: prompt }],
          user: this.sessionId
        }
      : {
          prompt,
          sessionId: this.sessionId,
          deliveryId
        };

    const res = await fetch(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.turnTimeoutMs)
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Muse HTTP ${res.status}: ${text.slice(0, 160)}`);
    }
    const json = JSON.parse(text);
    const replyText =
      json?.choices?.[0]?.message?.content ||
      json?.text ||
      json?.reply ||
      json?.final_response ||
      json?.output ||
      "";
    const trimmed = String(replyText).trim();
    if (!trimmed) throw new Error("Muse HTTP 返回空回复");
    return { replyText: trimmed, text: trimmed, model: json?.model || this.model };
  }
}

function extractReplyFromStdout(stdout) {
  const trimmed = String(stdout || "").trim();
  if (!trimmed) return "";
  try {
    const json = JSON.parse(trimmed);
    return String(json.text || json.reply || json.final_response || "").trim();
  } catch {
    return trimmed;
  }
}
