// AI 相关的控制台 API：/api/ai/*
import { json, randomId } from "./util.js";
import { requirePermission, audit } from "./api.js";
import {
  PROVIDER_TYPES, publicProvider, normalizeBaseUrl, normalizeModels, normalizeSettings,
  DEFAULT_AI_SETTINGS, safeParseArray, previewWebhookContext, saveAiAttachment,
  getAiAttachmentBytes,
} from "./ai.js";

function safeParseObj(s) {
  try { const v = JSON.parse(s || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

// ---------- 提供商 ----------
function validateProvider(body) {
  const name = String(body.name || "").trim();
  if (!name || name.length > 60) return { error: "提供商名称需要 1~60 个字符" };
  const type = PROVIDER_TYPES.includes(body.type) ? body.type : "openai";
  const baseUrl = normalizeBaseUrl(type, body.baseUrl);
  if (!/^https?:\/\//i.test(baseUrl)) return { error: "接口地址必须是 http:// 或 https:// 开头" };
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (apiKey.length > 500) return { error: "API Key 过长" };
  const models = normalizeModels(body.models);
  return { name, type, baseUrl, apiKey, models };
}

async function testProvider(provider) {
  const base = normalizeBaseUrl(provider.type, provider.base_url);
  let url;
  const headers = {};
  if (provider.type === "anthropic") {
    url = (base.endsWith("/v1") ? base : base + "/v1") + "/models";
    headers["anthropic-version"] = "2023-06-01";
    if (provider.api_key) headers["x-api-key"] = provider.api_key;
  } else {
    url = base.replace(/\/+$/, "") + "/models";
    if (provider.api_key) headers["authorization"] = `Bearer ${provider.api_key}`;
  }
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    const text = await r.text();
    let models = [];
    try {
      const j = JSON.parse(text);
      const arr = Array.isArray(j) ? j : (j.data || j.models || []);
      models = arr.map((x) => (typeof x === "string" ? x : (x.id || x.name || ""))).filter(Boolean).slice(0, 60);
    } catch {}
    return json({ ok: r.ok, status: r.status, models, error: r.ok ? "" : text.slice(0, 500) });
  } catch (e) {
    return json({ ok: false, error: `连接失败：${e?.message || e}` });
  }
}

export async function handleAiProviders(env, request, user) {
  const url = new URL(request.url);
  const method = request.method;
  const m = url.pathname.match(/^\/api\/ai\/providers\/([^/]+)(?:\/(test))?$/);

  if (method === "GET" && !m) {
    if (!hasPerm(user, "ai.chat") && !hasPerm(user, "ai.manage")) return json({ ok: false, error: "forbidden: 需要权限 ai.chat" }, 403);
    const rows = (await env.DB.prepare("SELECT * FROM ai_providers ORDER BY created_at ASC").all()).results || [];
    return json({ ok: true, providers: rows.map(publicProvider), types: PROVIDER_TYPES, defaults: DEFAULT_AI_SETTINGS });
  }

  const denied = requirePermission(user, "ai.manage");
  if (denied) return denied;

  if (method === "POST" && !m) {
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
    const v = validateProvider(body);
    if (v.error) return json({ ok: false, error: v.error }, 400);
    const id = randomId("pv_");
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO ai_providers (id, name, type, base_url, api_key, models, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)"
    ).bind(id, v.name, v.type, v.baseUrl, v.apiKey, JSON.stringify(v.models), now, now).run();
    await audit(env, user.username, "ai_provider.create", id, v.name);
    const row = await env.DB.prepare("SELECT * FROM ai_providers WHERE id=?").bind(id).first();
    return json({ ok: true, provider: publicProvider(row) }, 201);
  }

  if (!m) return json({ ok: false, error: "not found" }, 404);
  const pid = decodeURIComponent(m[1]);
  const existing = await env.DB.prepare("SELECT * FROM ai_providers WHERE id=?").bind(pid).first();
  if (!existing) return json({ ok: false, error: "AI 提供商不存在" }, 404);

  if (m[2] === "test" && method === "POST") return await testProvider(existing);

  if (method === "PATCH" || method === "PUT") {
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
    const merged = {
      name: body.name !== undefined ? body.name : existing.name,
      type: body.type !== undefined ? body.type : existing.type,
      baseUrl: body.baseUrl !== undefined ? body.baseUrl : existing.base_url,
      apiKey: body.clearApiKey ? "" : (body.apiKey !== undefined && body.apiKey !== "" ? String(body.apiKey) : existing.api_key),
      models: body.models !== undefined ? body.models : safeParseArray(existing.models),
    };
    const v = validateProvider(merged);
    if (v.error) return json({ ok: false, error: v.error }, 400);
    const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;
    await env.DB.prepare(
      "UPDATE ai_providers SET name=?, type=?, base_url=?, api_key=?, models=?, enabled=?, updated_at=? WHERE id=?"
    ).bind(v.name, v.type, v.baseUrl, v.apiKey, JSON.stringify(v.models), enabled, Date.now(), pid).run();
    await audit(env, user.username, "ai_provider.update", pid, v.name);
    const row = await env.DB.prepare("SELECT * FROM ai_providers WHERE id=?").bind(pid).first();
    return json({ ok: true, provider: publicProvider(row) });
  }

  if (method === "DELETE") {
    await env.DB.prepare("DELETE FROM ai_providers WHERE id=?").bind(pid).run();
    await audit(env, user.username, "ai_provider.delete", pid, existing.name);
    return json({ ok: true });
  }
  return json({ ok: false, error: "method not allowed" }, 405);
}

function hasPerm(user, p) {
  return Array.isArray(user.permissions) && user.permissions.includes(p);
}

// ---------- 对话 ----------
function publicConversation(row, extra = {}) {
  return {
    id: row.id,
    title: row.title,
    providerId: row.provider_id,
    model: row.model,
    channelIds: safeParseArray(row.channel_ids),
    settings: normalizeSettings(safeParseObj(row.settings)),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...extra,
  };
}

async function mapMessages(env, rows) {
  const allIds = [];
  for (const r of rows) allIds.push(...safeParseArray(r.attachment_ids));
  const attMap = {};
  if (allIds.length) {
    const uniq = [...new Set(allIds)];
    const atts = await env.DB.prepare(
      `SELECT id, filename, content_type, size FROM ai_attachments WHERE id IN (${uniq.map(() => "?").join(",")})`
    ).bind(...uniq).all();
    for (const a of atts.results || []) attMap[a.id] = { id: a.id, filename: a.filename, contentType: a.content_type, size: a.size, url: `/api/ai/attachments/${a.id}` };
  }
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    content: r.content || "",
    reasoning: r.reasoning || "",
    attachmentIds: safeParseArray(r.attachment_ids),
    attachments: safeParseArray(r.attachment_ids).map((id) => attMap[id]).filter(Boolean),
    providerId: r.provider_id || "",
    model: r.model || "",
    usage: safeParseObj(r.usage),
    error: r.error || "",
    createdAt: r.created_at,
  }));
}

export async function handleAiConversations(env, request, user) {
  const denied = requirePermission(user, "ai.chat");
  if (denied) return denied;
  const url = new URL(request.url);
  const method = request.method;

  // /api/ai/conversations
  if (url.pathname === "/api/ai/conversations" || url.pathname === "/api/ai/conversations/") {
    if (method === "GET") {
      const rows = (await env.DB.prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id=c.id) AS message_count
         FROM ai_conversations c WHERE c.created_by=? ORDER BY c.updated_at DESC LIMIT 100`
      ).bind(user.username).all()).results || [];
      return json({ ok: true, conversations: rows.map((r) => publicConversation(r, { messageCount: r.message_count })) });
    }
    if (method === "POST") {
      let body;
      try { body = await request.json(); } catch { body = {}; }
      const providerId = String(body.providerId || "");
      const model = String(body.model || "");
      const channelIds = Array.isArray(body.channelIds) ? body.channelIds.map(String).slice(0, 100) : [];
      const settings = normalizeSettings(body.settings);
      const title = String(body.title || "新对话").slice(0, 80) || "新对话";
      const id = randomId("cv_");
      const now = Date.now();
      await env.DB.prepare(
        "INSERT INTO ai_conversations (id, title, provider_id, model, channel_ids, settings, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)"
      ).bind(id, title, providerId, model, JSON.stringify(channelIds), JSON.stringify(settings), user.username, now, now).run();
      const row = await env.DB.prepare("SELECT * FROM ai_conversations WHERE id=?").bind(id).first();
      return json({ ok: true, conversation: publicConversation(row, { messageCount: 0 }) }, 201);
    }
    return json({ ok: false, error: "method not allowed" }, 405);
  }

  const m = url.pathname.match(/^\/api\/ai\/conversations\/([^/]+)(?:\/(clear))?$/);
  if (!m) return json({ ok: false, error: "not found" }, 404);
  const cid = decodeURIComponent(m[1]);
  const conv = await env.DB.prepare("SELECT * FROM ai_conversations WHERE id=?").bind(cid).first();
  if (!conv) return json({ ok: false, error: "对话不存在" }, 404);
  if (conv.created_by !== user.username) return json({ ok: false, error: "无权访问该对话" }, 403);

  if (m[2] === "clear" && method === "POST") {
    await env.DB.prepare("DELETE FROM ai_messages WHERE conversation_id=?").bind(cid).run();
    const atts = (await env.DB.prepare("SELECT id FROM ai_attachments WHERE conversation_id=?").bind(cid).all()).results || [];
    if (atts.length) {
      const ids = atts.map((a) => a.id);
      await env.DB.prepare(`DELETE FROM ai_attachment_chunks WHERE attachment_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).run();
      await env.DB.prepare("DELETE FROM ai_attachments WHERE conversation_id=?").bind(cid).run();
    }
    await audit(env, user.username, "ai_conversation.clear", cid);
    return json({ ok: true });
  }

  if (method === "GET") {
    const rows = (await env.DB.prepare("SELECT * FROM ai_messages WHERE conversation_id=? ORDER BY id ASC LIMIT 1000").bind(cid).all()).results || [];
    const messages = await mapMessages(env, rows);
    return json({ ok: true, conversation: publicConversation(conv), messages });
  }

  if (method === "PATCH" || method === "PUT") {
    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
    const title = body.title !== undefined ? String(body.title).slice(0, 80) : conv.title;
    const providerId = body.providerId !== undefined ? String(body.providerId) : conv.provider_id;
    const model = body.model !== undefined ? String(body.model) : conv.model;
    const channelIds = body.channelIds !== undefined ? (Array.isArray(body.channelIds) ? body.channelIds.map(String).slice(0, 100) : []) : safeParseArray(conv.channel_ids);
    const settings = body.settings !== undefined ? normalizeSettings(body.settings, normalizeSettings(safeParseObj(conv.settings))) : normalizeSettings(safeParseObj(conv.settings));
    await env.DB.prepare(
      "UPDATE ai_conversations SET title=?, provider_id=?, model=?, channel_ids=?, settings=?, updated_at=? WHERE id=?"
    ).bind(title, providerId, model, JSON.stringify(channelIds), JSON.stringify(settings), Date.now(), cid).run();
    const row = await env.DB.prepare("SELECT * FROM ai_conversations WHERE id=?").bind(cid).first();
    return json({ ok: true, conversation: publicConversation(row) });
  }

  if (method === "DELETE") {
    const atts = (await env.DB.prepare("SELECT id FROM ai_attachments WHERE conversation_id=?").bind(cid).all()).results || [];
    if (atts.length) {
      const ids = atts.map((a) => a.id);
      await env.DB.prepare(`DELETE FROM ai_attachment_chunks WHERE attachment_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).run();
      await env.DB.prepare("DELETE FROM ai_attachments WHERE conversation_id=?").bind(cid).run();
    }
    await env.DB.prepare("DELETE FROM ai_messages WHERE conversation_id=?").bind(cid).run();
    await env.DB.prepare("DELETE FROM ai_conversations WHERE id=?").bind(cid).run();
    await audit(env, user.username, "ai_conversation.delete", cid);
    return json({ ok: true });
  }
  return json({ ok: false, error: "method not allowed" }, 405);
}

// ---------- 上下文预览 ----------
export async function handleAiContextPreview(env, request, user) {
  const denied = requirePermission(user, "ai.chat");
  if (denied) return denied;
  const url = new URL(request.url);
  const channelIds = (url.searchParams.get("channel_ids") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 50), 1), 500);
  const preview = await previewWebhookContext(env, channelIds, limit);
  return json({ ok: true, ...preview });
}

// ---------- 对话图片附件 ----------
export async function handleAiAttachments(env, request, user) {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/api\/ai\/attachments(?:\/([^/]+))?$/);
  if (!m) return json({ ok: false, error: "not found" }, 404);

  if (request.method === "GET") {
    if (!hasPerm(user, "ai.chat") && !hasPerm(user, "messages.read")) return json({ ok: false, error: "forbidden" }, 403);
    const id = decodeURIComponent(m[1] || "");
    const got = await getAiAttachmentBytes(env, id);
    if (!got) return json({ ok: false, error: "图片不存在" }, 404);
    const headers = new Headers();
    headers.set("content-type", got.meta.content_type || "application/octet-stream");
    headers.set("x-content-type-options", "nosniff");
    headers.set("cache-control", "private, max-age=3600");
    return new Response(got.bytes, { status: 200, headers });
  }

  if (request.method === "POST" && !m[1]) {
    const denied = requirePermission(user, "ai.chat");
    if (denied) return denied;
    const ct = request.headers.get("content-type") || "";
    let filename = "image.png";
    let contentType = "";
    let base64 = "";
    if (ct.includes("multipart/form-data")) {
      let form;
      try { form = await request.formData(); } catch { return json({ ok: false, error: "invalid form data" }, 400); }
      const file = form.get("file") || form.get("image");
      if (!file || typeof file === "string") return json({ ok: false, error: "缺少图片文件（字段名 file）" }, 400);
      filename = file.name || filename;
      contentType = file.type || "";
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      base64 = btoa(bin);
    } else {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
      filename = body.filename || filename;
      contentType = body.contentType || body.content_type || "";
      if (typeof body.dataUrl === "string") {
        const mm = /^data:([^;,]+)?(?:;base64)?,(.*)$/s.exec(body.dataUrl);
        if (!mm) return json({ ok: false, error: "dataUrl 格式无效" }, 400);
        contentType = contentType || mm[1] || "";
        base64 = mm[2];
      } else {
        base64 = body.base64 || "";
      }
    }
    const res = await saveAiAttachment(env, { filename, contentType, base64 });
    if (!res.ok) return json({ ok: false, error: res.error }, 400);
    return json({ ok: true, attachment: res.attachment }, 201);
  }
  return json({ ok: false, error: "method not allowed" }, 405);
}
