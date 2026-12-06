import { createId, nowIso } from "./ids.mjs";

export function audit(db, actorId, action, targetType, targetId, detail) {
  db.prepare(
    `INSERT INTO audit_log (id, actor_id, action, target_type, target_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    createId(),
    actorId || "system",
    action,
    targetType ?? null,
    targetId ?? null,
    detail ? JSON.stringify(detail) : null,
    nowIso()
  );
}
