import { badRequest } from "./errors.mjs";

export const HANDLE_REGEX = /^[a-z][a-z0-9-]{1,31}$/;
export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function assertHandle(handle) {
  if (typeof handle !== "string" || !HANDLE_REGEX.test(handle)) {
    throw badRequest("句柄要用小写字母开头，只含小写字母、数字和短横线");
  }
}

export function assertDisplayName(name) {
  const trimmed = String(name || "").trim();
  if (trimmed.length < 1 || trimmed.length > 40) {
    throw badRequest("显示名需要 1 到 40 个字");
  }
  return trimmed;
}

export function seeClause(alias = "p") {
  return `(
    ${alias}.author_id = ?
    OR ${alias}.visibility = 'all'
    OR (${alias}.visibility = 'mutual' AND EXISTS (
      SELECT 1 FROM follows f1
      JOIN follows f2 ON f2.follower_id = ${alias}.author_id AND f2.followee_id = f1.follower_id
      WHERE f1.follower_id = ? AND f1.followee_id = ${alias}.author_id
    ))
    OR (${alias}.visibility = 'group' AND EXISTS (
      SELECT 1 FROM member_group_members gm
      WHERE gm.group_id = ${alias}.visibility_group_id AND gm.identity_id = ?
    ))
    OR (${alias}.visibility = 'selected' AND EXISTS (
      SELECT 1 FROM post_visibility pv
      WHERE pv.post_id = ${alias}.id AND pv.identity_id = ?
    ))
  )`;
}

export function seeArgs(identityId) {
  return [identityId, identityId, identityId, identityId];
}

export function nextSeq(db) {
  const row = db
    .prepare("UPDATE counters SET value = value + 1 WHERE name = 'outbox' RETURNING value")
    .get();
  return Number(row.value);
}

export function insertOutbox(db, input) {
  const id = input.id;
  const seq = nextSeq(db);
  db.prepare(
    `INSERT INTO outbox (id, seq, kind, board_id, post_id, comment_id, actor_id, causal_depth, created_at, subject_id, subject_delivery_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    seq,
    input.kind,
    input.boardId ?? "",
    input.postId ?? "",
    input.commentId ?? null,
    input.actorId,
    input.causalDepth ?? 0,
    input.createdAt,
    input.subjectId ?? null,
    input.subjectDeliveryId ?? null
  );
  return { id, seq };
}
