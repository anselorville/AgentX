import http from "node:http";
import { openDatabase } from "./db/database.mjs";
import { authenticateRequest, createRouter, originAllowed } from "./http/router.mjs";
import { createRealtimeHub } from "./modules/realtime/hub.mjs";

export function createApp(config, options = {}) {
  const db = openDatabase(config.dataDir);
  const hub = createRealtimeHub(db);
  const { handleHttp } = createRouter({
    db,
    config,
    hub,
    publicDir: options.publicDir
  });

  const server = http.createServer((req, res) => {
    void handleHttp(req, res);
  });

  server.on("upgrade", (req, socket, head) => {
    const hostHeader = req.headers.host || `${config.listenHost}:${config.listenPort}`;
    let url;
    try {
      url = new URL(req.url || "/", `http://${hostHeader}`);
    } catch {
      return rejectUpgrade(socket, 400);
    }

    const pathName = url.pathname;
    if (url.searchParams.has("token") || url.searchParams.has("session") || url.searchParams.has("ticket")) {
      return rejectUpgrade(socket, 400);
    }
    if (pathName !== "/api/ws" && pathName !== "/api/agent/ws") {
      return rejectUpgrade(socket, 404);
    }

    const auth = authenticateRequest(db, req, pathName);
    if (!auth.actor) {
      if (auth.authError === "not_agent" || auth.authError === "agent_on_human") {
        return rejectUpgrade(socket, 403);
      }
      return rejectUpgrade(socket, 401);
    }

    if (pathName === "/api/ws") {
      if (auth.actor.kind !== "human") return rejectUpgrade(socket, 403);
      if (auth.cookieSession && !originAllowed(config, req.headers.origin, hostHeader)) {
        return rejectUpgrade(socket, 403);
      }
    }

    if (pathName === "/api/agent/ws" && auth.actor.kind !== "agent") {
      return rejectUpgrade(socket, 403);
    }

    const channel = pathName === "/api/agent/ws" ? "agent" : "human";
    hub.wss.handleUpgrade(req, socket, head, (ws) => {
      hub.wss.emit("connection", ws, { actor: auth.actor, channel });
    });
  });

  async function start() {
    await new Promise((resolve) => {
      server.listen(config.listenPort, config.listenHost, resolve);
    });
    const addr = server.address();
    return {
      host: config.listenHost,
      port: typeof addr === "object" && addr ? addr.port : config.listenPort
    };
  }

  async function stop() {
    hub.closeAll();
    await new Promise((resolve) => server.close(resolve));
    try {
      db.close();
    } catch {
      // ignore
    }
  }

  return { server, db, hub, start, stop };
}

function rejectUpgrade(socket, status) {
  const reason = status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" : "Bad Request";
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}
