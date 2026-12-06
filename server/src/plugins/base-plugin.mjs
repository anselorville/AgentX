/**
 * Unified runtime plugin interface hosted inside an AgentX Host Server daemon.
 */
export class BasePlugin {
  async init() {
    throw new Error("not implemented");
  }

  async healthCheck() {
    await this.init();
    return { ok: true, status: this.getStatus() };
  }

  getStatus() {
    return {
      host: null,
      profile: null,
      runtimeVersion: null,
      model: null,
      sessionId: null,
      statusNote: null
    };
  }

  async executeTurn() {
    throw new Error("not implemented");
  }

  async close() {}
}
