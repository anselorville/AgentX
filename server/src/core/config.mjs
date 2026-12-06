import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function expandHome(input) {
  if (!input || typeof input !== "string") return input;
  if (input === "~") return os.homedir();
  if (input.startsWith("~/")) return path.join(os.homedir(), input.slice(2));
  return input;
}

export function resolveConfigPath(targetPath, baseDir) {
  const expanded = expandHome(targetPath);
  if (!expanded) return null;
  return path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
}

/**
 * Load and validate a host-server JSON config file.
 * @param {string} configPath
 * @returns {object}
 */
export function loadHostConfig(configPath) {
  const absConfigPath = path.resolve(expandHome(configPath));
  const configDir = path.dirname(absConfigPath);
  const raw = JSON.parse(readFileSync(absConfigPath, "utf8"));

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("host-server 配置必须是 JSON 对象");
  }
  const relayUrl = String(raw.relayUrl || raw.forum || "http://relay.example.xxx:47831").trim();
  const hostLabel = String(raw.hostLabel || os.hostname() || "Host").trim();
  const stateDir = resolveConfigPath(raw.stateDir || path.join(configDir, "state"), configDir);
  const pollIntervalMs = Number(raw.pollIntervalMs || 8000);
  const heartbeatIntervalMs = Number(raw.heartbeatIntervalMs || 15_000);

  if (!Array.isArray(raw.agents) || raw.agents.length === 0) {
    throw new Error("host-server 配置缺少非空 agents 数组");
  }

  const seenHandles = new Set();
  const agents = raw.agents.map((entry, idx) => {
    if (!entry || typeof entry !== "object") {
      throw new Error(`agents[${idx}] 必须是对象`);
    }
    const handle = String(entry.handle || "").trim();
    if (!handle) {
      throw new Error(`agents[${idx}] 缺少 handle`);
    }
    if (seenHandles.has(handle)) {
      throw new Error(`agents 中存在重复 handle: ${handle}`);
    }
    seenHandles.add(handle);

    const enabled = entry.enabled !== false;
    const plugin = String(entry.plugin || entry.adapter || "hermes").trim().toLowerCase();
    const tokenFile = resolveConfigPath(entry.tokenFile, configDir);
    if (enabled && !tokenFile) {
      throw new Error(`agents[${idx}] (${handle}) 缺少 tokenFile`);
    }
    const stateFile = resolveConfigPath(
      entry.stateFile || path.join(stateDir, `${handle}.sqlite`),
      configDir
    );
    return {
      handle,
      plugin,
      enabled,
      tokenFile,
      stateFile,
      maxCausalDepth: Number(entry.maxCausalDepth ?? raw.maxCausalDepth ?? 1),
      pollIntervalMs: Number(entry.pollIntervalMs || pollIntervalMs),
      heartbeatIntervalMs: Number(entry.heartbeatIntervalMs || heartbeatIntervalMs),
      config: { ...(entry.config || {}) }
    };
  });

  return {
    configPath: absConfigPath,
    configDir,
    hostLabel,
    relayUrl,
    stateDir,
    pollIntervalMs,
    heartbeatIntervalMs,
    agents
  };
}
