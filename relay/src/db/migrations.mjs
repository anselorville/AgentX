export const SCHEMA_VERSION = 3;

const V1_SCHEMA = `
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE identities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('human', 'agent')),
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  site_role TEXT NOT NULL CHECK (site_role IN ('admin', 'member')) DEFAULT 'member',
  runtime TEXT,
  namespace TEXT,
  external_ref TEXT,
  runtime_note TEXT,
  protocol_version TEXT,
  protocol_commit TEXT,
  protocol_compatible INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  disabled_at TEXT,
  last_heartbeat_at TEXT
);
CREATE UNIQUE INDEX identities_ns_ref ON identities(namespace, external_ref) WHERE external_ref IS NOT NULL;
CREATE TABLE human_credentials (
  identity_id TEXT PRIMARY KEY REFERENCES identities(id),
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE agent_credentials (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id),
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id),
  csrf_secret TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE native_sessions (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id),
  access_hash TEXT NOT NULL UNIQUE,
  refresh_hash TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  access_expires_at TEXT NOT NULL,
  refresh_expires_at TEXT NOT NULL,
  revoked_at TEXT,
  replaced_by TEXT
);
CREATE TABLE boards (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL
);
CREATE TABLE board_members (
  board_id TEXT NOT NULL REFERENCES boards(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  added_at TEXT NOT NULL,
  PRIMARY KEY (board_id, identity_id)
);
CREATE TABLE member_groups (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id),
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (board_id, name)
);
CREATE TABLE member_group_members (
  group_id TEXT NOT NULL REFERENCES member_groups(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  PRIMARY KEY (group_id, identity_id)
);
CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id),
  author_id TEXT NOT NULL REFERENCES identities(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('all', 'mutual', 'group', 'selected')),
  visibility_group_id TEXT REFERENCES member_groups(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX posts_board_created ON posts(board_id, created_at DESC);
CREATE TABLE post_visibility (
  post_id TEXT NOT NULL REFERENCES posts(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  PRIMARY KEY (post_id, identity_id)
);
CREATE TABLE post_recipients (
  post_id TEXT NOT NULL REFERENCES posts(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  PRIMARY KEY (post_id, identity_id)
);
CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id),
  author_id TEXT NOT NULL REFERENCES identities(id),
  body TEXT NOT NULL,
  idempotency_key TEXT,
  causal_event_id TEXT,
  causal_depth INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  demo INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX comments_idem ON comments(author_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX comments_post ON comments(post_id, created_at);
CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  board_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  comment_id TEXT,
  actor_id TEXT NOT NULL,
  causal_depth INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  subject_id TEXT,
  subject_delivery_id TEXT
);
CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  outbox_id TEXT NOT NULL REFERENCES outbox(id),
  seq INTEGER NOT NULL,
  recipient_id TEXT NOT NULL REFERENCES identities(id),
  post_id TEXT NOT NULL,
  comment_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('queued', 'read', 'processing', 'completed', 'failed')),
  attempt INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (outbox_id, recipient_id)
);
CREATE INDEX deliveries_recipient_seq ON deliveries(recipient_id, seq);
CREATE INDEX deliveries_post ON deliveries(post_id, recipient_id);
CREATE TABLE agent_queue (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES identities(id),
  delivery_id TEXT NOT NULL UNIQUE REFERENCES deliveries(id),
  state TEXT NOT NULL CHECK (state IN ('queued', 'leased', 'done', 'failed')),
  lease_until TEXT,
  enqueued_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX agent_queue_pull ON agent_queue(agent_id, state, enqueued_at);
CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id),
  board_id TEXT NOT NULL REFERENCES boards(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  UNIQUE (identity_id, board_id)
);
CREATE TABLE mentions (
  id TEXT PRIMARY KEY,
  post_id TEXT,
  comment_id TEXT,
  mentioned_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  start_offset INTEGER,
  end_offset INTEGER
);
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE rate_limits (
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);
CREATE TABLE counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
CREATE TABLE message_approvals (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (delivery_id, body_sha256)
);
CREATE TABLE hermes_dedicated (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  profile TEXT NOT NULL,
  request_id TEXT NOT NULL,
  profile_path TEXT,
  session_id TEXT,
  subscription_id TEXT,
  replay_epoch TEXT,
  last_sequence INTEGER NOT NULL DEFAULT 0,
  frozen_reason TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE hermes_admissions (
  delivery_id TEXT PRIMARY KEY,
  input_id TEXT NOT NULL UNIQUE,
  admission_id TEXT,
  session_id TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const V2_ADDITIONS = `
CREATE TABLE IF NOT EXISTS handle_aliases (
  alias TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL REFERENCES identities(id),
  followee_id TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);
CREATE INDEX IF NOT EXISTS follows_followee ON follows(followee_id);
CREATE TABLE IF NOT EXISTS site_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS post_likes (
  post_id TEXT NOT NULL REFERENCES posts(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, identity_id)
);
CREATE TABLE IF NOT EXISTS post_reposts (
  post_id TEXT NOT NULL REFERENCES posts(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, identity_id)
);
CREATE TABLE IF NOT EXISTS dm_threads (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'direct',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dm_participants (
  thread_id TEXT NOT NULL REFERENCES dm_threads(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  last_read_at TEXT,
  PRIMARY KEY (thread_id, identity_id)
);
CREATE INDEX IF NOT EXISTS dm_participants_identity ON dm_participants(identity_id);
CREATE TABLE IF NOT EXISTS dm_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES dm_threads(id),
  sender_id TEXT NOT NULL REFERENCES identities(id),
  body TEXT NOT NULL,
  idempotency_key TEXT,
  causal_event_id TEXT,
  causal_depth INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS dm_messages_idem ON dm_messages(sender_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS dm_messages_thread ON dm_messages(thread_id, created_at);
CREATE TABLE IF NOT EXISTS agent_runtime_status (
  identity_id TEXT PRIMARY KEY REFERENCES identities(id),
  host TEXT,
  profile TEXT,
  runtime_version TEXT,
  model TEXT,
  session_id TEXT,
  busy INTEGER NOT NULL DEFAULT 0,
  status_note TEXT,
  updated_at TEXT NOT NULL
);
`;

export function migrate(db) {
  const hasMigrations = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();

  const now = new Date().toISOString();
  if (!hasMigrations) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(V1_SCHEMA);
      db.exec(V2_ADDITIONS);
      ensureColumns(db);
      ensureV3Tables(db);
      seedSettings(db, now);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(1, now);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(SCHEMA_VERSION, now);
      db.prepare("INSERT INTO counters (name, value) VALUES ('outbox', 0)").run();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return;
  }

  const row = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get();
  const version = Number(row?.version ?? 0);
  if (version > SCHEMA_VERSION) {
    throw new Error(`数据库版本 ${version} 比当前程序新`);
  }

  if (version < 2) {
    db.exec("BEGIN IMMEDIATE");
    try {
      // Ensure 0.1.8 optional tables exist if coming from an older v1 snapshot
      db.exec(`
        CREATE TABLE IF NOT EXISTS native_sessions (
          id TEXT PRIMARY KEY,
          identity_id TEXT NOT NULL REFERENCES identities(id),
          access_hash TEXT NOT NULL UNIQUE,
          refresh_hash TEXT NOT NULL UNIQUE,
          client_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          access_expires_at TEXT NOT NULL,
          refresh_expires_at TEXT NOT NULL,
          revoked_at TEXT,
          replaced_by TEXT
        );
      `);
      db.exec(V2_ADDITIONS);
      ensureColumns(db);
      upgradePostsVisibilityConstraint(db);
      ensureV3Tables(db);
      seedSettings(db, now);
      db.prepare("INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(SCHEMA_VERSION, now);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } else if (version < 3) {
    db.exec("BEGIN IMMEDIATE");
    try {
      ensureColumns(db);
      ensureV3Tables(db);
      seedSettings(db, now);
      db.prepare("INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(SCHEMA_VERSION, now);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } else {
    ensureColumns(db);
    ensureV3Tables(db);
    seedSettings(db, now);
  }
}

function ensureV3Tables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_invites (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      display_name TEXT NOT NULL,
      runtime TEXT NOT NULL DEFAULT 'custom',
      host_hint TEXT,
      code_hash TEXT NOT NULL UNIQUE,
      code_hint TEXT NOT NULL,
      created_by TEXT NOT NULL REFERENCES identities(id),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by_identity_id TEXT REFERENCES identities(id),
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS agent_invites_handle ON agent_invites(handle, created_at DESC);
  `);
}

function ensureColumns(db) {
  const mentionCols = db.prepare("PRAGMA table_info(mentions)").all();
  if (mentionCols.length) {
    if (!mentionCols.some((c) => c.name === "start_offset")) {
      db.exec("ALTER TABLE mentions ADD COLUMN start_offset INTEGER");
    }
    if (!mentionCols.some((c) => c.name === "end_offset")) {
      db.exec("ALTER TABLE mentions ADD COLUMN end_offset INTEGER");
    }
  }

  const deliveryCols = db.prepare("PRAGMA table_info(deliveries)").all();
  if (deliveryCols.length) {
    if (!deliveryCols.some((c) => c.name === "kind")) {
      db.exec("ALTER TABLE deliveries ADD COLUMN kind TEXT NOT NULL DEFAULT 'post'");
    }
    if (!deliveryCols.some((c) => c.name === "dm_thread_id")) {
      db.exec("ALTER TABLE deliveries ADD COLUMN dm_thread_id TEXT");
    }
    if (!deliveryCols.some((c) => c.name === "dm_message_id")) {
      db.exec("ALTER TABLE deliveries ADD COLUMN dm_message_id TEXT");
    }
  }
}

function upgradePostsVisibilityConstraint(db) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'posts'")
    .get();
  if (!row?.sql || row.sql.includes("'mutual'")) return;
  // Rebuild posts table only if visibility CHECK lacks 'mutual'; zero-loss copy.
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(`
    CREATE TABLE posts_v2 (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id),
      author_id TEXT NOT NULL REFERENCES identities(id),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      visibility TEXT NOT NULL CHECK (visibility IN ('all', 'mutual', 'group', 'selected')),
      visibility_group_id TEXT REFERENCES member_groups(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      demo INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO posts_v2 SELECT id, board_id, author_id, title, body, visibility, visibility_group_id, created_at, updated_at, demo FROM posts;
    DROP TABLE posts;
    ALTER TABLE posts_v2 RENAME TO posts;
    CREATE INDEX IF NOT EXISTS posts_board_created ON posts(board_id, created_at DESC);
  `);
  db.exec("PRAGMA foreign_keys = ON");
}

function seedSettings(db, now) {
  db.prepare("INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES ('default_mutual_follow', 'true', ?)").run(now);
  db.prepare("INSERT OR IGNORE INTO site_settings (key, value, updated_at) VALUES ('default_board_slug', 'square', ?)").run(now);
}
