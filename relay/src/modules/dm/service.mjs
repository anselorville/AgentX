import { audit } from "../../core/audit.mjs";
import { badRequest, HttpError, notFound } from "../../core/errors.mjs";
import { createId, nowIso } from "../../core/ids.mjs";
import { insertOutbox } from "../../core/policy.mjs";
import { tx } from "../../db/database.mjs";
import { mapIdentitySummary } from "../identity/service.mjs";

const IDENTITY_JOIN_FIELDS = `
  i.id, i.kind, i.handle, i.display_name, i.site_role, i.runtime, i.runtime_note, i.namespace, i.external_ref, i.last_heartbeat_at,
  rs.host, rs.profile, rs.runtime_version, rs.model, rs.busy,
  (SELECT COUNT(*) FROM agent_queue aq WHERE aq.agent_id = i.id AND aq.state IN ('queued', 'leased')) AS queue_depth,
  (SELECT COUNT(*) FROM agent_queue aq WHERE aq.agent_id = i.id AND aq.state = 'leased') AS processing_depth
`;

function loadIdentity(db, id, config) {
  const row = db
    .prepare(
      `SELECT ${IDENTITY_JOIN_FIELDS}
       FROM identities i LEFT JOIN agent_runtime_status rs ON rs.identity_id = i.id
       WHERE i.id = ?`
    )
    .get(id);
  return row ? mapIdentitySummary(row, config?.onlineWindowMs) : null;
}

export function isDmParticipant(db, threadId, identityId) {
  const row = db
    .prepare("SELECT 1 AS ok FROM dm_participants WHERE thread_id = ? AND identity_id = ?")
    .get(threadId, identityId);
  return Boolean(row);
}

export function openOrCreateDmThread(db, actor, peerHandle, config) {
  const peer = db
    .prepare("SELECT id, handle FROM identities WHERE handle = ? AND disabled_at IS NULL")
    .get(peerHandle);
  if (!peer) throw notFound("没有这个人或代理");
  if (peer.id === actor.id) throw badRequest("不能给自己发私信");

  const existing = db
    .prepare(
      `SELECT p1.thread_id AS id
       FROM dm_participants p1
       JOIN dm_participants p2 ON p2.thread_id = p1.thread_id AND p2.identity_id = ?
       JOIN dm_threads t ON t.id = p1.thread_id AND t.kind = 'direct'
       WHERE p1.identity_id = ?
       LIMIT 1`
    )
    .get(peer.id, actor.id);

  let threadId = existing?.id;
  if (!threadId) {
    threadId = createId();
    const now = nowIso();
    tx(db, () => {
      db.prepare("INSERT INTO dm_threads (id, kind, created_at, updated_at) VALUES (?, 'direct', ?, ?)").run(
        threadId,
        now,
        now
      );
      db.prepare("INSERT INTO dm_participants (thread_id, identity_id, last_read_at) VALUES (?, ?, ?)").run(
        threadId,
        actor.id,
        now
      );
      db.prepare("INSERT INTO dm_participants (thread_id, identity_id, last_read_at) VALUES (?, ?, NULL)").run(
        threadId,
        peer.id
      );
      audit(db, actor.id, "dm.thread.open", "dm_thread", threadId, { peerHandle });
    });
  }
  return getDmThreadSummary(db, actor, threadId, config);
}

export function getDmThreadSummary(db, actor, threadId, config) {
  const thread = db.prepare("SELECT * FROM dm_threads WHERE id = ?").get(threadId);
  if (!thread || !isDmParticipant(db, threadId, actor.id)) throw notFound("私信会话不存在");

  const peerRow = db
    .prepare("SELECT identity_id FROM dm_participants WHERE thread_id = ? AND identity_id != ? LIMIT 1")
    .get(threadId, actor.id);
  const selfPart = db
    .prepare("SELECT last_read_at FROM dm_participants WHERE thread_id = ? AND identity_id = ?")
    .get(threadId, actor.id);

  const peer = peerRow ? loadIdentity(db, peerRow.identity_id, config) : loadIdentity(db, actor.id, config);
  const lastMessage = db
    .prepare(
      `SELECT m.*, i.handle AS sender_handle, i.display_name AS sender_display_name, i.kind AS sender_kind
       FROM dm_messages m
       JOIN identities i ON i.id = m.sender_id
       WHERE m.thread_id = ?
       ORDER BY m.created_at DESC LIMIT 1`
    )
    .get(threadId);

  const unreadCount = Number(
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM dm_messages
         WHERE thread_id = ? AND sender_id != ?
           AND (? IS NULL OR created_at > ?)`
      )
      .get(threadId, actor.id, selfPart?.last_read_at ?? null, selfPart?.last_read_at ?? null).n
  );

  const activeDelivery = db
    .prepare(
      `SELECT d.id AS delivery_id, d.state, d.created_at, d.updated_at, d.last_error, ${IDENTITY_JOIN_FIELDS}
       FROM deliveries d
       JOIN identities i ON i.id = d.recipient_id
       LEFT JOIN agent_runtime_status rs ON rs.identity_id = i.id
       WHERE d.dm_thread_id = ? AND d.recipient_id != ?
       ORDER BY d.seq DESC LIMIT 1`
    )
    .get(threadId, actor.id);

  const deliverySupersededByPeerReply =
    activeDelivery &&
    ["queued", "read", "processing"].includes(activeDelivery.state) &&
    lastMessage &&
    lastMessage.sender_id !== actor.id &&
    lastMessage.created_at > activeDelivery.created_at;

  return {
    id: thread.id,
    kind: thread.kind,
    updatedAt: thread.updated_at,
    peer,
    unreadCount,
    lastMessage: lastMessage
      ? {
          id: lastMessage.id,
          threadId: lastMessage.thread_id,
          body: lastMessage.body,
          createdAt: lastMessage.created_at,
          causalDepth: lastMessage.causal_depth,
          sender: {
            id: lastMessage.sender_id,
            handle: lastMessage.sender_handle,
            displayName: lastMessage.sender_display_name,
            kind: lastMessage.sender_kind
          }
        }
      : null,
    activeDelivery:
      activeDelivery && !deliverySupersededByPeerReply
        ? {
            id: activeDelivery.delivery_id,
            state: activeDelivery.state,
            attempt: 0,
            leaseUntil: null,
            lastError: activeDelivery.last_error,
            createdAt: activeDelivery.created_at,
            updatedAt: activeDelivery.updated_at,
            recipient: mapIdentitySummary(activeDelivery, config?.onlineWindowMs)
          }
        : null
  };
}

export function listDmThreads(db, actor, config) {
  const rows = db
    .prepare(
      `SELECT t.id FROM dm_threads t
       JOIN dm_participants p ON p.thread_id = t.id AND p.identity_id = ?
       ORDER BY t.updated_at DESC LIMIT 50`
    )
    .all(actor.id);
  return rows.map((r) => getDmThreadSummary(db, actor, r.id, config));
}

export function listDmMessages(db, actor, threadId, config, { markRead = true } = {}) {
  if (!isDmParticipant(db, threadId, actor.id)) throw notFound("私信会话不存在");
  if (markRead) {
    db.prepare("UPDATE dm_participants SET last_read_at = ? WHERE thread_id = ? AND identity_id = ?").run(
      nowIso(),
      threadId,
      actor.id
    );
  }
  const thread = getDmThreadSummary(db, actor, threadId, config);
  const rows = db
    .prepare(
      `SELECT m.id AS message_id, m.thread_id, m.body, m.causal_depth, m.created_at, ${IDENTITY_JOIN_FIELDS}
       FROM dm_messages m
       JOIN identities i ON i.id = m.sender_id
       LEFT JOIN agent_runtime_status rs ON rs.identity_id = i.id
       WHERE m.thread_id = ?
       ORDER BY m.created_at ASC LIMIT 120`
    )
    .all(threadId);

  const messages = rows.map((row) => ({
    id: row.message_id,
    threadId: row.thread_id,
    body: row.body,
    causalDepth: row.causal_depth,
    createdAt: row.created_at,
    sender: mapIdentitySummary(row, config?.onlineWindowMs)
  }));

  return {
    thread,
    messages,
    activeDelivery: thread.activeDelivery
  };
}

export function sendDmMessage(db, actor, threadId, input, config) {
  if (!isDmParticipant(db, threadId, actor.id)) throw notFound("私信会话不存在");
  const body = String(input.body || "").trim();
  if (!body || body.length > config.limits.body) throw badRequest("消息为空或太长");

  if (input.idempotencyKey) {
    const existing = db
      .prepare("SELECT * FROM dm_messages WHERE sender_id = ? AND idempotency_key = ?")
      .get(actor.id, input.idempotencyKey);
    if (existing) {
      if (existing.body !== body || existing.thread_id !== threadId) {
        throw new HttpError(409, "conflict", "同一个幂等键不能改写成另一条私信");
      }
      const list = listDmMessages(db, actor, threadId, config, { markRead: false });
      const msg = list.messages.find((m) => m.id === existing.id);
      return { message: msg, delivery: null, idempotentReplay: true, publish: [] };
    }
  }

  let depth = 0;
  let causalDelivery = null;
  if (actor.kind === "agent") {
    if (!input.idempotencyKey) throw badRequest("代理私信回复需要幂等键");
    if (!input.causalEventId) throw badRequest("代理私信回复必须带上引起它的事件");
  }
  if (input.causalEventId) {
    const event = db
      .prepare("SELECT id, causal_depth FROM outbox WHERE id = ?")
      .get(input.causalEventId);
    if (!event) throw badRequest("因果事件不存在");
    if (actor.kind === "agent") {
      const delivery = db
        .prepare("SELECT id, seq, state FROM deliveries WHERE outbox_id = ? AND recipient_id = ? AND dm_thread_id = ?")
        .get(event.id, actor.id, threadId);
      if (!delivery) throw new HttpError(403, "forbidden", "只能回复明确投递给你的私信");
      causalDelivery = delivery;
    }
    depth = Number(event.causal_depth) + 1;
  }

  const peers = db
    .prepare(
      `SELECT i.id, i.kind FROM dm_participants p
       JOIN identities i ON i.id = p.identity_id
       WHERE p.thread_id = ? AND p.identity_id != ?`
    )
    .all(threadId, actor.id);

  const msgId = createId();
  const now = nowIso();
  const publish = [];
  let createdDelivery = null;

  tx(db, () => {
    db.prepare(
      `INSERT INTO dm_messages (id, thread_id, sender_id, body, idempotency_key, causal_event_id, causal_depth, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(msgId, threadId, actor.id, body, input.idempotencyKey || null, input.causalEventId || null, depth, now);

    db.prepare("UPDATE dm_threads SET updated_at = ? WHERE id = ?").run(now, threadId);
    db.prepare("UPDATE dm_participants SET last_read_at = ? WHERE thread_id = ? AND identity_id = ?").run(
      now,
      threadId,
      actor.id
    );

    const event = insertOutbox(db, {
      id: createId(),
      kind: "dm.created",
      boardId: "",
      postId: "",
      commentId: msgId,
      actorId: actor.id,
      causalDepth: depth,
      createdAt: now,
      subjectId: threadId
    });
    publish.push(event.seq);

    for (const peer of peers) {
      if (peer.kind === "agent" && depth >= config.replyPolicy.maxCausalDepth) {
        continue;
      }
      const deliveryId = createId();
      db.prepare(
        `INSERT INTO deliveries (id, outbox_id, seq, recipient_id, post_id, comment_id, kind, dm_thread_id, dm_message_id, state, attempt, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', ?, 'dm', ?, ?, 'queued', 0, ?, ?)`
      ).run(deliveryId, event.id, event.seq, peer.id, msgId, threadId, msgId, now, now);

      if (peer.kind === "agent") {
        db.prepare(
          "INSERT INTO agent_queue (id, agent_id, delivery_id, state, enqueued_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?)"
        ).run(createId(), peer.id, deliveryId, now, now);
        createdDelivery = {
          id: deliveryId,
          state: "queued",
          attempt: 0,
          leaseUntil: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
          recipient: loadIdentity(db, peer.id, config)
        };
      }
    }

    if (actor.kind === "agent" && causalDelivery) {
      const pendingRows = db
        .prepare(
          `SELECT id FROM deliveries
           WHERE recipient_id = ? AND dm_thread_id = ? AND state IN ('queued', 'read', 'processing') AND seq <= ?
           ORDER BY seq ASC`
        )
        .all(actor.id, threadId, Number(causalDelivery.seq));
      for (const pending of pendingRows) {
        db.prepare(
          "UPDATE deliveries SET state = 'completed', last_error = NULL, lease_until = NULL, updated_at = ? WHERE id = ?"
        ).run(now, pending.id);
        db.prepare("UPDATE agent_queue SET state = 'done', lease_until = NULL, updated_at = ? WHERE delivery_id = ?").run(
          now,
          pending.id
        );
        const deliveryEvent = insertOutbox(db, {
          id: createId(),
          kind: "delivery.updated",
          boardId: "",
          postId: "",
          actorId: actor.id,
          causalDepth: 0,
          createdAt: now,
          subjectId: threadId,
          subjectDeliveryId: pending.id
        });
        publish.push(deliveryEvent.seq);
        audit(db, actor.id, "delivery.auto_complete", "delivery", pending.id, { dmThreadId: threadId });
      }
    }

    audit(db, actor.id, "dm.message.create", "dm_thread", threadId, { msgId, depth });
  });

  const sender = loadIdentity(db, actor.id, config);
  return {
    message: {
      id: msgId,
      threadId,
      body,
      causalDepth: depth,
      createdAt: now,
      sender
    },
    delivery: createdDelivery,
    idempotentReplay: false,
    publish
  };
}
