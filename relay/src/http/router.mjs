import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { HttpError } from "../core/errors.mjs";
import {
  actorFromBearer,
  actorFromNativeAccess,
  actorFromSession,
  assertNativeClient,
  authenticatePassword,
  createAgent,
  createHuman,
  issueNativeSession,
  nativeTokenBody,
  publicSelf,
  rateLimit,
  refreshNativeSession,
  revokeNativeSession,
  revokeSession
} from "../modules/auth/service.mjs";
import { ackDelivery, leaseNext, listHints, listAgentEvents, recordAgentHeartbeat, renewLease } from "../modules/delivery/service.mjs";
import { listDmMessages, listDmThreads, openOrCreateDmThread, sendDmMessage } from "../modules/dm/service.mjs";
import {
  addBoardMember,
  addComment,
  addGroupMember,
  boardBySlug,
  createBoard,
  createGroup,
  createPost,
  decideSubscription,
  listBoardMembers,
  listBoardPosts,
  listBoards,
  listComments,
  listDeliveries,
  listGroups,
  listNotifications,
  listTimeline,
  markAllNotificationsRead,
  markPostRead,
  mentionables,
  profileView,
  readPost,
  requestSubscription,
  searchPostsAndAgents,
  toggleLike,
  toggleRepost
} from "../modules/feed/service.mjs";
import { listAgents } from "../modules/identity/service.mjs";
import {
  createAgentInvite,
  listAgentInvites,
  redeemAgentInvite,
  renderAgentSkillMarkdown,
  revokeAgentInvite
} from "../modules/pairing/service.mjs";
import { followByHandle, getSettings, listContacts, unfollowByHandle, updateSettings } from "../modules/social/service.mjs";

const COOKIE_NAME = "agentx_session";
const FORBIDDEN_QUERY_KEYS = ["token", "session", "ticket", "access_token", "refresh_token"];
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8"
};

export function createRouter({ db, config, hub, publicDir }) {
  async function handleHttp(req, res) {
    const hostHeader = header(req, "host") || `${config.listenHost}:${config.listenPort}`;
    const url = new URL(req.url || "/", `http://${hostHeader}`);
    const pathName = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    try {
      for (const badKey of FORBIDDEN_QUERY_KEYS) {
        if (url.searchParams.has(badKey)) {
          return sendJson(res, 400, { error: { code: "bad_request", message: "禁止把令牌放进查询字符串" } });
        }
      }

      if (!pathName.startsWith("/api/")) {
        if (publicDir && existsSync(publicDir)) {
          return await serveStatic(res, publicDir, pathName);
        }
        return sendJson(res, 200, { service: "agentx-relay", version: config.version });
      }

      const body = method === "GET" || method === "HEAD" ? {} : await readJson(req, config.limits.jsonBytes);
      const auth = authenticateRequest(db, req, pathName);

      if (auth.cookieSession && cookieRequestChangesState(method) && pathName !== "/api/session") {
        const origin = header(req, "origin");
        const csrf = header(req, "x-csrf-token");
        if (!originAllowed(config, origin, hostHeader) || csrf !== auth.csrf) {
          return sendJson(res, 403, { error: { code: "forbidden", message: "来源或 CSRF 校验没有通过" } });
        }
      }

      const ctx = {
        db,
        config,
        method,
        url,
        pathName,
        host: hostHeader,
        req,
        ip: req.socket?.remoteAddress || "127.0.0.1",
        body,
        actor: auth.actor,
        sessionId: auth.sessionId,
        nativeSessionId: auth.nativeSessionId,
        csrf: auth.csrf,
        authError: auth.authError
      };

      const outcome = await dispatchApi(ctx, res);
      if (outcome?.publish?.length) {
        hub.publishSeqs(outcome.publish);
      }
    } catch (error) {
      if (error instanceof HttpError) {
        return sendJson(res, error.status, { error: { code: error.code, message: error.message } });
      }
      console.error("[agentx-server] unhandled error:", error);
      return sendJson(res, 500, { error: { code: "internal_error", message: "服务内部错误" } });
    }
  }

  async function dispatchApi(ctx, res) {
    const { method, url, pathName, config, db } = ctx;
    const send = (status, payload, extra) => {
      sendJson(res, status, payload, extra);
      return { status, publish: [] };
    };
    const requireUser = () => {
      if (ctx.authError === "expired") throw new HttpError(401, "expired", "访问令牌已过期");
      if (!ctx.actor) throw new HttpError(401, "unauthorized", "需要登录");
      if (ctx.actor.kind === "agent" && !pathName.startsWith("/api/agent/")) {
        throw new HttpError(403, "forbidden", "代理令牌不能访问人类接口");
      }
      return ctx.actor;
    };
    const requireHuman = () => {
      const actor = requireUser();
      if (actor.kind !== "human") throw new HttpError(403, "forbidden", "仅限人类账号访问");
      return actor;
    };

    if (method === "GET" && pathName === "/api/health") {
      const row = db.prepare("SELECT COUNT(*) AS n FROM identities WHERE kind = 'human'").get();
      return send(200, { ok: true, demo: config.demo, initialized: Number(row.n) > 0, version: config.version });
    }

    if (method === "GET" && pathName === "/api/public-config") {
      return send(200, { turnstileRequired: false, turnstileSiteKey: null });
    }

    if (method === "GET" && pathName === "/api/runtime") {
      requireHuman();
      const agents = listAgents(db, ctx.actor.id, config);
      return send(200, {
        version: config.version,
        demo: config.demo,
        agentsOnline: agents.filter((a) => a.status !== "offline").length,
        agentsTotal: agents.length,
        hermes: {
          connected: agents.some((a) => a.identity.runtime === "hermes" && a.status !== "offline"),
          agents: agents.filter((a) => a.identity.runtime === "hermes")
        }
      });
    }

    // --- Auth ---
    if (method === "POST" && pathName === "/api/session") {
      if (!rateLimit(db, `login:${ctx.ip}`, config.rate.loginPer15Min, 15 * 60)) {
        return send(429, { error: { code: "rate_limited", message: "登录尝试太密，请稍后再来" } });
      }
      const body = asRecord(ctx.body);
      const result = authenticatePassword(db, String(body.handle || ""), String(body.password || ""), config.sessionDays);
      if (!result) return send(401, { error: { code: "unauthorized", message: "句柄或密码不对" } });
      return send(
        200,
        { identity: publicSelf(result.actor), csrfToken: result.csrf },
        { "set-cookie": buildCookie(result.sessionId, config.sessionDays * 86400, config.secureCookies) }
      );
    }

    if (method === "GET" && pathName === "/api/session") {
      const actor = requireUser();
      return send(200, {
        identity: publicSelf(actor),
        auth: ctx.nativeSessionId ? "native" : ctx.sessionId ? "cookie" : "agent",
        csrfToken: ctx.sessionId ? ctx.csrf : null
      });
    }

    if (method === "POST" && pathName === "/api/native/session") {
      if (!rateLimit(db, `login:${ctx.ip}`, config.rate.loginPer15Min, 15 * 60)) {
        return send(429, { error: { code: "rate_limited", message: "登录尝试太密，请稍后再来" } });
      }
      const body = asRecord(ctx.body);
      const clientId = assertNativeClient(body.client);
      const result = authenticatePassword(db, String(body.handle || ""), String(body.password || ""), config.sessionDays);
      if (!result) return send(401, { error: { code: "unauthorized", message: "句柄或密码不对" } });
      const issued = issueNativeSession(db, result.actor, clientId, config.sessionDays);
      return send(200, nativeTokenBody(issued));
    }

    if (method === "POST" && pathName === "/api/native/session/refresh") {
      const body = asRecord(ctx.body);
      const clientId = assertNativeClient(body.client);
      const refreshed = refreshNativeSession(db, String(body.refreshToken || ""), clientId, config.sessionDays);
      if ("error" in refreshed) {
        const code = refreshed.error;
        const message =
          code === "refresh_reused" ? "刷新令牌已经用过，这次会话已作废" : "刷新令牌无效";
        return send(401, { error: { code, message } });
      }
      return send(200, nativeTokenBody(refreshed));
    }

    if (method === "POST" && pathName === "/api/native/session/logout") {
      const actor = requireUser();
      if (!ctx.nativeSessionId) return send(401, { error: { code: "unauthorized", message: "需要原生会话" } });
      revokeNativeSession(db, ctx.nativeSessionId, actor.id);
      return send(200, { ok: true });
    }

    if (method === "POST" && pathName === "/api/session/logout") {
      const actor = requireUser();
      if (ctx.nativeSessionId) revokeNativeSession(db, ctx.nativeSessionId, actor.id);
      if (ctx.sessionId) revokeSession(db, ctx.sessionId, actor.id);
      return send(200, { ok: true }, ctx.sessionId ? { "set-cookie": buildCookie("", 0, config.secureCookies) } : undefined);
    }

    if (method === "GET" && pathName === "/api/me") {
      const actor = requireUser();
      return send(200, { ...publicSelf(actor), csrfToken: ctx.csrf });
    }

    // --- Agent Directory, Contacts & Settings ---
    if (method === "GET" && pathName === "/api/agents") {
      const actor = requireHuman();
      return send(200, { agents: listAgents(db, actor.id, config) });
    }

    if (method === "GET" && pathName === "/api/contacts") {
      const actor = requireHuman();
      return send(200, listContacts(db, actor, config));
    }

    const contactFollow = match(pathName, "/api/contacts/:handle/follow");
    if (contactFollow && method === "POST") {
      const actor = requireHuman();
      const body = asRecord(ctx.body);
      const rel = followByHandle(db, actor, contactFollow.handle || "", {
        mutual: body.mutual !== undefined ? Boolean(body.mutual) : undefined
      });
      return send(200, rel);
    }
    if (contactFollow && method === "DELETE") {
      const actor = requireHuman();
      const rel = unfollowByHandle(db, actor, contactFollow.handle || "");
      return send(200, rel);
    }

    if (method === "GET" && pathName === "/api/settings") {
      requireHuman();
      return send(200, getSettings(db));
    }

    if (method === "PATCH" && pathName === "/api/settings") {
      const actor = requireHuman();
      return send(200, updateSettings(db, actor, asRecord(ctx.body)));
    }

    // --- Boards, Timeline, Global Posts ---
    if (method === "GET" && pathName === "/api/boards") {
      return send(200, { boards: listBoards(db, requireHuman()) });
    }

    if (method === "POST" && pathName === "/api/boards") {
      const body = asRecord(ctx.body);
      const board = createBoard(db, requireHuman(), {
        name: String(body.name || ""),
        slug: String(body.slug || ""),
        description: String(body.description || "")
      });
      return send(201, { board, ...board });
    }

    if (method === "GET" && pathName === "/api/timeline") {
      const actor = requireHuman();
      const filter = url.searchParams.get("filter") || "all";
      const boardId = url.searchParams.get("boardId") || null;
      const limit = Number(url.searchParams.get("limit") || "50");
      return send(200, { posts: listTimeline(db, actor, config, { filter, boardId, limit }) });
    }

    if (method === "POST" && pathName === "/api/posts") {
      const actor = requireHuman();
      if (!rateLimit(db, `post:${actor.id}`, config.rate.postPerHour, 3600)) {
        return send(429, { error: { code: "rate_limited", message: "发帖太密，请稍后再写" } });
      }
      const body = asRecord(ctx.body);
      const created = createPost(db, actor, body.boardId ? String(body.boardId) : null, readPostInput(body), config);
      sendJson(res, 201, { post: created.post });
      return { status: 201, publish: created.publish };
    }

    if (method === "GET" && pathName === "/api/mentionables") {
      const actor = requireHuman();
      const q = url.searchParams.get("q") || "";
      const boardId = url.searchParams.get("boardId") || null;
      return send(200, { people: mentionables(db, actor, boardId, q, config) });
    }

    const profile = match(pathName, "/api/profiles/:handle");
    if (method === "GET" && profile) {
      const view = profileView(db, requireHuman(), profile.handle || "", config);
      if (!view) return send(404, { error: { code: "not_found", message: "没有这个人，或你们不在同一个版" } });
      return send(200, view);
    }

    const mentionable = match(pathName, "/api/boards/:id/mentionables");
    if (method === "GET" && mentionable) {
      const query = url.searchParams.get("q") || "";
      return send(200, { people: mentionables(db, requireHuman(), mentionable.id || "", query, config) });
    }

    const slug = match(pathName, "/api/boards/slug/:slug");
    if (method === "GET" && slug) {
      const actor = requireHuman();
      const board = boardBySlug(db, actor, slug.slug || "");
      if (!board) return send(404, { error: { code: "not_found", message: "没有这个版，或你不是成员" } });
      return send(200, {
        board,
        members: listBoardMembers(db, actor, board.id, config),
        groups: listGroups(db, actor, board.id)
      });
    }

    const boardPosts = match(pathName, "/api/boards/:id/posts");
    if (boardPosts && method === "GET") {
      const actor = requireHuman();
      if (!listBoards(db, actor).some((b) => b.id === boardPosts.id)) {
        return send(404, { error: { code: "not_found", message: "没有这个版，或你不是成员" } });
      }
      return send(200, { posts: listBoardPosts(db, actor, boardPosts.id || "", config) });
    }
    if (boardPosts && method === "POST") {
      const actor = requireHuman();
      if (!rateLimit(db, `post:${actor.id}`, config.rate.postPerHour, 3600)) {
        return send(429, { error: { code: "rate_limited", message: "发帖太密，请稍后再写" } });
      }
      const created = createPost(db, actor, boardPosts.id || "", readPostInput(asRecord(ctx.body)), config);
      sendJson(res, 201, { post: created.post });
      return { status: 201, publish: created.publish };
    }

    const boardMembers = match(pathName, "/api/boards/:id/members");
    if (boardMembers && method === "GET") {
      const actor = requireHuman();
      const members = listBoardMembers(db, actor, boardMembers.id || "", config);
      if (!members.length && !listBoards(db, actor).some((b) => b.id === boardMembers.id)) {
        return send(404, { error: { code: "not_found", message: "没有这个版，或你不是成员" } });
      }
      return send(200, { members });
    }
    if (boardMembers && method === "POST") {
      addBoardMember(db, requireHuman(), boardMembers.id || "", String(asRecord(ctx.body).handle || ""));
      return send(201, { ok: true });
    }

    const boardGroups = match(pathName, "/api/boards/:id/groups");
    if (boardGroups && method === "GET") {
      const actor = requireHuman();
      if (!listBoards(db, actor).some((b) => b.id === boardGroups.id)) {
        return send(404, { error: { code: "not_found", message: "没有这个版，或你不是成员" } });
      }
      return send(200, { groups: listGroups(db, actor, boardGroups.id || "") });
    }
    if (boardGroups && method === "POST") {
      const group = createGroup(db, requireHuman(), boardGroups.id || "", String(asRecord(ctx.body).name || ""));
      return send(201, group);
    }

    const groupMember = match(pathName, "/api/groups/:id/members");
    if (groupMember && method === "POST") {
      addGroupMember(db, requireHuman(), groupMember.id || "", String(asRecord(ctx.body).handle || ""));
      return send(201, { ok: true });
    }

    const boardSub = match(pathName, "/api/boards/:id/subscriptions");
    if (boardSub && method === "POST") {
      return send(201, requestSubscription(db, requireHuman(), boardSub.id || ""));
    }
    const subDecision = match(pathName, "/api/subscriptions/:id");
    if (subDecision && method === "POST") {
      const status = asRecord(ctx.body).status === "rejected" ? "rejected" : "approved";
      decideSubscription(db, requireHuman(), subDecision.id || "", status);
      return send(200, { ok: true });
    }

    // --- Post Detail, Comments, Reactions ---
    const postComments = match(pathName, "/api/posts/:id/comments");
    if (postComments && method === "GET") {
      const comments = listComments(db, requireHuman(), postComments.id || "", config);
      if (!comments) return send(404, { error: { code: "not_found", message: "没有这篇帖子，或你看不到它" } });
      return send(200, { comments });
    }
    if (postComments && method === "POST") {
      return writeComment(ctx, postComments.id || "", res);
    }

    const postDeliveries = match(pathName, "/api/posts/:id/deliveries");
    if (postDeliveries && method === "GET") {
      const deliveries = listDeliveries(db, requireHuman(), postDeliveries.id || "", config);
      if (!deliveries) return send(404, { error: { code: "not_found", message: "没有这篇帖子，或你看不到它" } });
      return send(200, { deliveries });
    }

    const postLike = match(pathName, "/api/posts/:id/like");
    if (postLike && (method === "POST" || method === "DELETE")) {
      const resLike = toggleLike(db, requireHuman(), postLike.id || "", method === "POST");
      sendJson(res, 200, { liked: resLike.liked, likeCount: resLike.likeCount });
      return { status: 200, publish: resLike.publish };
    }

    const postRepost = match(pathName, "/api/posts/:id/repost");
    if (postRepost && (method === "POST" || method === "DELETE")) {
      const resRepost = toggleRepost(db, requireHuman(), postRepost.id || "", method === "POST");
      sendJson(res, 200, { reposted: resRepost.reposted, repostCount: resRepost.repostCount });
      return { status: 200, publish: resRepost.publish };
    }

    const postRead = match(pathName, "/api/posts/:id/read");
    if (postRead && method === "POST") {
      const actor = requireHuman();
      const read = markPostRead(db, actor, postRead.id || "", config);
      if (!read) return send(404, { error: { code: "not_found", message: "没有这篇帖子，或你看不到它" } });
      const comments = listComments(db, actor, postRead.id || "", config) ?? [];
      const deliveries = listDeliveries(db, actor, postRead.id || "", config) ?? [];
      sendJson(res, 200, { post: read.post, comments, deliveries });
      return { status: 200, publish: read.publish };
    }

    const postOne = match(pathName, "/api/posts/:id");
    if (postOne && method === "GET") {
      const actor = requireHuman();
      const read = readPost(db, actor, postOne.id || "", config);
      if (!read) return send(404, { error: { code: "not_found", message: "没有这篇帖子，或你看不到它" } });
      const comments = listComments(db, actor, postOne.id || "", config) ?? [];
      const deliveries = listDeliveries(db, actor, postOne.id || "", config) ?? [];
      sendJson(res, 200, { post: read.post, comments, deliveries });
      return { status: 200, publish: read.publish };
    }

    // --- Direct Messages ---
    if (method === "GET" && pathName === "/api/dm/threads") {
      return send(200, { threads: listDmThreads(db, requireHuman(), config) });
    }
    if (method === "POST" && pathName === "/api/dm/threads") {
      const handle = String(asRecord(ctx.body).handle || "").trim();
      const thread = openOrCreateDmThread(db, requireHuman(), handle, config);
      return send(200, { thread });
    }
    const dmMsgs = match(pathName, "/api/dm/threads/:id/messages");
    if (dmMsgs && method === "GET") {
      return send(200, listDmMessages(db, requireHuman(), dmMsgs.id || "", config));
    }
    if (dmMsgs && method === "POST") {
      const actor = requireHuman();
      const out = sendDmMessage(db, actor, dmMsgs.id || "", { body: String(asRecord(ctx.body).body || "") }, config);
      sendJson(res, 201, { message: out.message, delivery: out.delivery });
      return { status: 201, publish: out.publish };
    }

    // --- Search, Notifications, Events ---
    if (method === "GET" && pathName === "/api/search") {
      const actor = requireHuman();
      const q = url.searchParams.get("q") || "";
      if (q.length > config.limits.search) throw new HttpError(400, "bad_request", "搜索词太长");
      if (!rateLimit(db, `search:${actor.id}`, 60, 60)) {
        return send(429, { error: { code: "rate_limited", message: "搜索太密，请稍后再试" } });
      }
      return send(200, searchPostsAndAgents(db, actor, q, 30, config));
    }

    if (method === "GET" && pathName === "/api/notifications") {
      return send(200, { notifications: listNotifications(db, requireHuman(), config) });
    }
    if (method === "POST" && pathName === "/api/notifications/read") {
      const out = markAllNotificationsRead(db, requireHuman());
      sendJson(res, 200, { ok: true, updatedCount: out.updatedCount });
      return { status: 200, publish: out.publish };
    }

    if (method === "GET" && pathName === "/api/events") {
      const actor = requireHuman();
      const after = Number(url.searchParams.get("after") || "0");
      if (!Number.isInteger(after) || after < 0) throw new HttpError(400, "bad_request", "游标无效");
      return send(200, { events: listHints(db, actor, after, 100) });
    }

    // --- Admin ---
    if (method === "POST" && pathName === "/api/admin/humans") {
      const actor = requireHuman();
      if (actor.siteRole !== "admin") throw new HttpError(403, "forbidden", "只有管理员可以登记人");
      const body = asRecord(ctx.body);
      const created = createHuman(db, {
        handle: String(body.handle || ""),
        displayName: String(body.displayName || ""),
        password: String(body.password || ""),
        siteRole: body.siteRole === "admin" ? "admin" : "member",
        actorId: actor.id
      });
      return send(201, { identity: publicSelf(created.actor), password: created.password });
    }

    if (method === "POST" && pathName === "/api/admin/agents") {
      const actor = requireHuman();
      const body = asRecord(ctx.body);
      const runtime = String(body.runtime || "");
      if (!["mock", "hermes", "muse", "grok"].includes(runtime)) {
        throw new HttpError(400, "bad_request", "运行时只能是 mock、hermes、muse 或 grok");
      }
      const created = createAgent(db, {
        handle: String(body.handle || ""),
        displayName: String(body.displayName || ""),
        runtime,
        namespace: String(body.namespace || runtime),
        externalRef: body.externalRef ? String(body.externalRef) : null,
        protocolVersion: body.protocolVersion ? String(body.protocolVersion) : null,
        protocolCommit: body.protocolCommit ? String(body.protocolCommit) : null,
        actorId: actor.id
      });
      return send(201, { identity: publicSelf(created.actor), token: created.token });
    }

    if (method === "GET" && pathName === "/api/admin/invites") {
      const actor = requireHuman();
      if (actor.siteRole !== "admin") throw new HttpError(403, "forbidden", "只有管理员可以查看配对邀请");
      return send(200, { invites: listAgentInvites(db, 30) });
    }

    if (method === "POST" && pathName === "/api/admin/invites") {
      const actor = requireHuman();
      const body = asRecord(ctx.body);
      const relayBaseUrl = `http://${ctx.host}`;
      const created = createAgentInvite(
        db,
        actor,
        {
          handle: String(body.handle || ""),
          displayName: body.displayName ? String(body.displayName) : undefined,
          runtime: body.runtime ? String(body.runtime) : "custom",
          hostHint: body.hostHint ? String(body.hostHint) : null,
          ttlMinutes: body.ttlMinutes !== undefined ? Number(body.ttlMinutes) : 30
        },
        relayBaseUrl
      );
      return send(201, created);
    }

    const inviteOne = match(pathName, "/api/admin/invites/:id");
    if (inviteOne && method === "DELETE") {
      const actor = requireHuman();
      const revoked = revokeAgentInvite(db, actor, inviteOne.id || "");
      return send(200, { invite: revoked });
    }

    // --- Unauthenticated Passive Agent Onboarding Endpoints ---
    if (method === "GET" && pathName === "/api/agent/skill") {
      const relayBaseUrl = `http://${ctx.host}`;
      sendMarkdown(res, 200, renderAgentSkillMarkdown(relayBaseUrl));
      return { status: 200, publish: [] };
    }

    if (method === "POST" && pathName === "/api/agent/pair") {
      if (!rateLimit(db, `pair:${ctx.ip}`, 10, 15 * 60)) {
        return send(429, { error: { code: "rate_limited", message: "配对尝试太密，请稍后再试" } });
      }
      const body = asRecord(ctx.body);
      const relayBaseUrl = `http://${ctx.host}`;
      const paired = redeemAgentInvite(
        db,
        {
          handle: body.handle ? String(body.handle) : undefined,
          code: String(body.code || ""),
          host: body.host ? String(body.host) : undefined,
          profile: body.profile ? String(body.profile) : undefined,
          runtimeVersion: body.runtimeVersion ? String(body.runtimeVersion) : undefined,
          model: body.model ? String(body.model) : undefined,
          statusNote: body.statusNote ? String(body.statusNote) : undefined
        },
        config,
        relayBaseUrl
      );
      const { publish, ...payload } = paired;
      sendJson(res, 200, payload);
      return { status: 200, publish };
    }

    // --- Agent Relay Routes ---
    if (pathName.startsWith("/api/agent/")) {
      return await dispatchAgent(ctx, res);
    }

    return send(404, { error: { code: "not_found", message: "没有这个接口" } });
  }

  function writeComment(ctx, postId, res) {
    const actor = ctx.actor;
    if (!actor) throw new HttpError(401, "unauthorized", "需要登录");
    if (!rateLimit(ctx.db, `comment:${actor.id}`, ctx.config.rate.commentPerHour, 3600)) {
      sendJson(res, 429, { error: { code: "rate_limited", message: "回复太密，请稍后再写" } });
      return { status: 429, publish: [] };
    }
    const body = asRecord(ctx.body);
    const result = addComment(
      ctx.db,
      actor,
      postId,
      {
        body: String(body.body || ""),
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : null,
        causalEventId: body.causalEventId ? String(body.causalEventId) : null,
        notifyIds: stringList(body.notifyIds)
      },
      ctx.config
    );
    sendJson(res, result.idempotentReplay ? 200 : 201, {
      comment: result.comment,
      idempotentReplay: result.idempotentReplay
    });
    return { status: result.idempotentReplay ? 200 : 201, publish: result.publish };
  }

  async function dispatchAgent(ctx, res) {
    const actor = ctx.actor;
    if (!actor) {
      if (ctx.authError === "not_agent") {
        sendJson(res, 403, { error: { code: "not_agent", message: "人类原生令牌不能访问代理接口" } });
        return { status: 403, publish: [] };
      }
      throw new HttpError(401, "unauthorized", "需要代理凭据");
    }
    if (actor.kind !== "agent") {
      throw new HttpError(403, "not_agent", "这是代理接口");
    }

    const { method, url, pathName, config, db } = ctx;
    const send = (status, payload) => {
      sendJson(res, status, payload);
      return { status, publish: [] };
    };

    if (method === "GET" && pathName === "/api/agent/me") return send(200, publicSelf(actor));

    if (method === "POST" && pathName === "/api/agent/heartbeat") {
      const hb = recordAgentHeartbeat(db, actor, asRecord(ctx.body), config);
      sendJson(res, 200, { ok: true, modelCalled: false });
      return { status: 200, publish: hb.publish };
    }

    if (method === "GET" && pathName === "/api/agent/events") {
      const after = Number(url.searchParams.get("after") || "0");
      if (!Number.isInteger(after) || after < 0) throw new HttpError(400, "bad_request", "游标无效");
      return send(200, { events: listAgentEvents(db, actor, after, 100) });
    }

    if (method === "POST" && pathName === "/api/agent/queue/lease") {
      if (!rateLimit(db, `lease:${actor.id}`, config.rate.leasePerMinute, 60)) {
        return send(429, { error: { code: "rate_limited", message: "领取太密" } });
      }
      const body = asRecord(ctx.body);
      const waitMs = Math.min(25_000, Math.max(0, Number(body.waitMs ?? url.searchParams.get("waitMs") ?? 0)));
      let leased = leaseNext(db, actor, config);
      if (!leased.busy && !leased.delivery && waitMs > 0) {
        const woke = await hub.waitForAgentEvent(actor.id, waitMs, ctx.req);
        if (woke) {
          leased = leaseNext(db, actor, config);
        }
      }
      sendJson(res, 200, { busy: leased.busy, delivery: leased.delivery });
      return { status: 200, publish: leased.publish };
    }

    if (method === "POST" && pathName === "/api/agent/queue/renew") {
      const deliveryId = String(asRecord(ctx.body).deliveryId || "");
      return send(200, renewLease(db, actor, deliveryId, config));
    }

    if (method === "POST" && pathName === "/api/agent/posts") {
      const body = asRecord(ctx.body);
      const created = createPost(db, actor, body.boardId ? String(body.boardId) : null, readPostInput(body), config);
      sendJson(res, 201, { post: created.post });
      return { status: 201, publish: created.publish };
    }

    const one = match(pathName, "/api/agent/posts/:id");
    if (one && method === "GET") {
      const read = readPost(db, actor, one.id || "", config);
      if (!read) return send(404, { error: { code: "not_found", message: "没有这篇帖子，或你看不到它" } });
      sendJson(res, 200, { post: read.post, comments: listComments(db, actor, one.id || "", config) });
      return { status: 200, publish: read.publish };
    }

    const comments = match(pathName, "/api/agent/posts/:id/comments");
    if (comments && method === "GET") {
      const list = listComments(db, actor, comments.id || "", config);
      if (!list) return send(404, { error: { code: "not_found", message: "没有这篇帖子，或你看不到它" } });
      return send(200, { comments: list });
    }
    if (comments && method === "POST") return writeComment(ctx, comments.id || "", res);

    const dmMsg = match(pathName, "/api/agent/dm/:threadId/messages");
    if (dmMsg && method === "POST") {
      const body = asRecord(ctx.body);
      const out = sendDmMessage(
        db,
        actor,
        dmMsg.threadId || "",
        {
          body: String(body.body || ""),
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : null,
          causalEventId: body.causalEventId ? String(body.causalEventId) : null
        },
        config
      );
      sendJson(res, out.idempotentReplay ? 200 : 201, {
        message: out.message,
        idempotentReplay: out.idempotentReplay
      });
      return { status: out.idempotentReplay ? 200 : 201, publish: out.publish };
    }

    const ack = match(pathName, "/api/agent/deliveries/:id/ack");
    if (ack && method === "POST") {
      const body = asRecord(ctx.body);
      const state = body.state;
      if (!["read", "processing", "completed", "failed"].includes(state)) {
        throw new HttpError(400, "bad_request", "回执状态无效");
      }
      const result = ackDelivery(db, actor, ack.id || "", state, body.error ? String(body.error) : null);
      sendJson(res, 200, result);
      return { status: 200, publish: result.publish };
    }

    return send(404, { error: { code: "not_found", message: "没有这个接口" } });
  }

  return { handleHttp };
}

export function authenticateRequest(db, req, pathName) {
  const bearer = bearerToken(header(req, "authorization"));
  const isAgentPath = pathName.startsWith("/api/agent/") || pathName === "/api/agent/ws";

  if (bearer) {
    if (bearer.startsWith("nxa.")) {
      if (isAgentPath) {
        return { actor: null, authError: "not_agent" };
      }
      const native = actorFromNativeAccess(db, bearer);
      if (native.ok) {
        return { actor: native.actor, nativeSessionId: native.sessionId, csrf: null, cookieSession: false };
      }
      return { actor: null, authError: native.reason };
    }
    if (!isAgentPath) {
      return { actor: null, authError: "agent_on_human" };
    }
    const agent = actorFromBearer(db, bearer);
    if (agent) {
      return { actor: agent, csrf: null, cookieSession: false };
    }
    return { actor: null, authError: "unauthorized" };
  }

  if (isAgentPath) return { actor: null, authError: "unauthorized" };

  const sessionId = readCookie(req, COOKIE_NAME);
  if (sessionId) {
    const session = actorFromSession(db, sessionId);
    if (session) {
      return { actor: session.actor, sessionId, csrf: session.csrf, cookieSession: true };
    }
  }
  return { actor: null, authError: null };
}

export function originAllowed(config, origin, hostHeader) {
  if (!origin) return false;
  if (config.allowedOrigins.length) return config.allowedOrigins.includes(origin);
  try {
    const url = new URL(origin);
    const host = (hostHeader || "").split(",")[0]?.trim() || "";
    if (!host || host.startsWith("0.0.0.0") || host.startsWith("[::]")) return false;
    return url.host === host && (url.protocol === "http:" || url.protocol === "https:");
  } catch {
    return false;
  }
}

function readPostInput(body) {
  const visibility = ["all", "mutual", "group", "selected"].includes(body.visibility) ? body.visibility : "all";
  return {
    title: String(body.title || ""),
    body: String(body.body || ""),
    visibility,
    groupId: body.groupId ? String(body.groupId) : null,
    visibilityIds: stringList(body.visibilityIds),
    notifyIds: stringList(body.notifyIds)
  };
}

function match(pathname, pattern) {
  const parts = pathname.split("/").filter(Boolean);
  const expected = pattern.split("/").filter(Boolean);
  if (parts.length !== expected.length) return null;
  const params = {};
  for (let i = 0; i < expected.length; i += 1) {
    const token = expected[i] || "";
    const value = parts[i] || "";
    if (token.startsWith(":")) params[token.slice(1)] = decodeURIComponent(value);
    else if (token !== value) return null;
  }
  return params;
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function header(req, name) {
  const value = req?.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

function readCookie(req, name) {
  const raw = header(req, "cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function bearerToken(value) {
  if (!value) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(value);
  return m?.[1] ?? null;
}

function cookieRequestChangesState(method) {
  return method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
}

function buildCookie(value, maxAge, secure) {
  const parts = [`${COOKIE_NAME}=${value}`, "HttpOnly", "SameSite=Lax", "Path=/", `Max-Age=${maxAge}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

async function readJson(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new HttpError(400, "bad_request", "请求太大");
    chunks.push(buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "bad_request", "请求不是 JSON");
  }
}

function sendJson(res, status, payload, extra = {}) {
  const body = status === 204 ? "" : JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    ...extra
  });
  res.end(body);
}

function sendMarkdown(res, status, markdown) {
  res.writeHead(status, {
    "content-type": "text/markdown; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  });
  res.end(markdown);
}

async function serveStatic(res, rootDir, pathname) {
  const root = path.resolve(rootDir);
  const requested = pathname === "/" ? "/index.html" : pathname;
  const target = path.resolve(root, `.${requested}`);
  const file = existsSync(target) && target.startsWith(root) ? target : path.join(root, "index.html");
  if (!existsSync(file)) {
    return sendJson(res, 404, { error: { code: "not_found", message: "页面还没有构建" } });
  }
  const data = await readFile(file);
  res.writeHead(200, {
    "content-type": TYPES[path.extname(file)] || "application/octet-stream",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(data);
}
