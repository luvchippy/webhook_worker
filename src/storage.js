// 可插拔图片/附件存储策略
// 默认策略 disabled：不传输图片（附件被忽略，只保留消息正文）
// 预设：
//   r2          —— Cloudflare R2（需要绑定 env.BUCKET）
//   telegram    —— 用 Telegram Bot 把图片发到一个频道，返回可直接外链的 t.me 地址
//   huggingface —— HuggingFace 公开数据集仓库（HF_TOKEN + HF_DATASET_REPO）
//   custom      —— 自建图床：POST multipart 到自定义上传 URL（可配置返回 URL 的 JSON 路径）
//   disabled    —— 不存储任何附件
// 每个通道可以在存储策略里选预设，并在通道的高级配置里覆盖自己的参数（JSON）。

import { randomId } from "./util.js";

export const STORAGE_TYPES = ["disabled", "r2", "telegram", "huggingface", "custom"];

// 全局环境变量默认值（通道未覆盖时使用）
export function envDefaults(env) {
  return {
    type: (env.STORAGE_TYPE || "disabled").toLowerCase(),
    r2Bucket: env.STORAGE_R2_BUCKET || "",
    telegramToken: env.TELEGRAM_BOT_TOKEN || "",
    telegramChatId: env.TELEGRAM_STORAGE_CHAT_ID || env.TELEGRAM_CHAT_ID || "",
    hfToken: env.HF_TOKEN || "",
    hfRepo: env.HF_DATASET_REPO || "",
    hfRepoType: env.HF_REPO_TYPE || "datasets",
    hfPath: env.HF_PATH || "webhook-inbox",
    hfPublicBase: env.HF_PUBLIC_BASE || "",
    customUrl: env.CUSTOM_STORAGE_URL || "",
    customField: env.CUSTOM_STORAGE_FIELD || "file",
    customAuth: env.CUSTOM_STORAGE_AUTH || "",
    customResultPath: env.CUSTOM_STORAGE_RESULT_PATH || "url",
    customMethod: env.CUSTOM_STORAGE_METHOD || "POST",
  };
}

// 合并：环境变量默认值 ← 通道自己的策略配置
export function resolveStorageConfig(env, channelStorage) {
  const base = envDefaults(env);
  let override = {};
  if (channelStorage) {
    try {
      override = typeof channelStorage === "string" ? JSON.parse(channelStorage) : channelStorage;
    } catch { override = {}; }
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(override || {})) {
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  }
  return out;
}

// 给控制台展示的“脱敏”视图（不返回密钥原文）
export function publicStorageConfig(cfg) {
  return {
    type: cfg.type || "disabled",
    telegramChatId: cfg.telegramChatId || "",
    huggingfaceRepo: cfg.hfRepo || "",
    huggingfacePath: cfg.hfPath || "",
    huggingfacePublicBase: cfg.hfPublicBase || "",
    customUrl: cfg.customUrl || "",
    customField: cfg.customField || "",
    customMethod: cfg.customMethod || "",
    hasTelegramToken: !!cfg.telegramToken,
    hasHfToken: !!cfg.hfToken,
    hasCustomAuth: !!cfg.customAuth,
    r2Available: !!cfg.r2Bucket,
  };
}

async function uploadR2(env, cfg, file) {
  if (!env.BUCKET) throw new Error("未绑定 R2 存储桶（wrangler.toml 的 BUCKET）");
  const safe = file.filename.replace(/[\\/\r\n]/g, "_").slice(0, 120) || "file";
  const key = `${cfg.r2Prefix || "attachments"}/${Date.now()}-${randomId("")}-${safe}`;
  await env.BUCKET.put(key, file.bytes, { httpMetadata: { contentType: file.contentType } });
  return { provider: "r2", key, url: `/api/files/${encodeURIComponent(key)}`, size: file.bytes.byteLength };
}

async function uploadTelegram(cfg, file) {
  if (!cfg.telegramToken || !cfg.telegramChatId) throw new Error("Telegram 存储未配置：需要 TELEGRAM_BOT_TOKEN 与 TELEGRAM_STORAGE_CHAT_ID（或 TELEGRAM_CHAT_ID）");
  const isImage = /^image\/(png|jpe?g|webp|gif)$/i.test(file.contentType);
  const method = isImage ? "sendPhoto" : "sendDocument";
  const form = new FormData();
  form.append("chat_id", String(cfg.telegramChatId));
  form.append(isImage ? "photo" : "document", new File([file.bytes], file.filename, { type: file.contentType }));
  const r = await fetch(`https://api.telegram.org/bot${cfg.telegramToken}/${method}`, { method: "POST", body: form });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) throw new Error(`Telegram 上传失败：${r.status} ${JSON.stringify(data).slice(0, 200)}`);
  const result = data.result || {};
  const chat = result.chat || {};
  const link = chat.username && result.message_id ? `https://t.me/${chat.username}/${result.message_id}` : null;
  return { provider: "telegram", key: String(result.message_id || ""), url: link, fileId: result.photo?.[result.photo.length - 1]?.file_id || result.document?.file_id, size: file.bytes.byteLength };
}

async function uploadHuggingFace(cfg, file) {
  if (!cfg.hfToken || !cfg.hfRepo) throw new Error("HuggingFace 存储未配置：需要 HF_TOKEN 与 HF_DATASET_REPO");
  const repoType = cfg.hfRepoType || "datasets";
  const safe = file.filename.replace(/[\\/\r\n]/g, "_").slice(0, 120) || "file";
  const path = `${(cfg.hfPath || "webhook-inbox").replace(/^\/+|\/+$/g, "")}/${Date.now()}-${randomId("")}-${safe}`;
  const r = await fetch(`https://huggingface.co/api/${repoType}/${cfg.hfRepo}/commit/main`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.hfToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ operations: [{ op: "add", path, content: { type: "base64", value: bytesToBase64(file.bytes) } }] }),
  });
  if (!r.ok) throw new Error(`HuggingFace 上传失败：${r.status} ${(await r.text()).slice(0, 200)}`);
  const base = (cfg.hfPublicBase || `https://huggingface.co/${repoType}/${cfg.hfRepo}/resolve/main/`).replace(/\/?$/, "/");
  return { provider: "huggingface", key: path, url: base + path, size: file.bytes.byteLength };
}

async function uploadCustom(cfg, file) {
  if (!cfg.customUrl) throw new Error("自建图床未配置：需要 CUSTOM_STORAGE_URL");
  const form = new FormData();
  form.append(cfg.customField || "file", new File([file.bytes], file.filename, { type: file.contentType }));
  const headers = {};
  if (cfg.customAuth) headers["Authorization"] = cfg.customAuth;
  const r = await fetch(cfg.customUrl, { method: cfg.customMethod || "POST", headers, body: form });
  const text = await r.text();
  if (!r.ok) throw new Error(`自建图床上传失败：${r.status} ${text.slice(0, 200)}`);
  let url = null;
  try {
    const j = JSON.parse(text);
    url = (cfg.customResultPath || "url").split(".").reduce((o, k) => (o == null ? o : o[k]), j) || j.url || j.data?.url || j.location || null;
  } catch {
    url = /^https?:\/\//.test(text.trim()) ? text.trim() : null;
  }
  if (!url) throw new Error("自建图床返回里找不到图片 URL（可设置 CUSTOM_STORAGE_RESULT_PATH，如 data.url）");
  return { provider: "custom", key: url, url, size: file.bytes.byteLength };
}

export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// 主入口：返回 { ok, url, provider, key, size } 或 { ok:false, error } 或 { ok:true, skipped:true }
export async function uploadFile(env, cfg, file) {
  if (!cfg || !cfg.type || cfg.type === "disabled") return { ok: true, skipped: true, reason: "disabled" };
  try {
    switch (cfg.type) {
      case "r2": return { ok: true, ...(await uploadR2(env, cfg, file)) };
      case "telegram": return { ok: true, ...(await uploadTelegram(cfg, file)) };
      case "huggingface": return { ok: true, ...(await uploadHuggingFace(cfg, file)) };
      case "custom": return { ok: true, ...(await uploadCustom(cfg, file)) };
      default: return { ok: false, error: `未知存储策略：${cfg.type}` };
    }
  } catch (e) {
    console.error("uploadFile failed", cfg.type, e?.message);
    return { ok: false, error: e?.message || "upload failed" };
  }
}

export async function readR2File(env, key) {
  if (!env.BUCKET) return null;
  return env.BUCKET.get(key);
}
