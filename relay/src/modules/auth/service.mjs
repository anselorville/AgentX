import { audit } from "../../core/audit.mjs";
import { badRequest, HttpError } from "../../core/errors.mjs";
import {
  createId,
  hashPassword,
  hashesEqual,
  nowIso,
  plusMs,
  randomToken,
  sha256,
  verifyPassword
} from "../../core/ids.mjs";
import { assertDisplayName, assertHandle } from "../../core/policy.mjs";
import { tx } from "../../db/database.mjs";

const NATIVE_ACCESS_MS = 12 * 60 * 60 * 1000;
const NATIVE_CLIENT = /^[a-z][a-z0-9._-]{0,63}$/;
let dummyHash = null;

function dummyPasswordHash() {
  dummyHash ??= hashPassword("dummy-password-not-used");
  return dummyHash;
}

export function mapActor(row) {
  return {
    id: row.id,
    kind: row.kind,
    handle: row.handle,
    displayName: row.display_name,
    siteRole: row.site_role,
    runtime: row.runtime ?? null
  };
}

export function publicSelf(actor) {
  return {
    id: actor.id,
    handle: actor.handle,
    displayName: actor.displayName,
    kind: actor.kind,
    siteRole: actor.siteRole,
    runtime: actor.runtime ?? null
  };
}

export function nativeClientAllowed(clientId) {
  const raw = process.env.AGENTX_NATIVE_CLIENTS;
  const source = raw && raw.trim() ? raw : "agentx-ios";
  return source
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .includes(clientId);
}

export function assertNativeClient(clientId) {
  if (typeof clientId !== "string" || !NATIVE_CLIENT.test(clientId) || !nativeClientAllowed(clientId)) {
    throw new HttpError(403, "native_client", "这个原生客户端没有登记");
  }
  return clientId;
}

export function createHuman(db, input) {
  assertHandle(input.handle);
  const displayName = assertDisplayName(input.displayName);
  const password = input.password ?? "";
  if (password.length < 12) throw badRequest("密码至少 12 位");
  const existingAdmin = db
    .prepare("SELECT id FROM identities WHERE kind = 'human' AND site_role = 'admin' LIMIT 1")
    .get();
  const siteRole = input.siteRole ?? (existingAdmin ? "member" : "admin");
  if (siteRole === "admin" && existingAdmin && input.actorId !== existingAdmin.id && input.actorId) {
    const caller = db.prepare("SELECT site_role FROM identities WHERE id = ?").get(input.actorId);
    if (caller?.site_role !== "admin") throw new HttpError(403, "forbidden", "只有管理员可以创建管理员");
  }
  const id = createId();
  const created = nowIso();
  try {
    tx(db, () => {
      db.prepare(
        `INSERT INTO identities (id, kind, handle, display_name, site_role, protocol_compatible, created_at)
         VALUES (?, 'human', ?, ?, ?, 0, ?)`
      ).run(id, input.handle, displayName, siteRole, created);
      db.prepare("INSERT INTO human_credentials (identity_id, password_hash, created_at) VALUES (?, ?, ?)").run(
        id,
        hashPassword(password),
        created
      );
      audit(db, input.actorId || id, "human.create", "identity", id, { handle: input.handle, siteRole });
    });
  } catch (error) {
    if (String(error).includes("UNIQUE")) throw new HttpError(409, "conflict", "这个句柄已经有人用了");
    throw error;
  }
  const actor = mapActor(db.prepare("SELECT * FROM identities WHERE id = ?").get(id));
  return { actor, password };
}

export function createAgent(db, input) {
  assertHandle(input.handle);
  const displayName = assertDisplayName(input.displayName);
  const caller = db.prepare("SELECT site_role, kind FROM identities WHERE id = ?").get(input.actorId);
  if (!caller || caller.kind !== "human" || caller.site_role !== "admin") {
    throw new HttpError(403, "forbidden", "只有管理员可以登记代理");
  }
  const id = createId();
  const credentialId = createId();
  const token = randomToken();
  const created = nowIso();
  const namespace = input.namespace || input.runtime;
  const compatible = input.runtime === "hermes" ? 1 : 0;
  try {
    tx(db, () => {
      db.prepare(
        `INSERT INTO identities (
          id, kind, handle, display_name, site_role, runtime, namespace, external_ref, runtime_note,
          protocol_version, protocol_commit, protocol_compatible, created_at
        ) VALUES (?, 'agent', ?, ?, 'member', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.handle,
        displayName,
        input.runtime,
        namespace,
        input.externalRef || null,
        input.runtimeNote || null,
        input.protocolVersion || null,
        input.protocolCommit || null,
        compatible,
        created
      );
      db.prepare(
        "INSERT INTO agent_credentials (id, identity_id, token_hash, label, created_at) VALUES (?, ?, ?, ?, ?)"
      ).run(credentialId, id, sha256(token), "default", created);
      audit(db, input.actorId, "agent.create", "identity", id, {
        handle: input.handle,
        runtime: input.runtime,
        namespace
      });
    });
  } catch (error) {
    if (String(error).includes("UNIQUE")) throw new HttpError(409, "conflict", "句柄或外部引用已经登记过");
    throw error;
  }
  return { actor: mapActor(db.prepare("SELECT * FROM identities WHERE id = ?").get(id)), token };
}

function findHumanByHandleOrAlias(db, handleInput) {
  const normalized = String(handleInput || "").trim().toLowerCase();
  if (!normalized) return null;
  let row = db
    .prepare(
      `SELECT i.*, c.password_hash FROM identities i
       LEFT JOIN human_credentials c ON c.identity_id = i.id
       WHERE i.handle = ? AND i.kind = 'human'`
    )
    .get(normalized);
  if (!row) {
    row = db
      .prepare(
        `SELECT i.*, c.password_hash FROM handle_aliases a
         JOIN identities i ON i.id = a.identity_id
         LEFT JOIN human_credentials c ON c.identity_id = i.id
         WHERE a.alias = ? AND i.kind = 'human'`
      )
      .get(normalized);
  }
  return row ?? null;
}

export function authenticatePassword(db, handle, password, sessionDays = 30) {
  const row = findHumanByHandleOrAlias(db, handle);
  const stored = row?.password_hash || dummyPasswordHash();
  const ok = verifyPassword(password, stored);
  if (!row || !row.password_hash || row.disabled_at || !ok) {
    audit(db, "anonymous", "login.failed", "identity", null, { handle });
    return null;
  }
  const sessionId = randomToken();
  const csrf = randomToken();
  const created = nowIso();
  const expires = new Date(Date.now() + sessionDays * 24 * 3600 * 1000).toISOString();
  tx(db, () => {
    db.prepare(
      "INSERT INTO sessions (id, identity_id, csrf_secret, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).run(sessionId, row.id, csrf, created, expires);
    audit(db, row.id, "login", "session", sessionId.slice(0, 8), { handle: row.handle });
  });
  return { actor: mapActor(row), sessionId, csrf };
}

export function revokeSession(db, sessionId, actorId) {
  db.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(nowIso(), sessionId);
  audit(db, actorId, "logout", "session", null, null);
}

export function actorFromSession(db, sessionId) {
  const row = db
    .prepare(
      `SELECT i.*, s.csrf_secret, s.expires_at, s.revoked_at
       FROM sessions s JOIN identities i ON i.id = s.identity_id
       WHERE s.id = ?`
    )
    .get(sessionId);
  if (!row || row.revoked_at || row.disabled_at) return null;
  if (Date.parse(row.expires_at) <= Date.now()) return null;
  return { actor: mapActor(row), csrf: row.csrf_secret };
}

export function actorFromBearer(db, token) {
  const hash = sha256(token);
  const row = db
    .prepare(
      `SELECT i.* FROM agent_credentials c
       JOIN identities i ON i.id = c.identity_id
       WHERE c.token_hash = ? AND c.revoked_at IS NULL AND i.disabled_at IS NULL`
    )
    .get(hash);
  if (!row) return null;
  const check = db.prepare("SELECT token_hash FROM agent_credentials WHERE token_hash = ?").get(hash);
  if (!check || !hashesEqual(check.token_hash, hash)) return null;
  return mapActor(row);
}

export function issueNativeSession(db, actor, clientId, sessionDays = 30) {
  if (actor.kind !== "human") throw new HttpError(403, "forbidden", "原生会话只发给人");
  const sessionId = createId();
  const token = `nxa.${randomToken()}`;
  const refreshToken = `nxr.${randomToken()}`;
  const created = nowIso();
  const expiresAt = plusMs(created, NATIVE_ACCESS_MS);
  const refreshExpiresAt = plusMs(created, sessionDays * 24 * 3600 * 1000);
  tx(db, () => {
    db.prepare(
      `INSERT INTO native_sessions (
        id, identity_id, access_hash, refresh_hash, client_id, created_at, access_expires_at, refresh_expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(sessionId, actor.id, sha256(token), sha256(refreshToken), clientId, created, expiresAt, refreshExpiresAt);
    audit(db, actor.id, "login.native", "native_session", sessionId, { handle: actor.handle, clientId });
  });
  return { sessionId, token, refreshToken, expiresAt, refreshExpiresAt, actor };
}

export function actorFromNativeAccess(db, token) {
  if (!token || !token.startsWith("nxa.")) return { ok: false, reason: "unauthorized" };
  const hash = sha256(token);
  const row = db
    .prepare(
      `SELECT i.id, i.kind, i.handle, i.display_name, i.site_role, i.runtime, i.disabled_at,
              s.id AS session_id, s.access_hash, s.access_expires_at, s.revoked_at
       FROM native_sessions s JOIN identities i ON i.id = s.identity_id
       WHERE s.access_hash = ?`
    )
    .get(hash);
  if (!row || !hashesEqual(row.access_hash, hash) || row.disabled_at || row.kind !== "human") {
    return { ok: false, reason: "unauthorized" };
  }
  if (row.revoked_at) return { ok: false, reason: "unauthorized" };
  if (Date.parse(row.access_expires_at) <= Date.now()) return { ok: false, reason: "expired" };
  return { ok: true, actor: mapActor(row), sessionId: row.session_id };
}

export function refreshNativeSession(db, refreshToken, clientId, sessionDays = 30) {
  if (!refreshToken || !refreshToken.startsWith("nxr.")) return { error: "unauthorized" };
  const hash = sha256(refreshToken);
  const row = db
    .prepare(
      `SELECT i.id, i.kind, i.handle, i.display_name, i.site_role, i.runtime, i.disabled_at,
              s.id AS session_id, s.refresh_hash, s.client_id, s.revoked_at, s.replaced_by, s.refresh_expires_at
       FROM native_sessions s JOIN identities i ON i.id = s.identity_id
       WHERE s.refresh_hash = ?`
    )
    .get(hash);
  if (!row || !hashesEqual(row.refresh_hash, hash) || row.disabled_at || row.kind !== "human") {
    return { error: "unauthorized" };
  }
  if (row.client_id !== clientId) throw new HttpError(403, "native_client", "这个原生客户端没有登记");
  if (row.revoked_at) {
    revokeNativeChain(db, row.session_id);
    return { error: "refresh_reused" };
  }
  if (Date.parse(row.refresh_expires_at) <= Date.now()) return { error: "unauthorized" };
  const actor = mapActor(row);
  const issued = issueNativeSession(db, actor, clientId, sessionDays);
  const replaced = db
    .prepare("UPDATE native_sessions SET revoked_at = ?, replaced_by = ? WHERE id = ? AND revoked_at IS NULL")
    .run(nowIso(), issued.sessionId, row.session_id);
  if (Number(replaced.changes) !== 1) {
    revokeNativeChain(db, issued.sessionId);
    return { error: "refresh_reused" };
  }
  return issued;
}

export function revokeNativeSession(db, sessionId, actorId) {
  db.prepare("UPDATE native_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(nowIso(), sessionId);
  audit(db, actorId, "logout.native", "native_session", sessionId, null);
}

function revokeNativeChain(db, sessionId) {
  let current = sessionId;
  for (let step = 0; step < 8 && current; step += 1) {
    const row = db.prepare("SELECT replaced_by FROM native_sessions WHERE id = ?").get(current);
    db.prepare("UPDATE native_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(nowIso(), current);
    current = row?.replaced_by ?? null;
  }
}

export function nativeTokenBody(issued) {
  return {
    token: issued.token,
    refreshToken: issued.refreshToken,
    tokenType: "Bearer",
    expiresAt: issued.expiresAt,
    refreshExpiresAt: issued.refreshExpiresAt,
    identity: publicSelf(issued.actor)
  };
}

export function rateLimit(db, bucket, limit, windowSec) {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % windowSec);
  db.prepare("DELETE FROM rate_limits WHERE window_start < ?").run(now - windowSec * 4);
  const row = db
    .prepare("SELECT count FROM rate_limits WHERE bucket = ? AND window_start = ?")
    .get(bucket, windowStart);
  if (row && row.count >= limit) return false;
  if (row) {
    db.prepare("UPDATE rate_limits SET count = count + 1 WHERE bucket = ? AND window_start = ?").run(
      bucket,
      windowStart
    );
  } else {
    db.prepare("INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)").run(
      bucket,
      windowStart
    );
  }
  return true;
}
