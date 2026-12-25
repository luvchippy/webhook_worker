// Webhook 接收端：POST /hooks/:slug
// 签名规则（与发送端 SDK 一致）：X-Webhook-Signature = "sha256=" + hex(HMAC_SHA256(secret, `${timestamp}.${rawBody}`))
// 时间戳：X-Webhook-Timestamp（Unix 秒），超过 TOLERANCE 秒拒绝
// 幂等：X-Delivery-Id 必填（或回退为 rawBody 的哈希）

import {
  json, randomId, timingSafeEqual, hmacSha256Hex, sha256Hex,
  extractUserId, extractContent,
} from "./util.js";
import { forwardMessage } from "./forward.js";
import { resolveStorageConfig, uploadFile } from "./storage.js";

const TIMESTAMP_TOLERANCE = 300;
const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10MB（含 base64 附件）

async function verify(secret, signature, timestamp, rawBody) {
  if (!signature || !signature.startsWith("sha256=")) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > TIMESTAMP_TOLERANCE) return false;
  const expected = "sha256=" + (await hmacSha256Hex(secret, `${timestamp}.${rawBody}`));
  return timingSafeEqual(expected, signature);
}

// 兼容 [Webhook] 自带签名：部分第三方用 X-Hub-Signature-256 / X-Signature
function pickSignature(request) {
  return (
    request.headers.get("x-webhook-signature") ||
    request.headers.get("x-signature-256") ||
    request.headers.get("x-hub-signature-256") ||
    request.headers.get("x-signature") ||
    ""
  );
}

// 从消息体中抓取附件：支持
//   1) { attachments: [{ filename, contentType, base64 | dataUrl | url }] }
//   2) { image: "data:image/png;base64,..." } 或 { imageUrl: "https://..." }
//   3) multipart/form-data：字段 file / files / image，其余字段为 JSON 或 user_id/content
function collectAttachmentSpecs(obj) {
  const specs = [];
  if (!obj || typeof obj !== "object") return specs;
  const list = [];
  if (Array.isArray(obj.attachments)) list.push(...obj.attachments);
  if (Array.isArray(obj.files)) list.push(...obj.files);
  if (obj.image) list.push({ filename: "image", dataUrl: obj.image });
  if (obj.imageUrl) list.push({ filename: "image", url: obj.imageUrl });
  for (const item of list) {
    if (!item) continue;
    if (typeof item === "string") {
      if (item.startsWith("data:")) specs.push({ filename: "attachment", dataUrl: item });
      else if (/^https?:\/\//i.test(item)) specs.push({ filename: "attachment", url: item });
      else if (item.length > 64) specs.push({ filename: "attachment", base64: item });
    } else if (typeof item === "object") {
      specs.push(item);
    }
  }
  return specs;
}

async function decodeDataUrl(dataUrl) {
  const m = /^data:([^;,]+)?(?:;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  const contentType = m[1] || "application/octet-stream";
  const isBase64 = dataUrl.slice(0, dataUrl.indexOf(",")).includes(";base64");
  if (isBase64) {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, contentType };
  }
  return { bytes: new TextEncoder().encode(decodeURIComponent(m[2])), contentType };
}

async function saveAttachment(env, channel, messageId, spec, storageCfg) {
  let bytes = null;
  let contentType = spec.contentType || spec.content_type || "application/octet-stream";
  let filename = (spec.filename || spec.name || "file").replace(/[\\/\r\n"]/g, "_").slice(0, 200) || "file";

  if (spec.bytes instanceof Uint8Array) {
    bytes = spec.bytes;
  } else if (typeof spec.base64 === "string") {
    const bin = atob(spec.base64.replace(/\s+/g, ""));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else if (typeof spec.dataUrl === "string") {
    const d = await decodeDataUrl(spec.dataUrl);
    if (d) { bytes = d.bytes; contentType = spec.contentType || d.contentType; }
  } else if (typeof spec.url === "string" && /^https?:\/\//i.test(spec.url)) {
    // 远程 URL：下载后转存（限制大小，避免 SSRF 大文件）
    try {
      const r = await fetch(spec.url, { redirect: "follow", signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`download ${r.status}`);
      const ab = await r.arrayBuffer();
      if (ab.byteLength > 10 * 1024 * 1024) throw new Error("attachment too large");
      bytes = new Uint8Array(ab);
      contentType = spec.contentType || r.headers.get("content-type") || contentType;
    } catch (e) {
      console.error("附件下载失败", spec.url, e?.message);
      return null;
    }
  }
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) return null;

  // 默认策略 disabled：不传输图片/附件，跳过
  if (!storageCfg || storageCfg.type === "disabled") return null;

  const uploaded = await uploadFile(env, storageCfg, { filename, contentType, bytes });
  if (!uploaded.ok) {
    console.error("附件上传失败（消息仍会保存，但附件丢失）", uploaded.error);
    return null;
  }

  const attId = randomId("att_");
  const r2Key = uploaded.provider === "r2" ? uploaded.key : "";
  const url = uploaded.provider === "r2" ? "" : (uploaded.url || "");
  await env.DB.prepare(
    "INSERT INTO attachments (id, message_id, channel_id, filename, content_type, size, r2_key, url, provider, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)"
  ).bind(attId, messageId, channel.id, filename, contentType, uploaded.size || bytes.byteLength, r2Key, url, uploaded.provider, Date.now()).run();
  return { id: attId, filename, contentType, size: uploaded.size || bytes.byteLength, provider: uploaded.provider, url };
}

export async function handleWebhook(request, env, slug) {
  const channel = await env.DB.prepare("SELECT * FROM channels WHERE slug = ?").bind(slug).first();
  if (!channel) return json({ ok: false, error: "channel not found" }, 404);

  const contentType = request.headers.get("content-type") || "";
  const isMultipart = contentType.includes("multipart/form-data");

  // 先看是不是第三方简化 token（此时无需签名/时间戳）
  const tokenHeader = request.headers.get("x-webhook-token") || "";
  if (tokenHeader && !timingSafeEqual(tokenHeader, channel.secret)) {
    return json({ ok: false, error: "invalid token" }, 401);
  }
  const tokenMode = !!tokenHeader;

  let rawBody = "";
  let payload = {};
  const multipartFiles = [];
  let userIdHeader = request.headers.get("x-user-id") || "";

  if (isMultipart) {
    let form;
    try { form = await request.formData(); } catch { return json({ ok: false, error: "invalid form data" }, 400); }
    const fields = {};
    for (const [k, v] of form.entries()) {
      if (typeof v === "object" && v && typeof v.arrayBuffer === "function") {
        multipartFiles.push(v);
      } else {
        fields[k] = v;
      }
    }
    // 若带 payload 字段则解析
    if (fields.payload) {
      try { payload = JSON.parse(fields.payload); } catch { payload = {}; }
      rawBody = fields.payload;
    } else {
      payload = { ...fields };
      rawBody = JSON.stringify(fields);
    }
    userIdHeader = userIdHeader || fields.userId || fields.user_id || fields.user || "";
  } else {
    rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return json({ ok: false, error: "body too large" }, 413);
    }
    try {
      payload = JSON.parse(rawBody);
    } catch {
      // 纯文本也接受（content-type: text/plain），作为 { content: ... } 处理
      if (contentType.includes("text/plain") || contentType.includes("markdown")) {
        payload = { content: rawBody, content_type: contentType.includes("markdown") ? "text/markdown" : "text/plain" };
      } else {
        return json({ ok: false, error: "invalid json" }, 400);
      }
    }
  }

  // 签名模式校验（token 模式已通过）
  if (!tokenMode) {
    const signHeader = pickSignature(request);
    const timestamp = request.headers.get("x-webhook-timestamp") || "";
    if (!(await verify(channel.secret, signHeader, timestamp, rawBody))) {
      return json({ ok: false, error: "invalid signature" }, 401);
    }
  }

  const userId = extractUserId(payload, { get: (k) => userIdHeader || request.headers.get(k) });
  const { content, contentType: msgContentType } = extractContent(payload, contentType);
  const deliveryId = request.headers.get("x-delivery-id") || request.headers.get("x-webhook-id") || (await sha256Hex(rawBody)).slice(0, 40);

  // 幂等：先尝试插入；冲突即视为重复投递，返回 200（不重复存）
  let messageId;
  try {
    const res = await env.DB.prepare(
      `INSERT INTO messages (channel_id, user_id, content, content_type, payload, delivery_id, received_at)
       VALUES (?,?,?,?,?,?,?)`
    ).bind(channel.id, userId, content, msgContentType, JSON.stringify(payload).slice(0, 200000), deliveryId, Date.now()).run();
    messageId = res.meta.last_row_id;
  } catch (e) {
    if (String(e.message || e).includes("UNIQUE")) {
      const existing = await env.DB.prepare("SELECT id FROM messages WHERE channel_id=? AND delivery_id=?").bind(channel.id, deliveryId).first();
      return json({ ok: true, duplicate: true, messageId: existing?.id }, 200);
    }
    throw e;
  }

  // 附件：按通道的存储策略处理（默认 disabled，不上传）
  const storageCfg = resolveStorageConfig(env, channel.storage_type && channel.storage_type !== "disabled"
    ? { type: channel.storage_type, ...(safeJson(channel.storage_config)) }
    : { type: "disabled" });
  const specs = collectAttachmentSpecs(payload);
  for (const f of multipartFiles) {
    const ab = await f.arrayBuffer();
    specs.push({ filename: f.name, contentType: f.type || "application/octet-stream", bytes: new Uint8Array(ab) });
  }
  let saved = 0;
  let storageError = null;
  if (storageCfg.type !== "disabled") {
    for (const spec of specs) {
      const ok = await saveAttachment(env, channel, messageId, spec, storageCfg);
      if (ok) saved++;
    }
    if (saved) {
      await env.DB.prepare("UPDATE messages SET attachments=? WHERE id=?").bind(saved, messageId).run();
    }
  } else if (specs.length) {
    storageError = "storage disabled";
  }

  await env.DB.prepare("UPDATE channels SET last_seen_at=? WHERE id=?").bind(Date.now(), channel.id).run();

  // 可选转发（不阻塞响应：失败只记日志）
  if (channel.forward_telegram || channel.forward_email) {
    const task = forwardMessage(env, channel, { messageId, userId, content, contentType: msgContentType }, saved).catch((e) => console.error("forward failed", e));
    try { env.ctx?.waitUntil?.(task); } catch {}
  }

  return json({ ok: true, messageId, attachments: saved, ...(storageError ? { storage: storageError } : {}) }, 200);
}

function safeJson(s) {
  try { return typeof s === "string" ? JSON.parse(s) : (s || {}); } catch { return {}; }
}
