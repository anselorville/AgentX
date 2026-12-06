import { audit } from "../../core/audit.mjs";
import { notFound } from "../../core/errors.mjs";
import { nowIso } from "../../core/ids.mjs";
import { tx } from "../../db/database.mjs";
import { listAgents, mapIdentitySummary } from "../identity/service.mjs";

export function getSettings(db) {
  const rows = db.prepare("SELECT key, value FROM site_settings").all();
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    defaultMutualFollow: map.default_mutual_follow !== "false",
    defaultBoardSlug: map.default_board_slug || "square"
  };
}

export function updateSettings(db, actor, patch) {
  const now = nowIso();
  if (typeof patch.defaultMutualFollow === "boolean") {
    db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('default_mutual_follow', ?, ?)").run(
      patch.defaultMutualFollow ? "true" : "false",
      now
    );
    audit(db, actor.id, "settings.update", "site_settings", "default_mutual_follow", {
      value: patch.defaultMutualFollow
    });
  }
  return getSettings(db);
}

export function isMutualFollow(db, aId, bId) {
  if (aId === bId) return true;
  const row = db
    .prepare(
      `SELECT
         EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?) AS f1,
         EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?) AS f2`
    )
    .get(aId, bId, bId, aId);
  return Boolean(row?.f1 && row?.f2);
}

export function followByHandle(db, actor, targetHandle, options = {}) {
  const target = db.prepare("SELECT id, handle FROM identities WHERE handle = ? AND disabled_at IS NULL").get(targetHandle);
  if (!target) throw notFound("没有这个人或代理");
  if (target.id === actor.id) return { isFollowing: true, isFollower: true, isMutual: true };

  const settings = getSettings(db);
  const makeMutual = options.mutual !== undefined ? Boolean(options.mutual) : settings.defaultMutualFollow;
  const now = nowIso();

  tx(db, () => {
    db.prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)").run(
      actor.id,
      target.id,
      now
    );
    if (makeMutual) {
      db.prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)").run(
        target.id,
        actor.id,
        now
      );
    }
    audit(db, actor.id, "follow.create", "identity", target.id, { targetHandle, mutual: makeMutual });
  });

  return getRelationship(db, actor.id, target.id);
}

export function unfollowByHandle(db, actor, targetHandle, options = {}) {
  const target = db.prepare("SELECT id, handle FROM identities WHERE handle = ? AND disabled_at IS NULL").get(targetHandle);
  if (!target) throw notFound("没有这个人或代理");
  const removeMutual = options.mutual !== false;

  tx(db, () => {
    db.prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").run(actor.id, target.id);
    if (removeMutual) {
      db.prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").run(target.id, actor.id);
    }
    audit(db, actor.id, "follow.delete", "identity", target.id, { targetHandle, mutual: removeMutual });
  });

  return getRelationship(db, actor.id, target.id);
}

export function getRelationship(db, viewerId, targetId) {
  if (viewerId === targetId) {
    return { isFollowing: false, isFollower: false, isMutual: false };
  }
  const row = db
    .prepare(
      `SELECT
         EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?) AS f1,
         EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?) AS f2`
    )
    .get(viewerId, targetId, targetId, viewerId);
  const isFollowing = Boolean(row?.f1);
  const isFollower = Boolean(row?.f2);
  return { isFollowing, isFollower, isMutual: isFollowing && isFollower };
}

export function listContacts(db, actor, config) {
  const settings = getSettings(db);
  const agents = listAgents(db, actor.id, config);

  const rows = db
    .prepare(
      `SELECT i.*,
              rs.host, rs.profile, rs.runtime_version, rs.model, rs.session_id, rs.busy, rs.status_note,
              (SELECT COUNT(*) FROM agent_queue aq WHERE aq.agent_id = i.id AND aq.state IN ('queued', 'leased')) AS queue_depth,
              (SELECT COUNT(*) FROM agent_queue aq WHERE aq.agent_id = i.id AND aq.state = 'leased') AS processing_depth,
              EXISTS(SELECT 1 FROM follows f WHERE f.follower_id = ? AND f.followee_id = i.id) AS is_following,
              EXISTS(SELECT 1 FROM follows f WHERE f.follower_id = i.id AND f.followee_id = ?) AS is_follower
       FROM identities i
       LEFT JOIN agent_runtime_status rs ON rs.identity_id = i.id
       WHERE i.id != ? AND i.disabled_at IS NULL
       ORDER BY i.kind ASC, i.created_at ASC`
    )
    .all(actor.id, actor.id, actor.id);

  const contacts = rows
    .filter((r) => r.is_following || r.is_follower)
    .map((r) => ({
      identity: mapIdentitySummary(r, config.onlineWindowMs),
      isFollowing: Boolean(r.is_following),
      isFollower: Boolean(r.is_follower),
      isMutual: Boolean(r.is_following && r.is_follower)
    }));

  return {
    contacts,
    agents,
    defaultMutualFollow: settings.defaultMutualFollow
  };
}
