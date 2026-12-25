// 控制台 API：/api/*
// 权限：由 accounts.js 的 permissions 控制（messages.read / messages.write / channels.manage / users.manage / audit.read）
import { json, randomId, randomSecret, sha256Hex, parseCookies, timingSafeEqual } from "./util.js";
import { SESSION_COOKIE, SESSION_TTL_SECONDS, sessionCookie, clearSessionCookie } from "./auth.js";
import {
  ALL_PERMISSIONS, ROLE_PERMISSIONS, permissionsForRole, hasPermission,
  envAccounts, userFromRow, hashPassword, verifyPassword,
} from "./accounts.js";
import { envDefaults, publicStorageConfig, STORAGE_TYPES } from "./storage.js";
import {
  PROVIDER_TYPES, publicProvider, normalizeBaseUrl, normalizeModels, normalizeSettings,
  DEFAULT_AI_SETTINGS, safeParseArray, previewWebhookContext, saveAiAttachment,
  getAiAttachmentBytes, getAiAttachmentMeta,
} from "./ai.js";

// ---------- 会话 ----------
async function getSession(env, request) {
  const token = parseCookies(request.headers.get("cookie") || "")[SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT * FROM sessions WHERE token_hash=?").bind(tokenHash).first();
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(tokenHash).run();
    return null;
  }
  return row;
}

export async function requireAuth(env, request) {
  const session = await getSession(env, request);
  if (!session) return null;
  // 1) D1 用户表优先
  const row = await env.DB.prepare("SELECT * FROM users WHERE username=?").bind(session.username).first();
  if (row) {
    if (row.disabled) return null;
    return { username: row.username, role: row.role, permissions: userFromRow(row).permissions, displayName: row.display_name || "" };
  }
  // 2) 环境变量兜底账号
  const envUser = envAccounts(env).get(session.username);
  if (!envUser) return null;
  return { username: envUser.username, role: envUser.role, permissions: envUser.permissions, displayName: envUser.displayName || "" };
}

export function requirePermission(user, permission) {
  if (hasPermission(user.permissions, permission)) return null;
  return json({ ok: false, error: `forbidden: 需要权限 ${permission}` }, 403);
}

function isAdminUser(user) {
  return hasPermission(user.permissions, "users.manage") || user.role === "admin";
}

export async function audit(env, actor, action, target = "", detail = "") {
  await env.DB.prepare("INSERT INTO audit_logs (actor, action, target, detail, created_at) VALUES (?,?,?,?,?)")
    .bind(actor, action, target, detail, Date.now()).run();
}

// ---------- 登录 ----------
export async function handleLogin(env, request) {
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!username || !password) return json({ ok: false, error: "用户名或密码错误" }, 401);

  let authed = null;

  // 1) D1 用户
  const row = await env.DB.prepare("SELECT * FROM users WHERE username=?").bind(username).first();
  if (row) {
    if (row.disabled) return json({ ok: false, error: "账号已被禁用" }, 403);
    if (await verifyPassword(password, row.password_hash)) {
      authed = userFromRow(row);
      await env.DB.prepare("UPDATE users SET last_login_at=? WHERE id=?").bind(Date.now(), row.id).run();
    }
  }
  // 2) 环境变量账号（D1 里没有这个用户名时才尝试）
  if (!authed) {
    const envUser = envAccounts(env).get(username);
    if (envUser && timingSafeEqual(envUser.password, password)) {
      authed = envUser;
    }
  }
  if (!authed) return json({ ok: false, error: "用户名或密码错误" }, 401);

  const token = randomSecret(32);
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO sessions (token_hash, username, role, created_at, expires_at) VALUES (?,?,?,?,?)")
    .bind(tokenHash, authed.username, authed.role, now, now + SESSION_TTL_SECONDS * 1000).run();
  await audit(env, authed.username, "login");
  const secure = new URL(request.url).protocol === "https:";
  return json({ ok: true, username: authed.username, role: authed.role, permissions: authed.permissions }, 200, { "set-cookie": sessionCookie(token, env, secure) });
}

export async function handleLogout(env, request, user) {
  const token = parseCookies(request.headers.get("cookie") || "")[SESSION_COOKIE];
  if (token) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256Hex(token)).run();
    if (user) await audit(env, user.username, "logout");
  }
  const secure = new URL(request.url).protocol === "https:";
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie(secure) });
}

export async function handleMe(env, request, user) {
  return json({
    username: user.username,
    role: user.role,
    permissions: user.permissions,
    displayName: user.displayName || "",
    telegramConfigured: !!(env.TELEGRAM_BOT_TOKEN && (env.TELEGRAM_CHAT_ID || env.TELEGRAM_STORAGE_CHAT_ID)),
    mailConfigured: !!(env.RESEND_API_KEY && env.MAIL_TO && env.MAIL_FROM),
    storage: {
      types: STORAGE_TYPES,
      envDefaults: publicStorageConfig(envDefaults(env)),
      r2Available: !!env.BUCKET,
    },
  });
}

// ---------- 通道 ----------
function slugify(input) {
  return String(input || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "channel";
}

function publicChannel(c, env) {
  let storageConfig = {};
  try { storageConfig = JSON.parse(c.storage_config || "{}"); } catch {}
  const envCfg = envDefaults(env);
  const merged = { ...envCfg, ...(c.storage_type && c.storage_type !== "disabled" ? { ...storageConfig, type: c.storage_type } : { type: "disabled" }) };
  return {
    id: c.id, name: c.name, slug: c.slug,
    secret: c.secret,
    description: c.description,
    forwardTelegram: !!c.forward_telegram,
    forwardEmail: !!c.forward_email,
    storageType: c.storage_type || "disabled",
    storageConfig: storageConfig,
    storageSummary: publicStorageConfig(merged),
    createdAt: c.created_at, lastSeenAt: c.last_seen_at,
  };
}

export async function handleChannels(env, request, user) {
  const url = new URL(request.url);
  const method = request.method;

  if (method === "GET") {
    const rows = await env.DB.prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.channel_id=c.id) AS message_count,
              (SELECT COUNT(*) FROM messages m WHERE m.channel_id=c.id AND m.is_read=0) AS unread
       FROM channels c ORDER BY c.created_at DESC`
    ).all();
    const channels = (rows.results || []).map((c) => {
      const pc = publicChannel(c, env);
      if (!hasPermission(user.permissions, "channels.manage")) delete pc.secret;
      pc.messageCount = c.message_count;
      pc.unread = c.unread;
      return pc;
    });
    return json({ ok: true, channels });
  }

  const denied = requirePermission(user, "channels.manage");
  if (denied) return denied;

  if (method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
    const name = String(body.name || "").trim();
    if (!name) return json({ ok: false, error: "通道名称必填" }, 400);
    let slug = slugify(body.slug || name);
    const exist = await env.DB.prepare("SELECT id FROM channels WHERE slug=?").bind(slug).first();
    if (exist) slug = slug + "-" + Math.random().toString(36).slice(2, 6);
    const id = randomId("ch_");
    const secret = randomSecret(24);
    const storageType = STORAGE_TYPES.includes(body.storageType) ? body.storageType : "disabled";
    const storageConfig = sanitizeStorageConfig(body.storageConfig);
    await env.DB.prepare(
      `INSERT INTO channels (id, name, slug, secret, description, forward_telegram, forward_email, storage_type, storage_config, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).bind(id, name, slug, secret, String(body.description || ""), body.forwardTelegram ? 1 : 0, body.forwardEmail ? 1 : 0, storageType, JSON.stringify(storageConfig), Date.now()).run();
    await audit(env, user.username, "channel.create", id, name);
    const row = await env.DB.prepare("SELECT * FROM channels WHERE id=?").bind(id).first();
    return json({ ok: true, channel: publicChannel(row, env) }, 201);
  }

  let cid = url.searchParams.get("id");
  if (!cid) {
    const body = await request.clone().json().catch(() => ({}));
    cid = body.id;
  }
  if (!cid) return json({ ok: false, error: "缺少 id" }, 400);
  const existing = await env.DB.prepare("SELECT * FROM channels WHERE id=?").bind(cid).first();
  if (!existing) return json({ ok: false, error: "通道不存在" }, 404);

  if (method === "PATCH" || method === "PUT") {
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
    const name = body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!name) return json({ ok: false, error: "通道名称不能为空" }, 400);
    const slug = body.slug !== undefined ? slugify(body.slug) : existing.slug;
    const description = body.description !== undefined ? String(body.description) : existing.description;
    const forwardTelegram = body.forwardTelegram !== undefined ? (body.forwardTelegram ? 1 : 0) : existing.forward_telegram;
    const forwardEmail = body.forwardEmail !== undefined ? (body.forwardEmail ? 1 : 0) : existing.forward_email;
    let storageType = existing.storage_type || "disabled";
    let storageConfig = existing.storage_config || "{}";
    if (body.storageType !== undefined) {
      storageType = STORAGE_TYPES.includes(body.storageType) ? body.storageType : "disabled";
    }
    if (body.storageConfig !== undefined) {
      storageConfig = JSON.stringify(sanitizeStorageConfig(body.storageConfig));
    }
    // 如果通道选择 disabled，清空通道级配置（避免残留）
    if (storageType === "disabled") storageConfig = "{}";
    if (slug !== existing.slug) {
      const clash = await env.DB.prepare("SELECT id FROM channels WHERE slug=? AND id<>?").bind(slug, cid).first();
      if (clash) return json({ ok: false, error: "slug 已被占用" }, 409);
    }
    await env.DB.prepare(
      "UPDATE channels SET name=?, slug=?, description=?, forward_telegram=?, forward_email=?, storage_type=?, storage_config=? WHERE id=?"
    ).bind(name, slug, description, forwardTelegram, forwardEmail, storageType, storageConfig, cid).run();
    await audit(env, user.username, "channel.update", cid, name);
    const row = await env.DB.prepare("SELECT * FROM channels WHERE id=?").bind(cid).first();
    return json({ ok: true, channel: publicChannel(row, env) });
  }

  if (method === "DELETE") {
    const atts = await env.DB.prepare("SELECT r2_key, provider FROM attachments WHERE channel_id=?").bind(cid).all();
    for (const a of atts.results || []) {
      if (a.provider === "r2" && a.r2_key && env.BUCKET) await env.BUCKET.delete(a.r2_key).catch(() => {});
    }
    await env.DB.prepare("DELETE FROM attachments WHERE channel_id=?").bind(cid).run();
    await env.DB.prepare("DELETE FROM messages WHERE channel_id=?").bind(cid).run();
    await env.DB.prepare("DELETE FROM channels WHERE id=?").bind(cid).run();
    await audit(env, user.username, "channel.delete", cid, existing.name);
    return json({ ok: true });
  }
  return json({ ok: false, error: "method not allowed" }, 405);
}

function sanitizeStorageConfig(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const allowed = [
    "telegramChatId", "huggingfaceRepo", "huggingfacePath", "huggingfacePublicBase",
    "customUrl", "customField", "customMethod", "customResultPath", "r2Prefix",
  ];
  const out = {};
  for (const k of allowed) {
    if (typeof input[k] === "string" && input[k].trim()) out[k] = input[k].trim().slice(0, 500);
  }
  return out;
}

export async function handleRotateSecret(env, user, cid) {
  const denied = requirePermission(user, "channels.manage");
  if (denied) return denied;
  const existing = await env.DB.prepare("SELECT * FROM channels WHERE id=?").bind(cid).first();
  if (!existing) return json({ ok: false, error: "通道不存在" }, 404);
  const secret = randomSecret(24);
  await env.DB.prepare("UPDATE channels SET secret=? WHERE id=?").bind(secret, cid).run();
  await audit(env, user.username, "channel.rotate_secret", cid, existing.name);
  return json({ ok: true, secret });
}

// ---------- 消息（两级分类） ----------
export async function handleMessages(env, request, user) {
  const denied = requirePermission(user, "messages.read");
  if (denied) return denied;
  const url = new URL(request.url);
  const channelId = url.searchParams.get("channel_id") || url.searchParams.get("channel");
  const userId = url.searchParams.get("user_id");
  const q = url.searchParams.get("q");
  const limit = Math.min(Number(url.searchParams.get("limit") || 50), 200);
  const offset = Number(url.searchParams.get("offset") || 0);

  const channels = (await env.DB.prepare("SELECT id, name, slug FROM channels ORDER BY created_at DESC").all()).results || [];
  const channelMap = Object.fromEntries(channels.map((c) => [c.id, c]));

  if (url.pathname.endsWith("/users")) {
    if (!channelId) return json({ ok: false, error: "缺少 channel_id" }, 400);
    const rows = await env.DB.prepare(
      `SELECT user_id, COUNT(*) AS total, SUM(CASE WHEN is_read=0 THEN 1 ELSE 0 END) AS unread,
              MAX(received_at) AS last_at
       FROM messages WHERE channel_id=? GROUP BY user_id ORDER BY last_at DESC LIMIT 500`
    ).bind(channelId).all();
    return json({ ok: true, users: (rows.results || []).map((r) => ({ userId: r.user_id, total: r.total, unread: r.unread, lastAt: r.last_at })) });
  }

  let sql = "SELECT * FROM messages WHERE 1=1";
  const args = [];
  if (channelId) { sql += " AND channel_id=?"; args.push(channelId); }
  if (userId) { sql += " AND user_id=?"; args.push(userId); }
  if (q) { sql += " AND content LIKE ?"; args.push("%" + q + "%"); }
  const totalRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM (" + sql + ")").bind(...args).first();
  sql += " ORDER BY received_at DESC LIMIT ? OFFSET ?";
  args.push(limit, offset);
  const rows = (await env.DB.prepare(sql).bind(...args).all()).results || [];
  const ids = rows.map((r) => r.id);
  let attMap = {};
  if (ids.length) {
    const atts = await env.DB.prepare(
      `SELECT id, message_id, filename, content_type, size, url, provider FROM attachments WHERE message_id IN (${ids.map(() => "?").join(",")})`
    ).bind(...ids).all();
    for (const a of atts.results || []) (attMap[a.message_id] ||= []).push({
      id: a.id, filename: a.filename, content_type: a.content_type, size: a.size,
      provider: a.provider, url: a.url || `/api/attachments/${encodeURIComponent(a.id)}`,
    });
  }
  return json({
    ok: true,
    total: totalRow?.n || 0,
    messages: rows.map((m) => ({
      id: m.id,
      channelId: m.channel_id,
      channelName: channelMap[m.channel_id]?.name || m.channel_id,
      userId: m.user_id,
      content: m.content,
      contentType: m.content_type,
      attachments: attMap[m.id] || [],
      receivedAt: m.received_at,
      isRead: !!m.is_read,
    })),
  });
}

export async function handleMessageAction(env, request, user, id, action) {
  const denied = requirePermission(user, "messages.write");
  if (denied) return denied;
  if (action !== "read" && action !== "unread" && action !== "delete") return json({ ok: false, error: "unknown action" }, 400);
  const msg = await env.DB.prepare("SELECT * FROM messages WHERE id=?").bind(id).first();
  if (!msg) return json({ ok: false, error: "消息不存在" }, 404);
  if (action === "delete") {
    const atts = await env.DB.prepare("SELECT r2_key, provider FROM attachments WHERE message_id=?").bind(id).all();
    for (const a of atts.results || []) {
      if (a.provider === "r2" && a.r2_key && env.BUCKET) await env.BUCKET.delete(a.r2_key).catch(() => {});
    }
    await env.DB.prepare("DELETE FROM attachments WHERE message_id=?").bind(id).run();
    await env.DB.prepare("DELETE FROM messages WHERE id=?").bind(id).run();
  } else {
    await env.DB.prepare("UPDATE messages SET is_read=? WHERE id=?").bind(action === "read" ? 1 : 0, id).run();
  }
  await audit(env, user.username, "message." + action, String(id));
  return json({ ok: true });
}

// 附件：R2 走 /api/attachments/:id；外链直接跳转或返回 JSON
export async function handleAttachment(env, request, user, attId) {
  const denied = requirePermission(user, "messages.read");
  if (denied) return denied;
  const row = await env.DB.prepare("SELECT * FROM attachments WHERE id=?").bind(attId).first();
  if (!row) return json({ ok: false, error: "附件不存在" }, 404);
  if (row.provider !== "r2" && row.url) {
    return Response.redirect(row.url, 302);
  }
  if (!row.r2_key || !env.BUCKET) return json({ ok: false, error: "文件已丢失" }, 404);
  const obj = await env.BUCKET.get(row.r2_key);
  if (!obj) return json({ ok: false, error: "文件已丢失" }, 404);
  const url = new URL(request.url);
  const download = url.searchParams.get("download") === "1";
  const headers = new Headers();
  headers.set("content-type", row.content_type || "application/octet-stream");
  headers.set("content-disposition", `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
  headers.set("x-content-type-options", "nosniff");
  headers.set("cache-control", "private, max-age=3600");
  return new Response(obj.body, { status: 200, headers });
}

// R2 直接 key 访问（storage.js 的 r2 策略给的是 /api/files/<key>）
export async function handleFile(env, request, user, key) {
  const denied = requirePermission(user, "messages.read");
  if (denied) return denied;
  if (!env.BUCKET) return json({ ok: false, error: "R2 未绑定" }, 404);
  const obj = await env.BUCKET.get(key);
  if (!obj) return json({ ok: false, error: "文件不存在" }, 404);
  const headers = new Headers();
  headers.set("content-type", obj.httpMetadata?.contentType || "application/octet-stream");
  headers.set("x-content-type-options", "nosniff");
  headers.set("cache-control", "private, max-age=3600");
  return new Response(obj.body, { status: 200, headers });
}

export async function handleAudit(env, user) {
  const denied = requirePermission(user, "audit.read");
  if (denied) return json({ ok: true, logs: [] });
  const rows = await env.DB.prepare("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100").all();
  return json({ ok: true, logs: rows.results || [] });
}

// ---------- 账号管理（admin 专属） ----------
export async function handleUsers(env, request, user) {
  const denied = requirePermission(user, "users.manage");
  if (denied) return denied;
  const url = new URL(request.url);
  const method = request.method;

  if (method === "GET") {
    const rows = (await env.DB.prepare("SELECT * FROM users ORDER BY id ASC").all()).results || [];
    const d1Users = rows.map((r) => ({
      username: r.username,
      displayName: r.display_name || "",
      role: r.role,
      permissions: permissionsForRole(r.role, safeParse(r.permissions)),
      disabled: !!r.disabled,
      fromEnv: false,
      createdAt: r.created_at,
      lastLoginAt: r.last_login_at,
    }));
    // 环境变量兜底账号也列出来（只读展示）
    const envUsers = [...envAccounts(env).values()].map((u) => ({
      username: u.username,
      displayName: u.displayName || "",
      role: u.role,
      permissions: u.permissions,
      disabled: false,
      fromEnv: true,
      createdAt: 0,
      lastLoginAt: 0,
    }));
    // 按用户名去重，D1 优先
    const seen = new Set(d1Users.map((u) => u.username));
    return json({ ok: true, users: [...d1Users, ...envUsers.filter((u) => !seen.has(u.username))], roles: Object.keys(ROLE_PERMISSIONS), allPermissions: ALL_PERMISSIONS });
  }

  if (method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    if (!username || username.length < 2 || username.length > 40) return json({ ok: false, error: "用户名 2~40 个字符" }, 400);
    if (!/^[a-zA-Z0-9_.-]+$/.test(username)) return json({ ok: false, error: "用户名只能包含字母、数字、下划线、点、短横线" }, 400);
    if (password.length < 8) return json({ ok: false, error: "密码至少 8 位" }, 400);
    const role = ["admin", "editor", "viewer", "custom"].includes(body.role) ? body.role : "viewer";
    const permissions = role === "custom" ? normalizePermissions(body.permissions) : permissionsForRole(role);
    const existing = await env.DB.prepare("SELECT id FROM users WHERE username=?").bind(username).first();
    if (existing) return json({ ok: false, error: "用户名已存在" }, 409);

    const hash = await hashPassword(password);
    const now = Date.now();
    const res = await env.DB.prepare(
      "INSERT INTO users (username, password_hash, display_name, role, permissions, disabled, created_at, updated_at) VALUES (?,?,?,?,?,0,?,?)"
    ).bind(username, hash, String(body.displayName || ""), role, JSON.stringify(permissions), now, now).run();
    await audit(env, user.username, "user.create", username, role);
    return json({ ok: true, user: { username, displayName: body.displayName || "", role, permissions, disabled: false, fromEnv: false } }, 201);
  }

  // 其余操作都要指定用户名
  const body = await request.clone().json().catch(() => ({}));
  const target = url.searchParams.get("username") || body.username;
  if (!target) return json({ ok: false, error: "缺少 username" }, 400);
  // 自己的账号始终不允许被禁用/删除/降级（包括环境变量管理员，避免把自己锁在外面）
  if (target === user.username) {
    if (method === "DELETE") return json({ ok: false, error: "不能删除自己" }, 400);
    if (method === "PATCH" || method === "PUT") {
      if (body.disabled === true) return json({ ok: false, error: "不能禁用自己" }, 400);
      if (body.role && body.role !== "admin" && user.role === "admin") return json({ ok: false, error: "不能把自己降级为普通用户" }, 400);
    }
  }
  const row = await env.DB.prepare("SELECT * FROM users WHERE username=?").bind(target).first();

  if (method === "PATCH" || method === "PUT") {
    if (!row) return json({ ok: false, error: "用户不存在（环境变量账号请在 Cloudflare 环境变量里修改）" }, 404);

    const role = body.role !== undefined ? (["admin", "editor", "viewer", "custom"].includes(body.role) ? body.role : row.role) : row.role;
    let permissions = body.permissions !== undefined ? normalizePermissions(body.permissions) : safeParse(row.permissions);
    if (role !== "custom") permissions = permissionsForRole(role);
    else permissions = normalizePermissions(permissions);
    const displayName = body.displayName !== undefined ? String(body.displayName) : (row.display_name || "");
    const disabled = body.disabled !== undefined ? (body.disabled ? 1 : 0) : row.disabled;
    let password_hash = row.password_hash;
    if (body.password !== undefined && body.password !== "") {
      if (String(body.password).length < 8) return json({ ok: false, error: "密码至少 8 位" }, 400);
      password_hash = await hashPassword(String(body.password));
    }
    await env.DB.prepare(
      "UPDATE users SET password_hash=?, display_name=?, role=?, permissions=?, disabled=?, updated_at=? WHERE username=?"
    ).bind(password_hash, displayName, role, JSON.stringify(permissions), disabled, Date.now(), target).run();
    // 改密码/禁用 → 清掉该用户的会话
    if (disabled || body.password) {
      await env.DB.prepare("DELETE FROM sessions WHERE username=?").bind(target).run();
    }
    await audit(env, user.username, "user.update", target, `role=${role} disabled=${disabled}`);
    return json({ ok: true });
  }

  if (method === "DELETE") {
    if (!row) return json({ ok: false, error: "用户不存在（环境变量账号不能删除）" }, 404);
    if (target === user.username) return json({ ok: false, error: "不能删除自己" }, 400);
    await env.DB.prepare("DELETE FROM sessions WHERE username=?").bind(target).run();
    await env.DB.prepare("DELETE FROM users WHERE username=?").bind(target).run();
    await audit(env, user.username, "user.delete", target);
    return json({ ok: true });
  }
  return json({ ok: false, error: "method not allowed" }, 405);
}

function safeParse(s) { try { return JSON.parse(s || "[]"); } catch { return []; } }
function normalizePermissions(input) {
  if (!Array.isArray(input)) return [];
  return ALL_PERMISSIONS.filter((p) => input.includes(p));
}
