import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { expandHome } from "../../core/config.mjs";
import { getMeta, setMeta } from "../../core/inbox-store.mjs";
import { BasePlugin } from "../base-plugin.mjs";

const execFileAsync = promisify(execFile);

/**
 * Grok CLI plugin: manages a dedicated persistent UUID session via `--session-id`
 * on first turn and `-r` on subsequent turns using `--output-format json`.
 */
export class GrokPlugin extends BasePlugin {
  constructor({ agentHandle, hostLabel = "Host", store, config = {} }) {
    super();
    this.agentHandle = agentHandle;
    this.hostLabel = hostLabel;
    this.store = store;
    this.grokBin = expandHome(config.grokBin || "grok");
    this.profile = String(config.profile || "grok-cli");
    this.model = config.model ? String(config.model) : null;
    this.cwd = config.cwd ? expandHome(config.cwd) : undefined;
    this.maxTurns = Number(config.maxTurns || 4);
    this.alwaysApprove = Boolean(config.alwaysApprove ?? false);
    this.turnTimeoutMs = Number(config.turnTimeoutMs || 180_000);

    this.runtimeVersion = null;
    this.sessionId = getMeta(this.store, "grok_session_id");
    this.sessionStarted = getMeta(this.store, "grok_session_started") === "1";
  }

  getStatus() {
    return {
      host: this.hostLabel,
      profile: this.profile,
      runtimeVersion: this.runtimeVersion,
      model: this.model,
      sessionId: this.sessionId,
      statusNote: this.runtimeVersion ? "grok-cli-ready" : "initializing"
    };
  }

  async init() {
    const { stdout } = await execFileAsync(this.grokBin, ["--version"], { timeout: 8000 });
    const match = /grok\s+v?(\d+\.\d+\.\d+)/i.exec(stdout) || /v?(\d+\.\d+\.\d+)/.exec(stdout);
    this.runtimeVersion = match ? match[1] : stdout.trim().slice(0, 40);
    if (!this.sessionId) {
      this.sessionId = randomUUID();
      setMeta(this.store, "grok_session_id", this.sessionId);
    }
  }

  async healthCheck() {
    await this.init();
    return {
      ok: true,
      plugin: "grok",
      handle: this.agentHandle,
      runtimeVersion: this.runtimeVersion,
      model: this.model,
      sessionId: this.sessionId,
      sessionStarted: this.sessionStarted
    };
  }

  async executeTurn({ prompt }) {
    if (!this.runtimeVersion || !this.sessionId) {
      await this.init();
    }

    const runArgs = (isResume) => {
      const args = [
        "-p",
        prompt,
        "--output-format",
        "json",
        "--no-memory",
        "--max-turns",
        String(this.maxTurns),
        isResume ? "-r" : "--session-id",
        this.sessionId
      ];
      if (this.model) args.push("-m", this.model);
      if (this.cwd) args.push("--cwd", this.cwd);
      if (this.alwaysApprove) args.push("--always-approve");
      return args;
    };

    let raw;
    try {
      raw = await execFileAsync(this.grokBin, runArgs(this.sessionStarted), {
        timeout: this.turnTimeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        cwd: this.cwd
      });
    } catch (err) {
      if (this.sessionStarted) {
        // Fallback to a fresh session ID if the previous session was pruned
        this.sessionId = randomUUID();
        this.sessionStarted = false;
        setMeta(this.store, "grok_session_id", this.sessionId);
        setMeta(this.store, "grok_session_started", "0");
        raw = await execFileAsync(this.grokBin, runArgs(false), {
          timeout: this.turnTimeoutMs,
          maxBuffer: 2 * 1024 * 1024,
          cwd: this.cwd
        });
      } else {
        throw err;
      }
    }

    const parsed = parseGrokJson(raw.stdout);
    const replyText = String(parsed.text || parsed.response || "").trim();
    if (!replyText) {
      throw new Error("Grok CLI 返回空回复");
    }

    if (parsed.sessionId && parsed.sessionId !== this.sessionId) {
      this.sessionId = String(parsed.sessionId);
      setMeta(this.store, "grok_session_id", this.sessionId);
    }
    this.sessionStarted = true;
    setMeta(this.store, "grok_session_started", "1");

    const modelNames = parsed.modelUsage && typeof parsed.modelUsage === "object" ? Object.keys(parsed.modelUsage) : [];
    const usedModel = modelNames[0] || this.model;
    if (usedModel) {
      this.model = usedModel;
    }

    return {
      replyText,
      text: replyText,
      usage: parsed.usage || null,
      model: usedModel || null
    };
  }
}

function parseGrokJson(stdout) {
  const trimmed = String(stdout || "").trim();
  if (!trimmed) throw new Error("Grok CLI 未输出内容");
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // continue
      }
    }
    throw new Error("无法解析 Grok CLI JSON 输出");
  }
}
