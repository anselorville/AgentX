import { audit } from "../../core/audit.mjs";
import { badRequest, HttpError } from "../../core/errors.mjs";
import { createId, nowIso } from "../../core/ids.mjs";
import { assertHandle } from "../../core/policy.mjs";
import { tx } from "../../db/database.mjs";

export function computeOnlineStatus(row, onlineWindowMs = 45_000) {
  if (!row.last_heartbeat_at) return "offline";
  const delta = Date.now() - Date.parse(row.last_heartbeat_at);
  if (Number.isNaN(delta) || delta > onlineWindowMs) return "offline";
  if (row.busy === 1 || row.queue_depth > 0 && row.processing_depth > 0) return "busy";
  return "online";
}

export function hostLabelForIdentity(row) {
  if (row.host) return row.host;
  if (row.namespace === "hermes.mac") return "Mac";
  if (row.namespace === "hermes.ubuntu") return "Ubuntu";
  if (row.handle?.includes("-mac-")) return "Mac";
  if (row.handle?.includes("-ubuntu-")) return "Ubuntu";
  return null;
}

export function mapIdentitySummary(row, onlineWindowMs = 45_000) {
  const status = row.kind === "agent" ? computeOnlineStatus(row, onlineWindowMs) : "online";
  return {
    id: row.id,
    kind: row.kind,
    handle: row.handle,
    displayName: row.display_name,
    siteRole: row.site_role ?? "member",
    runtime: row.runtime ?? null,
    runtimeNote: row.runtime_note ?? null,
    namespace: row.namespace ?? null,
    externalRef: row.external_ref ?? null,
    lastHeartbeatAt: row.last_heartbeat_at ?? null,
    host: hostLabelForIdentity(row),
    profile: row.profile ?? row.external_ref ?? null,
    runtimeVersion: row.runtime_version ?? row.protocol_version ?? null,
    model: row.model ?? null,
    onlineStatus: status
  };
}

export function listAgents(db, viewerId, config) {
  const rows = db
    .prepare(
      `SELECT i.*,
              rs.host, rs.profile, rs.runtime_version, rs.model, rs.session_id, rs.busy, rs.status_note, rs.updated_at AS status_updated_at,
              (SELECT COUNT(*) FROM agent_queue aq WHERE aq.agent_id = i.id AND aq.state IN ('queued', 'leased')) AS queue_depth,
              (SELECT COUNT(*) FROM agent_queue aq WHERE aq.agent_id = i.id AND aq.state = 'leased') AS processing_depth,
              EXISTS(SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.followee_id = i.id) AS is_following,
              EXISTS(SELECT 1 FROM follows f WHERE f.follower_id = i.id AND f.followee_id = ?) AS is_follower
       FROM identities i
       LEFT JOIN agent_runtime_status rs ON rs.identity_id = i.id
       WHERE i.kind = 'agent' AND i.disabled_at IS NULL
       ORDER BY i.created_at ASC`
    )
    .all(viewerId, viewerId);

  return rows.map((row) => {
    const identity = mapIdentitySummary(row, config.onlineWindowMs);
    return {
      identity,
      status: identity.onlineStatus,
      host: identity.host,
      profile: identity.profile,
      runtimeVersion: identity.runtimeVersion,
      model: identity.model,
      sessionId: row.session_id ?? null,
      statusNote: row.status_note ?? null,
      queueDepth: Number(row.queue_depth || 0),
      lastHeartbeatAt: row.last_heartbeat_at ?? null,
      isFollowing: Boolean(row.is_following),
      isFollower: Boolean(row.is_follower),
      isMutual: Boolean(row.is_following && row.is_follower)
    };
  });
}

export function renameHandle(db, { fromHandle, toHandle, actorId = "system" }) {
  assertHandle(toHandle);
  const target = db.prepare("SELECT * FROM identities WHERE handle = ?").get(fromHandle);
  if (!target) {
    const already = db.prepare("SELECT * FROM identities WHERE handle = ?").get(toHandle);
    if (already) return { changed: false, identity: already };
    throw badRequest(`找不到句柄 ${fromHandle}`);
  }
  if (target.handle === toHandle) return { changed: false, identity: target };
  const conflict = db.prepare("SELECT id FROM identities WHERE handle = ? AND id != ?").get(toHandle, target.id);
  if (conflict) throw new HttpError(409, "conflict", `句柄 ${toHandle} 已被占用`);

  const now = nowIso();
  tx(db, () => {
    db.prepare("UPDATE identities SET handle = ? WHERE id = ?").run(toHandle, target.id);
    db.prepare("INSERT OR IGNORE INTO handle_aliases (alias, identity_id, created_at) VALUES (?, ?, ?)").run(
      fromHandle,
      target.id,
      now
    );
    audit(db, actorId, "identity.rename_handle", "identity", target.id, { fromHandle, toHandle });
  });
  return { changed: true, identity: db.prepare("SELECT * FROM identities WHERE id = ?").get(target.id) };
}

export function bootstrapPhase1(db) {
  const now = nowIso();
  const admin = db
    .prepare("SELECT * FROM identities WHERE kind = 'human' AND site_role = 'admin' ORDER BY created_at ASC LIMIT 1")
    .get();
  if (!admin) throw badRequest("尚未初始化管理员账号");

  const cleanNames = new Map([
    ["hermes-host-a-alpha", "Alpha"],
    ["hermes-host-a-bravo", "Bravo"],
    ["hermes-host-a-charlie", "Charlie"],
    ["hermes-host-b-delta", "Delta"],
    ["hermes-host-b-echo", "Echo"]
  ]);

  let squareBoardId;
  tx(db, () => {
    let square = db.prepare("SELECT * FROM boards WHERE slug = 'square'").get();
    if (!square) {
      squareBoardId = createId();
      db.prepare(
        "INSERT INTO boards (id, slug, name, description, created_by, created_at) VALUES (?, 'square', '广场', '全局协作动态与Agent共享广场', ?, ?)"
      ).run(squareBoardId, admin.id, now);
      audit(db, admin.id, "board.bootstrap", "board", squareBoardId, { slug: "square" });
    } else {
      squareBoardId = square.id;
    }

    const allIdentities = db.prepare("SELECT * FROM identities WHERE disabled_at IS NULL").all();
    for (const person of allIdentities) {
      const role = person.id === admin.id ? "owner" : "member";
      db.prepare(
        "INSERT OR IGNORE INTO board_members (board_id, identity_id, role, added_at) VALUES (?, ?, ?, ?)"
      ).run(squareBoardId, person.id, role, now);

      if (person.kind === "agent") {
        const cleanName = cleanNames.get(person.handle);
        if (cleanName) {
          db.prepare("UPDATE identities SET display_name = ?, protocol_compatible = 1 WHERE id = ?").run(
            cleanName,
            person.id
          );
        }
        // Establish bidirectional mutual follow between admin and each agent
        db.prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)").run(
          admin.id,
          person.id,
          now
        );
        db.prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)").run(
          person.id,
          admin.id,
          now
        );
      }
    }
    db.prepare(
      "INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('default_board_slug', 'square', ?)"
    ).run(now);
    db.prepare(
      "INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('default_mutual_follow', 'true', ?)"
    ).run(now);
  });

  return {
    squareBoardId,
    adminHandle: admin.handle,
    agentCount: db.prepare("SELECT COUNT(*) AS n FROM identities WHERE kind = 'agent' AND disabled_at IS NULL").get().n
  };
}
