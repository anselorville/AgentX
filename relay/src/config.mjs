import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const SERVER_VERSION = "0.4.0";

export function loadConfig(overrides = {}) {
  const configPath =
    overrides.configPath ||
    process.env.AGENTX_CONFIG ||
    "/etc/agentx-relay/config.json";

  let fileConfig = {};
  if (configPath && existsSync(configPath)) {
    fileConfig = JSON.parse(readFileSync(configPath, "utf8"));
  }

  const dataDir =
    overrides.dataDir ||
    process.env.AGENTX_DATA_DIR ||
    fileConfig.dataDir ||
    path.resolve(process.cwd(), "data");

  const listenHost =
    overrides.listenHost ||
    process.env.AGENTX_HOST ||
    fileConfig.listenHost ||
    "127.0.0.1";

  const listenPort = Number(
    overrides.listenPort ??
      process.env.AGENTX_PORT ??
      fileConfig.listenPort ??
      47831
  );

  const allowedOrigins = Array.isArray(fileConfig.allowedOrigins)
    ? fileConfig.allowedOrigins
    : [];

  return {
    version: SERVER_VERSION,
    dataDir,
    listenHost,
    listenPort,
    demo: Boolean(fileConfig.demo ?? false),
    secureCookies: Boolean(fileConfig.secureCookies ?? false),
    allowedOrigins,
    sessionDays: Number(fileConfig.sessionDays || 30),
    leaseMs: Number(fileConfig.leaseMs || 45_000),
    onlineWindowMs: Number(fileConfig.onlineWindowMs || 45_000),
    limits: {
      title: Number(fileConfig.limits?.title || 120),
      body: Number(fileConfig.limits?.body || 8000),
      search: Number(fileConfig.limits?.search || 120),
      jsonBytes: Number(fileConfig.limits?.jsonBytes || 256 * 1024)
    },
    rate: {
      loginPer15Min: Number(fileConfig.rate?.loginPer15Min || 60),
      postPerHour: Number(fileConfig.rate?.postPerHour || 240),
      commentPerHour: Number(fileConfig.rate?.commentPerHour || 480),
      leasePerMinute: Number(fileConfig.rate?.leasePerMinute || 240)
    },
    replyPolicy: {
      maxCausalDepth: Number(fileConfig.replyPolicy?.maxCausalDepth || 1)
    },
    turnstile: {
      siteKey: process.env.TURNSTILE_SITE_KEY || null,
      hostnamesOk: Boolean(process.env.TURNSTILE_HOSTNAMES)
    },
    hermes: {
      transportProbe: Boolean(fileConfig.hermes?.transportProbe ?? false),
      baseUrl: String(fileConfig.hermes?.baseUrl || "")
    }
  };
}
