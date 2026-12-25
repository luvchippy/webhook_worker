// 公共工具：HMAC 签名、编码、随机 ID、JSON 响应
const enc = new TextEncoder();

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function text(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });
}

export function randomId(prefix = "") {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return prefix + hex;
}

export function randomSecret(bytes = 32) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function toHex(buf) {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return toHex(sig);
}

export async function sha256Hex(textValue) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(textValue));
  return toHex(digest);
}

// 发送端 SDK 用的规范签名：HMAC-SHA256(secret, `${timestamp}.${rawBody}`) → "sha256=<hex>"
export async function signPayload(secret, timestamp, rawBody) {
  return "sha256=" + (await hmacSha256Hex(secret, `${timestamp}.${rawBody}`));
}

export function parseCookies(header) {
  const out = {};
  for (const part of (header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 从任意 payload 中提取“用户 ID”，供第二层分类使用
export function extractUserId(obj, headers) {
  const candidates = [
    typeof obj === "object" && obj ? obj.userId : null,
    typeof obj === "object" && obj ? obj.user_id : null,
    typeof obj === "object" && obj ? obj.user : null,
    typeof obj === "object" && obj ? obj.uid : null,
    typeof obj === "object" && obj ? obj.from : null,
    headers?.get?.("X-User-Id") || null,
    headers?.get?.("X-User") || null,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim().slice(0, 200);
    if (typeof c === "number") return String(c);
    if (c && typeof c === "object" && typeof c.id === "string") return c.id.slice(0, 200);
  }
  return "anonymous";
}

// 提取消息正文：约定字段 content/text/message；没有则把整个 payload 存为 JSON 文本
export function extractContent(obj, contentTypeHeader) {
  if (typeof obj === "string") return { content: obj, contentType: contentTypeHeader || "text/plain" };
  if (obj && typeof obj === "object") {
    for (const key of ["content", "text", "message", "body"]) {
      const v = obj[key];
      if (typeof v === "string") {
        const ct = obj.contentType || obj.content_type || obj.format;
        const ct2 = typeof ct === "string" && ct.includes("/") ? ct : (ct === "markdown" || ct === "md" ? "text/markdown" : contentTypeHeader || "text/markdown");
        return { content: v, contentType: ct2 };
      }
    }
  }
  return { content: JSON.stringify(obj ?? "", null, 2), contentType: "application/json" };
}
