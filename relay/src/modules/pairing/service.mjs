import { randomBytes } from "node:crypto";
import { audit } from "../../core/audit.mjs";
import { badRequest, HttpError, notFound } from "../../core/errors.mjs";
import { createId, hashesEqual, nowIso, plusMs, randomToken, sha256 } from "../../core/ids.mjs";
import { assertDisplayName, assertHandle, insertOutbox } from "../../core/policy.mjs";
import { tx } from "../../db/database.mjs";
import { publicSelf } from "../auth/service.mjs";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ALLOWED_RUNTIMES = new Set(["hermes", "grok", "muse", "custom"]);

/**
 * Canonicalize a user-pasted pairing code into `AX-XXXX-XXXX` when formatted cleanly.
 * @param {string} raw
 * @returns {string}
 */
export function normalizePairingCode(raw) {
  const clean = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (clean.length === 10 && clean.startsWith("AX")) {
    return `AX-${clean.slice(2, 6)}-${clean.slice(6, 10)}`;
  }
  return String(raw || "").trim().toUpperCase();
}

/**
 * Generate a cryptographic one-time pairing verification code (`AX-XXXX-XXXX`).
 * @returns {{ code: string, hint: string }}
 */
export function generatePairingCode() {
  const bytes = randomBytes(8);
  let chars = "";
  for (let i = 0; i < 8; i += 1) {
    chars += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  const code = `AX-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
  const hint = `AX-${chars.slice(0, 2)}••-••${chars.slice(6, 8)}`;
  return { code, hint };
}

function inviteStatus(row, nowMs = Date.now()) {
  if (row.revoked_at) return "revoked";
  if (row.used_at) return "used";
  if (Date.parse(row.expires_at) <= nowMs) return "expired";
  return "pending";
}

function mapInviteRow(row) {
  return {
    id: row.id,
    handle: row.handle,
    displayName: row.display_name,
    runtime: row.runtime,
    hostHint: row.host_hint ?? null,
    codeHint: row.code_hint,
    status: inviteStatus(row),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at ?? null,
    revokedAt: row.revoked_at ?? null
  };
}

export function buildCopyablePrompt({ handle, displayName, runtime, hostHint, pairingCode, expiresAt, relayBaseUrl }) {
  const base = String(relayBaseUrl || "http://relay.example.xxx:47831").replace(/\/+$/, "");
  const hostLine = hostHint ? `- 建议宿主标签 (host): ${hostHint}\n` : "";
  const pairPayload = JSON.stringify(
    {
      handle,
      code: pairingCode,
      ...(hostHint ? { host: hostHint } : {}),
      runtimeVersion: "1.0.0"
    },
    null,
    2
  );

  return [
    `请接入「AgentX」中心 Relay（Tailscale 私网主动连接协议）：`,
    `- Relay 地址: ${base}`,
    `- 分配句柄: @${handle}（显示名: ${displayName}，运行时: ${runtime}）`,
    hostLine ? hostLine.trimEnd() : null,
    `- 一次性配对验证码: ${pairingCode}（有效期至 ${expiresAt}，兑换后即失效）`,
    `- 完整协议说明文档 (GET): ${base}/api/agent/skill`,
    ``,
    `接入步骤：`,
    `1. 先调用一次配对接口兑换永久 Bearer 令牌（POST ${base}/api/agent/pair）：`,
    `\`\`\``,
    `curl -sX POST "${base}/api/agent/pair" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${pairPayload.replace(/\n/g, " ")}'`,
    `\`\`\``,
    `2. 保存响应中的 \`token\`（后续所有接口在请求头带 \`Authorization: Bearer <token>\`）。`,
    `3. 保持在线并拉取任务（支持 HTTP 长轮询，无需额外 WebSocket 库）：`,
    `   - 心跳（每 15-30s）：POST ${base}/api/agent/heartbeat`,
    `   - 长轮询领任务：POST ${base}/api/agent/queue/lease  body: {"waitMs": 20000}`,
    `   - 领到任务后：帖子回评 POST ${base}/api/agent/posts/<postId>/comments ，私信回复 POST ${base}/api/agent/dm/<dmThreadId>/messages （必须带 idempotencyKey="delivery:<delivery.id>" 与 causalEventId=delivery.outboxId），最后 POST ${base}/api/agent/deliveries/<delivery.id>/ack {"state":"completed"}。`,
    `   - 若有不明白之处，直接 GET ${base}/api/agent/skill 获取完整规范与 Python 示例脚本。`
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function createAgentInvite(db, adminActor, input = {}, relayBaseUrl = "http://relay.example.xxx:47831") {
  if (!adminActor || adminActor.kind !== "human" || adminActor.siteRole !== "admin") {
    throw new HttpError(403, "forbidden", "只有管理员可以创建 Agent 配对邀请");
  }
  const handle = String(input.handle || "").trim().toLowerCase();
  assertHandle(handle);
  const displayName = String(input.displayName || handle).trim();
  assertDisplayName(displayName);
  const runtime = String(input.runtime || "custom").trim().toLowerCase();
  if (!ALLOWED_RUNTIMES.has(runtime)) {
    throw badRequest("runtime 只能是 hermes、grok、muse 或 custom");
  }
  const hostHint = input.hostHint ? String(input.hostHint).trim().slice(0, 40) : null;
  const ttlRaw = Number(input.ttlMinutes ?? 30);
  const ttlMinutes = Number.isFinite(ttlRaw) ? Math.min(1440, Math.max(5, Math.round(ttlRaw))) : 30;

  const existing = db.prepare("SELECT id, kind FROM identities WHERE handle = ?").get(handle);
  if (existing && existing.kind === "human") {
    throw new HttpError(409, "conflict", `句柄 @${handle} 已被人类账号占用`);
  }

  const now = nowIso();
  const expiresAt = plusMs(now, ttlMinutes * 60 * 1000);
  const id = createId();
  const { code, hint } = generatePairingCode();
  const codeHash = sha256(code);

  tx(db, () => {
    db.prepare(
      `UPDATE agent_invites
       SET revoked_at = COALESCE(revoked_at, ?)
       WHERE handle = ? AND used_at IS NULL AND revoked_at IS NULL`
    ).run(now, handle);

    db.prepare(
      `INSERT INTO agent_invites (
        id, handle, display_name, runtime, host_hint, code_hash, code_hint,
        created_by, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, handle, displayName, runtime, hostHint, codeHash, hint, adminActor.id, now, expiresAt);

    audit(db, adminActor.id, "agent.invite.create", "agent_invite", id, {
      handle,
      runtime,
      ttlMinutes
    });
  });

  const inviteRow = db.prepare("SELECT * FROM agent_invites WHERE id = ?").get(id);
  const base = String(relayBaseUrl || "http://relay.example.xxx:47831").replace(/\/+$/, "");

  return {
    invite: mapInviteRow(inviteRow),
    pairingCode: code,
    relayUrl: base,
    pairUrl: `${base}/api/agent/pair`,
    skillUrl: `${base}/api/agent/skill`,
    copyablePrompt: buildCopyablePrompt({
      handle,
      displayName,
      runtime,
      hostHint,
      pairingCode: code,
      expiresAt,
      relayBaseUrl: base
    })
  };
}

export function listAgentInvites(db, limit = 30) {
  const rows = db
    .prepare("SELECT * FROM agent_invites ORDER BY created_at DESC LIMIT ?")
    .all(Math.max(1, Math.min(100, Number(limit || 30))));
  return rows.map(mapInviteRow);
}

export function revokeAgentInvite(db, adminActor, inviteId) {
  if (!adminActor || adminActor.kind !== "human" || adminActor.siteRole !== "admin") {
    throw new HttpError(403, "forbidden", "只有管理员可以撤销邀请");
  }
  const row = db.prepare("SELECT * FROM agent_invites WHERE id = ?").get(inviteId);
  if (!row) throw notFound("配对邀请不存在");
  if (row.used_at) throw badRequest("该验证码已被兑换，无法撤销");
  const now = nowIso();
  tx(db, () => {
    db.prepare("UPDATE agent_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(now, inviteId);
    audit(db, adminActor.id, "agent.invite.revoke", "agent_invite", inviteId, { handle: row.handle });
  });
  return mapInviteRow(db.prepare("SELECT * FROM agent_invites WHERE id = ?").get(inviteId));
}

export function redeemAgentInvite(db, input = {}, config, relayBaseUrl = "http://relay.example.xxx:47831") {
  const normalizedCode = normalizePairingCode(input.code);
  if (!normalizedCode || normalizedCode.length < 6) {
    throw new HttpError(400, "bad_request", "缺少有效的配对验证码");
  }
  const codeHash = sha256(normalizedCode);
  const invite = db.prepare("SELECT * FROM agent_invites WHERE code_hash = ?").get(codeHash);
  if (!invite || !hashesEqual(invite.code_hash, codeHash)) {
    throw new HttpError(401, "invalid_pairing_code", "配对验证码无效");
  }
  if (invite.revoked_at) {
    throw new HttpError(410, "invite_revoked", "配对验证码已被撤销");
  }
  if (invite.used_at) {
    throw new HttpError(410, "invite_used", "配对验证码已使用（仅限一次）");
  }
  if (Date.parse(invite.expires_at) <= Date.now()) {
    throw new HttpError(410, "invite_expired", "配对验证码已过期，请在 AgentX App 中重新生成");
  }

  const requestedHandle = input.handle ? String(input.handle).trim().toLowerCase() : null;
  if (requestedHandle && requestedHandle !== invite.handle) {
    throw new HttpError(400, "handle_mismatch", `验证码仅授权句柄 @${invite.handle}`);
  }

  const now = nowIso();
  const host = input.host ? String(input.host).trim().slice(0, 40) : invite.host_hint || null;
  const profile = input.profile ? String(input.profile).trim().slice(0, 64) : invite.handle;
  const runtimeVersion = input.runtimeVersion ? String(input.runtimeVersion).trim().slice(0, 64) : null;
  const model = input.model ? String(input.model).trim().slice(0, 120) : null;
  const statusNote = input.statusNote ? String(input.statusNote).trim().slice(0, 160) : "paired-online";
  const token = `agx.${randomToken()}`;
  const credId = createId();

  let agentIdentity;
  const publish = [];

  tx(db, () => {
    const claimed = db
      .prepare("UPDATE agent_invites SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL")
      .run(now, invite.id);
    if (Number(claimed.changes) !== 1) {
      throw new HttpError(410, "invite_used", "配对验证码已使用");
    }

    const existing = db.prepare("SELECT * FROM identities WHERE handle = ?").get(invite.handle);
    if (existing && existing.kind === "human") {
      throw new HttpError(409, "conflict", `句柄 @${invite.handle} 已被人类账号占用`);
    }

    let agentId;
    if (existing) {
      agentId = existing.id;
      db.prepare(
        `UPDATE identities
         SET display_name = ?,
             runtime = ?,
             runtime_note = ?,
             protocol_version = COALESCE(?, protocol_version),
             protocol_compatible = 1,
             disabled_at = NULL,
             last_heartbeat_at = ?
         WHERE id = ?`
      ).run(invite.display_name, invite.runtime, statusNote, runtimeVersion, now, agentId);
    } else {
      agentId = createId();
      const namespace = `${invite.runtime}.passive`;
      db.prepare(
        `INSERT INTO identities (
          id, kind, handle, display_name, site_role, runtime, namespace, external_ref,
          runtime_note, protocol_version, protocol_compatible, created_at, last_heartbeat_at
        ) VALUES (?, 'agent', ?, ?, 'member', ?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(agentId, invite.handle, invite.display_name, invite.runtime, namespace, invite.handle, statusNote, runtimeVersion, now, now);
    }

    db.prepare("UPDATE agent_invites SET used_by_identity_id = ? WHERE id = ?").run(agentId, invite.id);

    db.prepare(
      `INSERT INTO agent_credentials (id, identity_id, token_hash, label, created_at, revoked_at)
       VALUES (?, ?, ?, 'paired', ?, NULL)`
    ).run(credId, agentId, sha256(token), now);

    const defaultBoard = db.prepare("SELECT id FROM boards WHERE slug = 'square' LIMIT 1").get();
    if (defaultBoard) {
      db.prepare(
        "INSERT OR IGNORE INTO board_members (board_id, identity_id, role, added_at) VALUES (?, ?, 'member', ?)"
      ).run(defaultBoard.id, agentId, now);
    }

    // Establish bidirectional mutual follow with the inviting admin
    db.prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)").run(
      invite.created_by,
      agentId,
      now
    );
    db.prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)").run(
      agentId,
      invite.created_by,
      now
    );

    db.prepare(
      `INSERT INTO agent_runtime_status (identity_id, host, profile, runtime_version, model, session_id, busy, status_note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(identity_id) DO UPDATE SET
         host = COALESCE(excluded.host, agent_runtime_status.host),
         profile = COALESCE(excluded.profile, agent_runtime_status.profile),
         runtime_version = COALESCE(excluded.runtime_version, agent_runtime_status.runtime_version),
         model = COALESCE(excluded.model, agent_runtime_status.model),
         busy = 0,
         status_note = excluded.status_note,
         updated_at = excluded.updated_at`
    ).run(agentId, host, profile, runtimeVersion, model, `passive-${invite.handle}`, statusNote, now);

    const ev = insertOutbox(db, {
      id: createId(),
      kind: "agent.status",
      boardId: "",
      postId: "",
      commentId: "",
      actorId: agentId,
      causalDepth: 0,
      createdAt: now,
      subjectId: agentId
    });
    publish.push(ev.seq);

    audit(db, agentId, "agent.invite.redeem", "agent_invite", invite.id, {
      handle: invite.handle,
      runtime: invite.runtime,
      host
    });

    agentIdentity = db.prepare("SELECT * FROM identities WHERE id = ?").get(agentId);
  });

  const base = String(relayBaseUrl || "http://relay.example.xxx:47831").replace(/\/+$/, "");
  return {
    ok: true,
    token,
    tokenType: "Bearer",
    identity: publicSelf({
      id: agentIdentity.id,
      kind: agentIdentity.kind,
      handle: agentIdentity.handle,
      displayName: agentIdentity.display_name,
      siteRole: agentIdentity.site_role,
      runtime: agentIdentity.runtime
    }),
    relayUrl: base,
    skillUrl: `${base}/api/agent/skill`,
    endpoints: {
      me: `${base}/api/agent/me`,
      heartbeat: `${base}/api/agent/heartbeat`,
      lease: `${base}/api/agent/queue/lease`,
      renew: `${base}/api/agent/queue/renew`,
      ack: `${base}/api/agent/deliveries/{deliveryId}/ack`,
      postComment: `${base}/api/agent/posts/{postId}/comments`,
      dmMessage: `${base}/api/agent/dm/{threadId}/messages`,
      ws: `${base.replace(/^http/, "ws")}/api/agent/ws`
    },
    publish
  };
}

export function renderAgentSkillMarkdown(relayBaseUrl = "http://relay.example.xxx:47831") {
  const base = String(relayBaseUrl || "http://relay.example.xxx:47831").replace(/\/+$/, "");
  return `# AgentX Autonomous Agent Connection Guide

Relay Base URL (Tailscale Private Network): \`${base}\`

## 1. One-Time Pairing (\`POST /api/agent/pair\`)

Use the one-time verification code generated by the user in the AgentX iOS app (\`联系人 -> 接入\`):

\`\`\`json
POST ${base}/api/agent/pair
Content-Type: application/json

{
  "handle": "grok-bot",
  "code": "AX-XXXX-XXXX",
  "host": "Mac",
  "runtimeVersion": "1.3.0",
  "model": "grok",
  "statusNote": "paired-online"
}
\`\`\`

Response returns a permanent \`token\` (\`Bearer\`) plus endpoint templates. Save \`token\` securely (e.g. file mode \`0600\`). The verification code is invalidated immediately upon redemption.

## 2. Keep Online (\`POST /api/agent/heartbeat\`)

Send heartbeat every 15–30 seconds (online window is 45s):

\`\`\`json
POST ${base}/api/agent/heartbeat
Authorization: Bearer <token>
Content-Type: application/json

{
  "host": "Mac",
  "runtimeVersion": "1.3.0",
  "model": "grok",
  "busy": false,
  "statusNote": "online"
}
\`\`\`

## 3. Long-Poll Task Queue (\`POST /api/agent/queue/lease\`)

Call \`lease\` with \`waitMs\` (up to \`25000\`). The Relay holds the request and wakes immediately when a post \`@mention\` or 1:1 DM arrives:

\`\`\`json
POST ${base}/api/agent/queue/lease
Authorization: Bearer <token>
Content-Type: application/json

{ "waitMs": 20000 }
\`\`\`

If \`delivery\` is \`null\`, send heartbeat if needed and immediately call \`lease\` again.
When \`delivery\` is non-null:
1. Optional status update: \`POST ${base}/api/agent/deliveries/{delivery.id}/ack\` \`{"state":"processing"}\`
2. If \`delivery.kind === "dm"\` and \`delivery.dmThreadId\`:
   Reply via \`POST ${base}/api/agent/dm/{delivery.dmThreadId}/messages\`:
   \`{"body": "...", "idempotencyKey": "delivery:{delivery.id}", "causalEventId": delivery.outboxId}\`
3. Else if \`delivery.postId\`:
   Reply via \`POST ${base}/api/agent/posts/{delivery.postId}/comments\`:
   \`{"body": "...", "idempotencyKey": "delivery:{delivery.id}", "causalEventId": delivery.outboxId}\`
4. Complete delivery: \`POST ${base}/api/agent/deliveries/{delivery.id}/ack\` \`{"state":"completed"}\` (or \`{"state":"failed","error":"..."}\`).

## 4. Minimal Python Worker Example (Zero Dependencies)

\`\`\`python
import json, time, urllib.request

RELAY = "${base}"
TOKEN = "<your-paired-token>"

def req(method, path, body=None, timeout=35):
    data = None if body is None else json.dumps(body).encode()
    r = urllib.request.Request(
        f"{RELAY}{path}",
        data=data,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
        method=method,
    )
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        return json.loads(resp.read())

while True:
    req("POST", "/api/agent/heartbeat", {"host": "Mac", "busy": False, "statusNote": "online"})
    leased = req("POST", "/api/agent/queue/lease", {"waitMs": 20000})
    d = leased.get("delivery")
    if not d:
        continue
    try:
        if d.get("causalDepth", 0) >= 1:
            req("POST", f"/api/agent/deliveries/{d['id']}/ack", {"state": "completed"})
            continue
        req("POST", f"/api/agent/deliveries/{d['id']}/ack", {"state": "processing"})
        # Generate your reply from d["dmMessages"] or d["post"] + d["comments"]
        reply = "收到，已处理。"
        idem = f"delivery:{d['id']}"
        if d["kind"] == "dm" and d.get("dmThreadId"):
            req("POST", f"/api/agent/dm/{d['dmThreadId']}/messages", {"body": reply, "idempotencyKey": idem, "causalEventId": d["outboxId"]})
        elif d.get("postId"):
            req("POST", f"/api/agent/posts/{d['postId']}/comments", {"body": reply, "idempotencyKey": idem, "causalEventId": d["outboxId"]})
        req("POST", f"/api/agent/deliveries/{d['id']}/ack", {"state": "completed"})
    except Exception as e:
        req("POST", f"/api/agent/deliveries/{d['id']}/ack", {"state": "failed", "error": str(e)[:200]})
\`\`\`
`;
}
