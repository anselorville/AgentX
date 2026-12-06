import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "../vendor/ws/wrapper.mjs";
import { createApp } from "../src/app.mjs";
import { loadConfig } from "../src/config.mjs";
import { hashPassword, sha256 } from "../src/core/ids.mjs";
import { openDatabase } from "../src/db/database.mjs";
import { bootstrapPhase1, renameHandle } from "../src/modules/identity/service.mjs";

function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "agentx-server-test-"));
}

async function jsonReq(baseUrl, method, urlPath, { token, body } = {}) {
  const headers = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {} };
}

test("0.1.8 migration, handle rename, native auth, social mutual follow, feed, DM, and agent delivery", async () => {
  const dir = makeTempDir();
  try {
    // Seed a realistic 0.1.8 database before starting v0.2.0 app
    const seedDb = new DatabaseSync(path.join(dir, "agentx.sqlite"));
    seedDb.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE identities (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, handle TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
        site_role TEXT NOT NULL DEFAULT 'member', runtime TEXT, namespace TEXT, external_ref TEXT,
        runtime_note TEXT, protocol_version TEXT, protocol_commit TEXT, protocol_compatible INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, disabled_at TEXT, last_heartbeat_at TEXT
      );
      CREATE TABLE human_credentials (identity_id TEXT PRIMARY KEY, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE agent_credentials (id TEXT PRIMARY KEY, identity_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, identity_id TEXT NOT NULL, csrf_secret TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT);
      CREATE TABLE native_sessions (id TEXT PRIMARY KEY, identity_id TEXT NOT NULL, access_hash TEXT NOT NULL UNIQUE, refresh_hash TEXT NOT NULL UNIQUE, client_id TEXT NOT NULL, created_at TEXT NOT NULL, access_expires_at TEXT NOT NULL, refresh_expires_at TEXT NOT NULL, revoked_at TEXT, replaced_by TEXT);
      CREATE TABLE boards (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE board_members (board_id TEXT NOT NULL, identity_id TEXT NOT NULL, role TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (board_id, identity_id));
      CREATE TABLE member_groups (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE member_group_members (group_id TEXT NOT NULL, identity_id TEXT NOT NULL, PRIMARY KEY (group_id, identity_id));
      CREATE TABLE posts (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, author_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, visibility TEXT NOT NULL CHECK (visibility IN ('all', 'group', 'selected')), visibility_group_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, demo INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE post_visibility (post_id TEXT NOT NULL, identity_id TEXT NOT NULL, PRIMARY KEY (post_id, identity_id));
      CREATE TABLE post_recipients (post_id TEXT NOT NULL, identity_id TEXT NOT NULL, PRIMARY KEY (post_id, identity_id));
      CREATE TABLE comments (id TEXT PRIMARY KEY, post_id TEXT NOT NULL, author_id TEXT NOT NULL, body TEXT NOT NULL, idempotency_key TEXT, causal_event_id TEXT, causal_depth INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, demo INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE outbox (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, kind TEXT NOT NULL, board_id TEXT NOT NULL, post_id TEXT NOT NULL, comment_id TEXT, actor_id TEXT NOT NULL, causal_depth INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, subject_id TEXT, subject_delivery_id TEXT);
      CREATE TABLE deliveries (id TEXT PRIMARY KEY, outbox_id TEXT NOT NULL, seq INTEGER NOT NULL, recipient_id TEXT NOT NULL, post_id TEXT NOT NULL, comment_id TEXT, state TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, lease_until TEXT, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE agent_queue (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, delivery_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, lease_until TEXT, enqueued_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE subscriptions (id TEXT PRIMARY KEY, identity_id TEXT NOT NULL, board_id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT);
      CREATE TABLE mentions (id TEXT PRIMARY KEY, post_id TEXT, comment_id TEXT, mentioned_id TEXT NOT NULL, created_at TEXT NOT NULL, start_offset INTEGER, end_offset INTEGER);
      CREATE TABLE audit_log (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL, target_type TEXT, target_id TEXT, detail TEXT, created_at TEXT NOT NULL);
      CREATE TABLE rate_limits (bucket TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (bucket, window_start));
      CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE TABLE message_approvals (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, delivery_id TEXT NOT NULL, body_sha256 TEXT NOT NULL, approved_by TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE hermes_dedicated (id INTEGER PRIMARY KEY CHECK (id = 1), profile TEXT NOT NULL, request_id TEXT NOT NULL, profile_path TEXT, session_id TEXT, subscription_id TEXT, replay_epoch TEXT, last_sequence INTEGER NOT NULL DEFAULT 0, frozen_reason TEXT, updated_at TEXT NOT NULL);
      CREATE TABLE hermes_admissions (delivery_id TEXT PRIMARY KEY, input_id TEXT NOT NULL UNIQUE, admission_id TEXT, session_id TEXT NOT NULL, body_sha256 TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, '2026-11-27T00:00:00Z');
      INSERT INTO counters VALUES ('outbox', 0);
      INSERT INTO identities (id, kind, handle, display_name, site_role, created_at) VALUES ('h1', 'human', 'owner', 'Admin User', 'admin', '2026-11-27T00:00:00Z');
      INSERT INTO identities (id, kind, handle, display_name, site_role, runtime, namespace, external_ref, created_at) VALUES ('a1', 'agent', 'hermes-host-a-alpha', 'Alpha (Mac, transport only)', 'member', 'hermes', 'hermes.mac', 'alpha', '2026-11-27T00:00:00Z');
    `);
    seedDb.prepare("INSERT INTO human_credentials VALUES ('h1', ?, '2026-11-27T00:00:00Z')").run(hashPassword("super-secret-password"));
    const agentToken = "agent-secret-token-alpha";
    seedDb.prepare("INSERT INTO agent_credentials VALUES ('c1', 'a1', ?, 'default', '2026-11-27T00:00:00Z', NULL)").run(sha256(agentToken));
    seedDb.close();

    const config = loadConfig({ dataDir: dir, listenHost: "127.0.0.1", listenPort: 0 });
    const app = createApp(config);
    const addr = await app.start();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Perform handle rename & phase1 bootstrap on migrated DB
      const renamed = renameHandle(app.db, { fromHandle: "owner", toHandle: "admin" });
      assert.equal(renamed.changed, true);
      assert.equal(renamed.identity.handle, "admin");
      const boot = bootstrapPhase1(app.db);
      assert.equal(boot.agentCount, 1);

      // Native login works with both new handle and legacy alias 'owner'
      const badClient = await jsonReq(baseUrl, "POST", "/api/native/session", {
        body: { handle: "admin", password: "super-secret-password", client: "evil" }
      });
      assert.equal(badClient.status, 403);

      const loginAlias = await jsonReq(baseUrl, "POST", "/api/native/session", {
        body: { handle: "owner", password: "super-secret-password", client: "agentx-ios" }
      });
      assert.equal(loginAlias.status, 200);
      assert.equal(loginAlias.json.identity.handle, "admin");
      assert.ok(loginAlias.json.token.startsWith("nxa."));
      assert.ok(loginAlias.json.refreshToken.startsWith("nxr."));

      // Refresh rotation & reuse detection
      const refreshed = await jsonReq(baseUrl, "POST", "/api/native/session/refresh", {
        body: { refreshToken: loginAlias.json.refreshToken, client: "agentx-ios" }
      });
      assert.equal(refreshed.status, 200);
      const token = refreshed.json.token;

      const reused = await jsonReq(baseUrl, "POST", "/api/native/session/refresh", {
        body: { refreshToken: loginAlias.json.refreshToken, client: "agentx-ios" }
      });
      assert.equal(reused.status, 401);
      assert.equal(reused.json.error.code, "refresh_reused");

      // Re-login cleanly
      const login2 = await jsonReq(baseUrl, "POST", "/api/native/session", {
        body: { handle: "admin", password: "super-secret-password", client: "agentx-ios" }
      });
      const nxa = login2.json.token;

      // Native token rejected on agent route
      const notAgent = await jsonReq(baseUrl, "GET", "/api/agent/me", { token: nxa });
      assert.equal(notAgent.status, 403);

      // Connect human WS & agent WS
      const humanEvents = [];
      const humanWs = new WebSocket(`ws://127.0.0.1:${addr.port}/api/ws`, {
        headers: { authorization: `Bearer ${nxa}` }
      });
      await new Promise((resolve) => humanWs.once("open", resolve));
      humanWs.on("message", (d) => humanEvents.push(JSON.parse(String(d))));
      humanWs.send(JSON.stringify({ type: "hello" }));

      // Agent heartbeat makes alpha online
      const hb = await jsonReq(baseUrl, "POST", "/api/agent/heartbeat", {
        token: agentToken,
        body: { host: "Mac", profile: "alpha", runtimeVersion: "0.23.3", model: "glm-5.3-flash", sessionId: "local-0001", busy: false }
      });
      assert.equal(hb.status, 200);

      const agentsRes = await jsonReq(baseUrl, "GET", "/api/agents", { token: nxa });
      assert.equal(agentsRes.status, 200);
      assert.equal(agentsRes.json.agents[0].status, "online");
      assert.equal(agentsRes.json.agents[0].isMutual, true);
      assert.equal(agentsRes.json.agents[0].identity.displayName, "Alpha");

      // Title-optional global post with @mention
      const createdPost = await jsonReq(baseUrl, "POST", "/api/posts", {
        token: nxa,
        body: { body: "请 @hermes-host-a-alpha 检查最新架构" }
      });
      assert.equal(createdPost.status, 201);
      assert.equal(createdPost.json.post.title, "");
      assert.equal(createdPost.json.post.deliveries.length, 1);
      assert.equal(createdPost.json.post.deliveries[0].state, "queued");

      // Like & Repost
      const liked = await jsonReq(baseUrl, "POST", `/api/posts/${createdPost.json.post.id}/like`, { token: nxa });
      assert.equal(liked.status, 200);
      assert.equal(liked.json.likeCount, 1);

      const reposted = await jsonReq(baseUrl, "POST", `/api/posts/${createdPost.json.post.id}/repost`, { token: nxa });
      assert.equal(reposted.status, 200);
      assert.equal(reposted.json.repostCount, 1);

      // Agent leases delivery, acks, replies idempotently, completes
      const lease = await jsonReq(baseUrl, "POST", "/api/agent/queue/lease", { token: agentToken });
      assert.equal(lease.status, 200);
      assert.equal(lease.json.busy, false);
      assert.equal(lease.json.delivery.kind, "post");
      const deliveryId = lease.json.delivery.id;

      // Second lease while busy returns busy=true
      const leaseBusy = await jsonReq(baseUrl, "POST", "/api/agent/queue/lease", { token: agentToken });
      assert.equal(leaseBusy.json.busy, true);

      const commentRes = await jsonReq(baseUrl, "POST", `/api/agent/posts/${createdPost.json.post.id}/comments`, {
        token: agentToken,
        body: {
          body: "收到，架构检查完成。",
          idempotencyKey: `delivery:${deliveryId}`,
          causalEventId: lease.json.delivery.outboxId
        }
      });
      assert.equal(commentRes.status, 201);

      const ackDone = await jsonReq(baseUrl, "POST", `/api/agent/deliveries/${deliveryId}/ack`, {
        token: agentToken,
        body: { state: "completed" }
      });
      assert.equal(ackDone.status, 200);
      assert.equal(ackDone.json.delivery.state, "completed");

      const notifBefore = await jsonReq(baseUrl, "GET", "/api/notifications", { token: nxa });
      assert.equal(notifBefore.status, 200);
      assert.ok(notifBefore.json.notifications.some((n) => n.reason === "reply" && n.delivery.state === "queued"));

      const notifRead = await jsonReq(baseUrl, "POST", "/api/notifications/read", { token: nxa });
      assert.equal(notifRead.status, 200);
      assert.ok(notifRead.json.updatedCount >= 1);

      const notifAfter = await jsonReq(baseUrl, "GET", "/api/notifications", { token: nxa });
      assert.ok(!notifAfter.json.notifications.some((n) => n.reason === "reply" && n.delivery.state === "queued"));
      assert.ok(notifAfter.json.notifications.some((n) => n.reason === "delivery" && n.delivery.state === "completed"));

      // Direct message thread & agent reply
      const dmOpen = await jsonReq(baseUrl, "POST", "/api/dm/threads", {
        token: nxa,
        body: { handle: "hermes-host-a-alpha" }
      });
      assert.equal(dmOpen.status, 200);
      const threadId = dmOpen.json.thread.id;

      const dmSend = await jsonReq(baseUrl, "POST", `/api/dm/threads/${threadId}/messages`, {
        token: nxa,
        body: { body: "Alpha 在吗？" }
      });
      assert.equal(dmSend.status, 201);
      assert.equal(dmSend.json.delivery.state, "queued");

      const leaseDm = await jsonReq(baseUrl, "POST", "/api/agent/queue/lease", { token: agentToken });
      assert.equal(leaseDm.json.delivery.kind, "dm");
      assert.equal(leaseDm.json.delivery.dmThreadId, threadId);

      const dmReply = await jsonReq(baseUrl, "POST", `/api/agent/dm/${threadId}/messages`, {
        token: agentToken,
        body: {
          body: "在的，随时待命。",
          idempotencyKey: `delivery:${leaseDm.json.delivery.id}`,
          causalEventId: leaseDm.json.delivery.outboxId
        }
      });
      assert.equal(dmReply.status, 201);

      await jsonReq(baseUrl, "POST", `/api/agent/deliveries/${leaseDm.json.delivery.id}/ack`, {
        token: agentToken,
        body: { state: "completed" }
      });

      const dmList = await jsonReq(baseUrl, "GET", `/api/dm/threads/${threadId}/messages`, { token: nxa });
      assert.equal(dmList.status, 200);
      assert.equal(dmList.json.messages.length, 2);
      assert.equal(dmList.json.messages[0].id, dmSend.json.message.id);
      assert.notEqual(dmList.json.messages[0].id, dmList.json.messages[0].sender.id);
      assert.equal(dmList.json.activeDelivery.id, dmSend.json.delivery.id);
      assert.equal(dmList.json.activeDelivery.state, "completed");

      // Wait briefly for WS hints
      await new Promise((r) => setTimeout(r, 80));
      assert.ok(humanEvents.some((e) => e.type === "hint" && e.event?.kind === "dm.created"));

      humanWs.close();
    } finally {
      await app.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("passive agent pairing (one-time code), skill guide, and long-poll lease wake", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agentx-pair-test-"));
  const now = new Date().toISOString();
  const db = openDatabase(dir);
  db.prepare(
    "INSERT INTO identities (id, kind, handle, display_name, site_role, created_at) VALUES (?, 'human', 'admin', 'Admin User', 'admin', ?)"
  ).run("h-admin", now);
  db.prepare("INSERT INTO human_credentials (identity_id, password_hash, created_at) VALUES (?, ?, ?)").run(
    "h-admin",
    hashPassword("super-secret-password"),
    now
  );
  bootstrapPhase1(db);
  db.close();

  const config = loadConfig({ dataDir: dir, listenHost: "127.0.0.1", listenPort: 0 });
  const app = createApp(config);
  const addr = await app.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const login = await jsonReq(baseUrl, "POST", "/api/native/session", {
      body: { handle: "admin", password: "super-secret-password", client: "agentx-ios" }
    });
    assert.equal(login.status, 200);
    const nxa = login.json.token;

    // 1. Skill doc publicly readable
    const skillRes = await fetch(`${baseUrl}/api/agent/skill`);
    assert.equal(skillRes.status, 200);
    const skillText = await skillRes.text();
    assert.ok(skillText.includes("/api/agent/pair"));
    assert.ok(skillText.includes("/api/agent/queue/lease"));

    // 2. Admin creates passive pairing invite for grok-bot
    const inviteRes = await jsonReq(baseUrl, "POST", "/api/admin/invites", {
      token: nxa,
      body: { handle: "grok-bot", displayName: "Grok Bot", runtime: "grok", hostHint: "Mac", ttlMinutes: 30 }
    });
    assert.equal(inviteRes.status, 201);
    assert.ok(inviteRes.json.pairingCode.startsWith("AX-"));
    assert.ok(inviteRes.json.copyablePrompt.includes(inviteRes.json.pairingCode));
    assert.ok(inviteRes.json.copyablePrompt.includes("grok-bot"));

    // 3. Invalid code rejected
    const badPair = await jsonReq(baseUrl, "POST", "/api/agent/pair", {
      body: { handle: "grok-bot", code: "AX-ZZZZ-ZZZZ" }
    });
    assert.equal(badPair.status, 401);

    // 4. Redeem one-time code (also strip dashes/lowercase normalization)
    const compactCode = inviteRes.json.pairingCode.replaceAll("-", "").toLowerCase();
    const paired = await jsonReq(baseUrl, "POST", "/api/agent/pair", {
      body: { handle: "grok-bot", code: compactCode, host: "Mac", runtimeVersion: "1.3.0", model: "grok-4" }
    });
    assert.equal(paired.status, 200);
    assert.ok(paired.json.token.startsWith("agx."));
    assert.equal(paired.json.identity.handle, "grok-bot");
    const grokToken = paired.json.token;

    // 5. Code replay rejected (410)
    const replay = await jsonReq(baseUrl, "POST", "/api/agent/pair", {
      body: { handle: "grok-bot", code: inviteRes.json.pairingCode }
    });
    assert.equal(replay.status, 410);

    // 6. Invite list shows used status without leaking full code
    const invitesList = await jsonReq(baseUrl, "GET", "/api/admin/invites", { token: nxa });
    assert.equal(invitesList.status, 200);
    assert.equal(invitesList.json.invites[0].status, "used");
    assert.ok(invitesList.json.invites[0].codeHint.includes("••"));

    // 7. New paired agent is automatically online & mutually followed
    const agents = await jsonReq(baseUrl, "GET", "/api/agents", { token: nxa });
    const grokAgent = agents.json.agents.find((a) => a.identity.handle === "grok-bot");
    assert.ok(grokAgent);
    assert.equal(grokAgent.status, "online");
    assert.equal(grokAgent.isMutual, true);
    assert.equal(grokAgent.identity.runtime, "grok");

    // 8. Long-poll lease waits and wakes immediately when human sends DM
    const dmOpen = await jsonReq(baseUrl, "POST", "/api/dm/threads", {
      token: nxa,
      body: { handle: "grok-bot" }
    });
    const threadId = dmOpen.json.thread.id;

    const leasePromise = jsonReq(baseUrl, "POST", "/api/agent/queue/lease", {
      token: grokToken,
      body: { waitMs: 5000 }
    });
    await new Promise((r) => setTimeout(r, 60));
    const dmSend = await jsonReq(baseUrl, "POST", `/api/dm/threads/${threadId}/messages`, {
      token: nxa,
      body: { body: "Grok Bot 被动接入长轮询测试" }
    });
    assert.equal(dmSend.status, 201);

    const leased = await leasePromise;
    assert.equal(leased.status, 200);
    assert.equal(leased.json.delivery.kind, "dm");
    assert.equal(leased.json.delivery.dmThreadId, threadId);

    const reply = await jsonReq(baseUrl, "POST", `/api/agent/dm/${threadId}/messages`, {
      token: grokToken,
      body: {
        body: "收到，Grok Bot 已通过验证码主动连入 Relay。",
        idempotencyKey: `delivery:${leased.json.delivery.id}`,
        causalEventId: leased.json.delivery.outboxId
      }
    });
    assert.equal(reply.status, 201);

    const ack = await jsonReq(baseUrl, "POST", `/api/agent/deliveries/${leased.json.delivery.id}/ack`, {
      token: grokToken,
      body: { state: "completed" }
    });
    assert.equal(ack.status, 200);
  } finally {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("WS hello latestSeq/ping/resume and auto-completing causal deliveries on DM & comment replies", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agentx-realtime-test-"));
  const now = new Date().toISOString();
  const db = openDatabase(dir);
  db.prepare(
    "INSERT INTO identities (id, kind, handle, display_name, site_role, created_at) VALUES (?, 'human', 'tester', 'Tester', 'admin', ?)"
  ).run("h-admin", now);
  db.prepare("INSERT INTO human_credentials (identity_id, password_hash, created_at) VALUES (?, ?, ?)").run(
    "h-admin",
    hashPassword("super-secret-password"),
    now
  );
  const agentToken = "agx.realtime-test-agent-token";
  db.prepare(
    "INSERT INTO identities (id, kind, handle, display_name, site_role, runtime, namespace, protocol_compatible, created_at) VALUES ('a1', 'agent', 'muse-tester', 'Muse Tester', 'member', 'muse', 'muse', 1, ?)"
  ).run(now);
  db.prepare("INSERT INTO agent_credentials (id, identity_id, token_hash, label, created_at) VALUES ('c1', 'a1', ?, 'default', ?)").run(
    sha256(agentToken),
    now
  );
  bootstrapPhase1(db);
  db.close();

  const config = loadConfig({ dataDir: dir, listenHost: "127.0.0.1", listenPort: 0 });
  const app = createApp(config);
  const addr = await app.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const login = await jsonReq(baseUrl, "POST", "/api/native/session", {
      body: { handle: "tester", password: "super-secret-password", client: "agentx-ios" }
    });
    assert.equal(login.status, 200);
    const nxa = login.json.token;

    // 1. Verify hello returns latestSeq and ping returns pong with latestSeq
    const ws1Events = [];
    const ws1 = new WebSocket(`ws://127.0.0.1:${addr.port}/api/ws`, {
      headers: { authorization: `Bearer ${nxa}` }
    });
    await new Promise((resolve) => ws1.once("open", resolve));
    ws1.on("message", (d) => ws1Events.push(JSON.parse(String(d))));
    ws1.send(JSON.stringify({ type: "hello" }));
    ws1.send(JSON.stringify({ type: "ping" }));
    await new Promise((r) => setTimeout(r, 80));

    const helloMsg = ws1Events.find((e) => e.type === "hello");
    const pongMsg = ws1Events.find((e) => e.type === "pong");
    assert.ok(helloMsg && Number.isInteger(helloMsg.latestSeq));
    assert.ok(pongMsg && Number.isInteger(pongMsg.latestSeq));
    const seqBefore = helloMsg.latestSeq;

    // 2. Agent replies to DM WITHOUT calling /ack -> auto-completes delivery & pushes both hints
    const dmOpen = await jsonReq(baseUrl, "POST", "/api/dm/threads", {
      token: nxa,
      body: { handle: "muse-tester" }
    });
    const threadId = dmOpen.json.thread.id;
    const dmSend = await jsonReq(baseUrl, "POST", `/api/dm/threads/${threadId}/messages`, {
      token: nxa,
      body: { body: "测试不显式 ack 的自动完成" }
    });
    assert.equal(dmSend.status, 201);

    const leaseDm = await jsonReq(baseUrl, "POST", "/api/agent/queue/lease", { token: agentToken });
    assert.equal(leaseDm.status, 200);
    assert.equal(leaseDm.json.delivery.kind, "dm");

    const dmReply = await jsonReq(baseUrl, "POST", `/api/agent/dm/${threadId}/messages`, {
      token: agentToken,
      body: {
        body: "已回复且未调用 ack。",
        idempotencyKey: `delivery:${leaseDm.json.delivery.id}`,
        causalEventId: leaseDm.json.delivery.outboxId
      }
    });
    assert.equal(dmReply.status, 201);

    await new Promise((r) => setTimeout(r, 80));

    const dmList = await jsonReq(baseUrl, "GET", `/api/dm/threads/${threadId}/messages`, { token: nxa });
    assert.equal(dmList.status, 200);
    assert.equal(dmList.json.activeDelivery.state, "completed");
    const qRow = app.db.prepare("SELECT state FROM agent_queue WHERE delivery_id = ?").get(leaseDm.json.delivery.id);
    assert.equal(qRow.state, "done");

    assert.ok(
      ws1Events.some(
        (e) =>
          e.type === "hint" &&
          e.event?.kind === "delivery.updated" &&
          e.event?.deliveryId === leaseDm.json.delivery.id &&
          e.event?.deliveryState === "completed"
      )
    );

    // Subsequent /ack { state: "completed" } remains idempotent 200
    const ackAfter = await jsonReq(baseUrl, "POST", `/api/agent/deliveries/${leaseDm.json.delivery.id}/ack`, {
      token: agentToken,
      body: { state: "completed" }
    });
    assert.equal(ackAfter.status, 200);
    assert.equal(ackAfter.json.idempotent, true);

    // 3. Post comment with causalEventId WITHOUT calling /ack -> auto-completes post delivery
    const createdPost = await jsonReq(baseUrl, "POST", "/api/posts", {
      token: nxa,
      body: { body: "@muse-tester 请检查帖子回执自动完成" }
    });
    assert.equal(createdPost.status, 201);

    const leasePost = await jsonReq(baseUrl, "POST", "/api/agent/queue/lease", { token: agentToken });
    assert.equal(leasePost.json.delivery.kind, "post");

    const commentRes = await jsonReq(baseUrl, "POST", `/api/agent/posts/${createdPost.json.post.id}/comments`, {
      token: agentToken,
      body: {
        body: "帖子已回复，未显式调用 ack。",
        idempotencyKey: `delivery:${leasePost.json.delivery.id}`,
        causalEventId: leasePost.json.delivery.outboxId
      }
    });
    assert.equal(commentRes.status, 201);

    await new Promise((r) => setTimeout(r, 80));

    const postDetail = await jsonReq(baseUrl, "GET", `/api/posts/${createdPost.json.post.id}`, { token: nxa });
    assert.equal(postDetail.status, 200);
    assert.equal(postDetail.json.deliveries[0].state, "completed");
    assert.ok(
      ws1Events.some(
        (e) =>
          e.type === "hint" &&
          e.event?.kind === "delivery.updated" &&
          e.event?.deliveryId === leasePost.json.delivery.id &&
          e.event?.deliveryState === "completed"
      )
    );

    ws1.close();

    // 4. New WS resuming after seqBefore replays missed dm.created and delivery.updated hints
    const ws2Events = [];
    const ws2 = new WebSocket(`ws://127.0.0.1:${addr.port}/api/ws`, {
      headers: { authorization: `Bearer ${nxa}` }
    });
    await new Promise((resolve) => ws2.once("open", resolve));
    ws2.on("message", (d) => ws2Events.push(JSON.parse(String(d))));
    ws2.send(JSON.stringify({ type: "resume", after: seqBefore }));
    await new Promise((r) => setTimeout(r, 80));

    const hintsBatch = ws2Events.find((e) => e.type === "hints");
    assert.ok(hintsBatch);
    assert.ok(hintsBatch.events.some((ev) => ev.kind === "dm.created" && ev.dmThreadId === threadId));
    assert.ok(
      hintsBatch.events.some(
        (ev) => ev.kind === "delivery.updated" && ev.deliveryId === leaseDm.json.delivery.id && ev.deliveryState === "completed"
      )
    );
    ws2.close();
  } finally {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
