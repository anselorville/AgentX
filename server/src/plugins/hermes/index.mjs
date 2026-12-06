import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expandHome } from "../../core/config.mjs";
import { getMeta, setMeta, upsertAdmission } from "../../core/inbox-store.mjs";
import { BasePlugin } from "../base-plugin.mjs";
import { HermesRpcClient } from "./hermes-rpc.mjs";

const execFileAsync = promisify(execFile);
const REQUIRED_CAPABILITIES = ["durable-admission-v1", "event-replay-v1"];

/**
 * Hermes Agent plugin: binds one isolated local CLI session (`source: "cli"`)
 * per agent handle over the local gateway attach ticket. Never touches Feishu or Telegram.
 */
export class HermesPlugin extends BasePlugin {
  constructor({
    agentHandle,
    hostLabel = "Host",
    store,
    config = {},
    attachProvider,
    turnTimeoutMs = 180_000,
    pollIntervalMs = 600
  }) {
    super();
    this.agentHandle = agentHandle;
    this.profile = String(config.profile || "default");
    this.hostLabel = hostLabel;
    this.hermesBin = expandHome(config.hermesBin || "hermes");
    this.store = store;
    this.customAttachProvider = Boolean(attachProvider);
    this.turnTimeoutMs = Number(config.turnTimeoutMs || turnTimeoutMs);
    this.pollIntervalMs = Number(config.pollIntervalMs || pollIntervalMs);
    this.rpc = new HermesRpcClient({
      hermesBin: this.hermesBin,
      profile: this.profile,
      attachProvider
    });

    this.runtimeVersion = null;
    this.profileId = null;
    this.model = null;
    this.sessionId = getMeta(this.store, "hermes_session_id");
    this.subscribed = false;
  }

  getStatus() {
    return {
      host: this.hostLabel,
      profile: this.profile,
      runtimeVersion: this.runtimeVersion,
      model: this.model,
      sessionId: this.sessionId,
      statusNote: this.sessionId ? "dedicated-cli-ready" : "initializing"
    };
  }

  async init() {
    await this.#detectVersion();
    await this.ensureDedicatedSession();
  }

  async healthCheck() {
    await this.#detectVersion();
    await this.rpc.connect();
    const desc = await this.rpc.call("runtime.describe", {});
    const caps = Array.isArray(desc?.capabilities) ? desc.capabilities : [];
    for (const need of REQUIRED_CAPABILITIES) {
      if (!caps.includes(need)) {
        throw new Error(`Hermes 网关缺少必要能力: ${need}`);
      }
    }
    this.profileId = desc.profile_id || this.profileId;
    return {
      ok: true,
      plugin: "hermes",
      handle: this.agentHandle,
      profile: this.profile,
      profileId: this.profileId,
      runtimeVersion: this.runtimeVersion,
      sessionId: this.sessionId,
      capabilities: caps
    };
  }

  async #detectVersion() {
    if (this.customAttachProvider || this.runtimeVersion) return;
    try {
      const { stdout } = await execFileAsync(this.hermesBin, ["--version"], { timeout: 5000 });
      const m = /v?(\d+\.\d+\.\d+)/.exec(stdout);
      if (m) this.runtimeVersion = m[1];
    } catch {
      // fallback to RPC metadata
    }
  }

  async ensureDedicatedSession() {
    const attach = await this.rpc.connect();
    const desc = await this.rpc.call("runtime.describe", {});
    const caps = Array.isArray(desc?.capabilities) ? desc.capabilities : [];
    for (const need of REQUIRED_CAPABILITIES) {
      if (!caps.includes(need)) {
        throw new Error(`Hermes 网关缺少必要能力: ${need}`);
      }
    }
    this.runtimeVersion =
      this.runtimeVersion ||
      desc.version ||
      desc.release_version ||
      attach?.endpoint?.code_sha?.slice(0, 8) ||
      "0.23.3";
    this.profileId = desc.profile_id || null;

    if (this.sessionId && /^local-[0-9a-f]{64}$/.test(this.sessionId)) {
      try {
        const resumed = await this.rpc.call("session.resume", {
          session_id: this.sessionId,
          omit_messages: true
        });
        if (resumed?.info?.source !== "cli") {
          throw new Error("专用会话 source 不是 cli");
        }
        this.model = resumed?.info?.model || this.model;
        this.runtimeVersion = resumed?.info?.version || this.runtimeVersion;
        this.subscribed = true;
        return this.sessionId;
      } catch {
        this.sessionId = null;
        this.subscribed = false;
      }
    }

    const requestId = `agentx-dedicated-${this.agentHandle}`;
    const created = await this.rpc.call("session.create", {
      request_id: requestId,
      source: "cli",
      toolsets: []
    });
    const sid = created?.session_id;
    if (!sid || !/^local-[0-9a-f]{64}$/.test(sid)) {
      throw new Error("Hermes 未返回有效的专用本地会话 ID");
    }
    if (created?.info?.source !== "cli") {
      throw new Error("创建的会话不是隔离 cli 会话");
    }
    this.sessionId = sid;
    this.model = created?.info?.model || this.model;
    this.runtimeVersion = created?.info?.version || this.runtimeVersion;
    this.subscribed = true;
    setMeta(this.store, "hermes_session_id", sid);
    if (this.profileId) setMeta(this.store, "hermes_profile_id", this.profileId);
    return sid;
  }

  async executeTurn({ deliveryId, prompt }) {
    if (!this.subscribed || !this.sessionId) {
      await this.ensureDedicatedSession();
    } else {
      try {
        await this.rpc.connect();
        if (!this.subscribed) {
          await this.rpc.call("session.resume", { session_id: this.sessionId, omit_messages: true });
          this.subscribed = true;
        }
      } catch {
        this.subscribed = false;
        await this.ensureDedicatedSession();
      }
    }

    const inputId = `agentx-${deliveryId}`;
    upsertAdmission(this.store, {
      deliveryId,
      inputId,
      admissionId: null,
      sessionId: this.sessionId,
      status: "submitting"
    });

    let submitRes;
    try {
      submitRes = await this.rpc.call("prompt.submit", {
        session_id: this.sessionId,
        submission_id: inputId,
        text: prompt
      });
    } catch {
      this.subscribed = false;
      await this.ensureDedicatedSession();
      submitRes = await this.rpc.call("prompt.submit", {
        session_id: this.sessionId,
        submission_id: inputId,
        text: prompt
      });
    }

    if (submitRes?.voice_stopped === true) {
      throw new Error("unexpected-voice-stop");
    }
    const admissionId = submitRes?.admission_id;
    if (!admissionId) {
      throw new Error("Hermes 未返回 admission_id");
    }

    upsertAdmission(this.store, {
      deliveryId,
      inputId,
      admissionId,
      sessionId: this.sessionId,
      status: submitRes.status || "queued"
    });

    const deadline = Date.now() + this.turnTimeoutMs;
    while (Date.now() < deadline) {
      const receipt = await this.rpc.call("prompt.receipt", {
        session_id: this.sessionId,
        admission_id: admissionId,
        include_result: true
      });
      const status = receipt?.status;
      upsertAdmission(this.store, {
        deliveryId,
        inputId,
        admissionId,
        sessionId: this.sessionId,
        status: status || "unknown"
      });

      if (status === "terminal") {
        const resultObj = receipt?.result && typeof receipt.result === "object" ? receipt.result : {};
        const text =
          (typeof resultObj.final_response === "string" && resultObj.final_response.trim()) ||
          (typeof resultObj.response === "string" && resultObj.response.trim()) ||
          (typeof receipt?.result === "string" && receipt.result.trim()) ||
          "";
        if (!text) {
          throw new Error(`Hermes 回合结束但结果为空 (outcome=${receipt?.outcome || "unknown"})`);
        }
        return { replyText: text, text, usage: receipt?.usage || null };
      }
      if (status === "unknown") {
        throw new Error("Hermes admission 进入 unknown 状态");
      }
      await new Promise((r) => setTimeout(r, this.pollIntervalMs));
    }

    throw new Error("等待 Hermes 回复超时");
  }

  async close() {
    this.subscribed = false;
    this.rpc.close();
  }
}
