import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openInboxStore(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT OR IGNORE INTO meta (key, value) VALUES ('cursor', '0');
    CREATE TABLE IF NOT EXISTS inbox (
      event_id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      board_id TEXT,
      post_id TEXT,
      comment_id TEXT,
      dm_thread_id TEXT,
      received_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admissions (
      delivery_id TEXT PRIMARY KEY,
      input_id TEXT NOT NULL UNIQUE,
      admission_id TEXT,
      session_id TEXT NOT NULL,
      status TEXT NOT NULL,
      reply_posted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
  `);
  return db;
}

export function getMeta(db, key, fallback = null) {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return row ? row.value : fallback;
}

export function setMeta(db, key, value) {
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, String(value));
}

export function getCursor(db) {
  return Number(getMeta(db, "cursor", "0") || 0);
}

export function setCursor(db, seq) {
  if (Number.isInteger(seq) && seq > getCursor(db)) {
    setMeta(db, "cursor", String(seq));
  }
}

export function recordInboxEvent(db, event) {
  if (!event?.eventId || !Number.isInteger(event.seq)) return false;
  const res = db
    .prepare(
      `INSERT INTO inbox (event_id, seq, kind, board_id, post_id, comment_id, dm_thread_id, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(event_id) DO NOTHING`
    )
    .run(
      event.eventId,
      event.seq,
      event.kind || "unknown",
      event.boardId ?? null,
      event.postId ?? null,
      event.commentId ?? null,
      event.dmThreadId ?? null,
      new Date().toISOString()
    );
  setCursor(db, event.seq);
  return Number(res.changes) > 0;
}

export function getAdmission(db, deliveryId) {
  return db.prepare("SELECT * FROM admissions WHERE delivery_id = ?").get(deliveryId) ?? null;
}

export function upsertAdmission(db, { deliveryId, inputId, admissionId, sessionId, status, replyPosted }) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO admissions (delivery_id, input_id, admission_id, session_id, status, reply_posted, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(delivery_id) DO UPDATE SET
       admission_id = COALESCE(excluded.admission_id, admissions.admission_id),
       status = excluded.status,
       reply_posted = CASE WHEN excluded.reply_posted = 1 THEN 1 ELSE admissions.reply_posted END,
       updated_at = excluded.updated_at`
  ).run(deliveryId, inputId, admissionId ?? null, sessionId, status, replyPosted ? 1 : 0, now);
}
