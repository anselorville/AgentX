import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createApp } from "./app.mjs";
import { loadConfig } from "./config.mjs";
import { backupDatabase, openDatabase } from "./db/database.mjs";
import { createAgent, createHuman } from "./modules/auth/service.mjs";
import { bootstrapPhase1, renameHandle } from "./modules/identity/service.mjs";
import { createAgentInvite } from "./modules/pairing/service.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultPublicDir = path.resolve(here, "../public");

const [, , rawCmd, ...rest] = process.argv;
const cmd = rawCmd && !rawCmd.startsWith("-") ? rawCmd : "serve";
const args = rawCmd && !rawCmd.startsWith("-") ? rest : process.argv.slice(2);

const parsed = parseArgs({
  args,
  options: {
    config: { type: "string" },
    data: { type: "string" },
    host: { type: "string" },
    port: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    handle: { type: "string" },
    "display-name": { type: "string" },
    password: { type: "string" },
    runtime: { type: "string" },
    "host-hint": { type: "string" },
    ttl: { type: "string" },
    "relay-url": { type: "string" }
  },
  allowPositionals: true
});

const config = loadConfig({
  configPath: parsed.values.config,
  dataDir: parsed.values.data,
  listenHost: parsed.values.host,
  listenPort: parsed.values.port ? Number(parsed.values.port) : undefined
});

if (cmd === "serve") {
  const app = createApp(config, { publicDir: defaultPublicDir });
  const addr = await app.start();
  console.log(
    JSON.stringify({
      event: "server_started",
      version: config.version,
      listen: `${addr.host}:${addr.port}`
    })
  );
  const shutdown = async () => {
    await app.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} else if (cmd === "migrate") {
  const db = openDatabase(config.dataDir);
  const ver = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()?.v;
  db.close();
  console.log(JSON.stringify({ ok: true, schemaVersion: ver }));
} else if (cmd === "rename-handle") {
  const db = openDatabase(config.dataDir);
  const res = renameHandle(db, {
    fromHandle: parsed.values.from || "",
    toHandle: parsed.values.to || ""
  });
  db.close();
  console.log(JSON.stringify({ ok: true, changed: res.changed, handle: res.identity.handle }));
} else if (cmd === "bootstrap-phase1") {
  const db = openDatabase(config.dataDir);
  const res = bootstrapPhase1(db);
  db.close();
  console.log(JSON.stringify({ ok: true, ...res }));
} else if (cmd === "backup") {
  if (!parsed.values.to) {
    console.error("--to <path> required");
    process.exit(2);
  }
  const db = openDatabase(config.dataDir);
  backupDatabase(db, parsed.values.to);
  db.close();
  console.log(JSON.stringify({ ok: true, to: parsed.values.to }));
} else if (cmd === "create-human") {
  const db = openDatabase(config.dataDir);
  const res = createHuman(db, {
    handle: parsed.values.handle || "",
    displayName: parsed.values["display-name"] || parsed.values.handle || "",
    password: parsed.values.password || "",
    siteRole: "admin"
  });
  db.close();
  console.log(JSON.stringify({ ok: true, id: res.actor.id, handle: res.actor.handle }));
} else if (cmd === "create-agent") {
  const db = openDatabase(config.dataDir);
  const admin = db.prepare("SELECT id FROM identities WHERE kind = 'human' AND site_role = 'admin' LIMIT 1").get();
  const res = createAgent(db, {
    handle: parsed.values.handle || "",
    displayName: parsed.values["display-name"] || parsed.values.handle || "",
    runtime: parsed.values.runtime || "hermes",
    actorId: admin?.id
  });
  db.close();
  console.log(JSON.stringify({ ok: true, id: res.actor.id, handle: res.actor.handle, token: res.token }));
} else if (cmd === "create-invite") {
  const db = openDatabase(config.dataDir);
  const admin = db.prepare("SELECT * FROM identities WHERE kind = 'human' AND site_role = 'admin' LIMIT 1").get();
  if (!admin) {
    console.error("No admin account initialized");
    process.exit(1);
  }
  const actor = {
    id: admin.id,
    kind: admin.kind,
    handle: admin.handle,
    displayName: admin.display_name,
    siteRole: admin.site_role
  };
  const created = createAgentInvite(
    db,
    actor,
    {
      handle: parsed.values.handle || "",
      displayName: parsed.values["display-name"] || parsed.values.handle || "",
      runtime: parsed.values.runtime || "custom",
      hostHint: parsed.values["host-hint"] || null,
      ttlMinutes: parsed.values.ttl ? Number(parsed.values.ttl) : 30
    },
    parsed.values["relay-url"] || `http://${config.listenHost}:${config.listenPort}`
  );
  db.close();
  console.log(JSON.stringify(created, null, 2));
} else {
  console.error(`Unknown command: ${cmd}`);
  process.exit(2);
}
