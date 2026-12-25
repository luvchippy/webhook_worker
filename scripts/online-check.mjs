// 线上冒烟测试：针对已部署的 Worker 做一遍端到端检查，并清理自己创建的数据。
// 用法（需要能访问目标地址；本机可用代理）：
//   NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:2080 \
//     BASE_URL=https://webhook-inbox.zht93060-7b7.workers.dev \
//     ADMIN_USERNAME=admin ADMIN_PASSWORD='...' VIEWER_USERNAME=viewer VIEWER_PASSWORD='...' \
//     node scripts/online-check.mjs
import crypto from "node:crypto";

const BASE = (process.env.BASE_URL || "").replace(/\/+$/, "");
const ADMIN_U = process.env.ADMIN_USERNAME || "admin";
const ADMIN_P = process.env.ADMIN_PASSWORD || "";
const VIEWER_U = process.env.VIEWER_USERNAME || "viewer";
const VIEWER_P = process.env.VIEWER_PASSWORD || "";
if (!BASE || !ADMIN_P) { console.error("请设置 BASE_URL 与 ADMIN_PASSWORD"); process.exit(1); }

let failures = 0;
const check = (name, cond, extra = "") => {
  console.log((cond ? "PASS" : "FAIL") + " " + name + (cond ? "" : " " + extra));
  if (!cond) failures++;
};

const cookieStore = new Map();
async function call(path, { method = "GET", body, cookie = "", headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body && typeof body !== "object" ? {} : body ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : (typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body)),
    redirect: "manual",
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookieStore.set(path, setCookie.split(";")[0]);
  return res;
}
async function login(u, p) {
  const r = await call("/api/login", { method: "POST", body: { username: u, password: p } });
  return { status: r.status, cookie: (r.headers.get("set-cookie") || "").split(";")[0], json: await r.json().catch(() => ({})) };
}
function sign(secret, ts, body) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(ts + "." + body).digest("hex");
}

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1z8AAAAASUVORK5CYII=";
const created = { providerId: "", channelId: "", conversationId: "", attachmentId: "" };

const admin = await login(ADMIN_U, ADMIN_P);
check("管理员登录", admin.status === 200 && admin.json.role === "admin");
const adminCookie = admin.cookie;
let viewerCookie = "";
if (VIEWER_P) {
  const v = await login(VIEWER_U, VIEWER_P);
  viewerCookie = v.cookie;
  check("只读账号登录", v.status === 200);
}

try {
  // 1. 设置里的外观/侧边栏资源
  const page = await call("/");
  const html = await page.text();
  check("首页包含主题切换/侧边栏/设置/对话元素", page.status === 200 && ["themeBtn", "sidebarToggle", "settingsBtn", "plusBtn", "providerBtn", "modelBtn", "sendBtn", "tab-chat"].every((id) => html.includes(id)));

  // 2. AI 提供商
  const pv = await call("/api/ai/providers", { method: "POST", cookie: adminCookie, body: {
    name: "在线冒烟提供商", type: "openai", baseUrl: "https://mock-ai.invalid/v1", apiKey: "sk-online-smoke-1234", models: ["mock-model-a", "mock-model-b"],
  } });
  const pvj = await pv.json();
  check("创建 AI 提供商", pv.status === 201 && pvj.provider?.id?.startsWith("pv_"));
  check("API Key 不回显", pvj.provider && pvj.provider.hasKey === true && pvj.provider.keyHint === "…1234" && !JSON.stringify(pvj).includes("sk-online-smoke-1234"));
  created.providerId = pvj.provider?.id || "";
  if (viewerCookie) {
    const vdeny = await call("/api/ai/providers", { method: "POST", cookie: viewerCookie, body: { name: "x", models: ["m"] } });
    check("只读账号不能创建提供商 (403)", vdeny.status === 403);
  }
  const testProvider = await call(`/api/ai/providers/${created.providerId}/test`, { method: "POST", cookie: adminCookie });
  const testJ = await testProvider.json();
  check("测试连接返回失败信息但不崩溃", testProvider.status === 200 && testJ.ok === false);

  // 3. 通道 + webhook 消息
  const ch = await call("/api/channels", { method: "POST", cookie: adminCookie, body: { name: "在线冒烟通道", slug: "online-smoke" } });
  const chj = await ch.json();
  check("创建通道（默认 storageType=disabled）", ch.status === 201 && chj.channel.storageType === "disabled");
  created.channelId = chj.channel.id;
  const secret = chj.channel.secret;

  const ts = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ userId: "u_online", content: "**线上冒烟**：测试 Markdown", contentType: "text/markdown" });
  const hook = await call("/hooks/online-smoke", { method: "POST", body, headers: { "content-type": "application/json", "x-webhook-timestamp": String(ts), "x-webhook-signature": sign(secret, ts, body), "x-delivery-id": "smoke-" + ts } });
  check("签名 Webhook 投递成功", hook.status === 200 && (await hook.json()).ok === true);

  const preview = await (await call(`/api/ai/context-preview?channel_ids=${created.channelId}&limit=50`, { cookie: adminCookie })).json();
  check("上下文预览能看到该通道 1 条消息", preview.count === 1 && preview.channels[0]?.name === "在线冒烟通道");

  // 4. 截图上传（分块存储）
  const att = await call("/api/ai/attachments", { method: "POST", cookie: adminCookie, body: { filename: "smoke.png", contentType: "image/png", dataUrl: "data:image/png;base64," + PNG_B64 } });
  const attj = await att.json();
  check("上传截图成功", att.status === 201 && attj.attachment?.id?.startsWith("aiatt_"));
  created.attachmentId = attj.attachment?.id || "";
  const attGet = await call(`/api/ai/attachments/${created.attachmentId}`, { cookie: adminCookie });
  const attBytes = Buffer.from(await attGet.arrayBuffer());
  check("取回截图字节一致", attGet.status === 200 && attGet.headers.get("content-type") === "image/png" && attBytes.equals(Buffer.from(PNG_B64, "base64")));

  // 5. 对话（提供商不可达 → 502，但对话/消息落库）
  const chat = await call("/api/ai/chat", { method: "POST", cookie: adminCookie, body: {
    providerId: created.providerId, model: "mock-model-a", message: "请分析线上冒烟通道",
    channelIds: [created.channelId], attachmentIds: [created.attachmentId],
    settings: { contextMessages: 10, historyMessages: 5, maxTokens: 256 },
  } });
  const chatBody = await chat.json().catch(() => ({}));
  check("不可达提供商返回 502 并带错误信息", chat.status === 502 && chatBody.ok === false && (String(chatBody.error).includes("无法连接") || String(chatBody.error).includes("AI 提供商返回")), JSON.stringify(chatBody).slice(0, 200));
  created.conversationId = chatBody.conversationId || "";
  const conv = await call(`/api/ai/conversations/${created.conversationId}`, { cookie: adminCookie });
  const convj = await conv.json();
  check("对话与两条消息已落库（user + 带 error 的 assistant）", conv.status === 200 && convj.messages?.length === 2 && convj.messages[0].role === "user" && convj.messages[0].attachments?.length === 1 && convj.messages[1].error?.length > 0, JSON.stringify(convj).slice(0, 300));
  check("对话保存了通道与设置", convj.conversation?.channelIds?.[0] === created.channelId && convj.conversation?.settings?.maxTokens === 256);

  const convList = await (await call("/api/ai/conversations", { cookie: adminCookie })).json();
  check("对话列表含该对话", (convList.conversations || []).some((c) => c.id === created.conversationId));

  // 6. 清空对话
  const clear = await call(`/api/ai/conversations/${created.conversationId}/clear`, { method: "POST", cookie: adminCookie });
  check("清空对话成功", clear.status === 200);
  const conv2 = await (await call(`/api/ai/conversations/${created.conversationId}`, { cookie: adminCookie })).json();
  check("清空后消息为 0", conv2.messages?.length === 0);

  // 7. 权限：只读账号可对话列表但看不到 admin 的对话
  if (viewerCookie) {
    const vList = await (await call("/api/ai/conversations", { cookie: viewerCookie })).json();
    check("只读账号看不到管理员的对话", (vList.conversations || []).length === 0);
    const vConv = await call(`/api/ai/conversations/${created.conversationId}`, { cookie: viewerCookie });
    check("只读账号访问别人对话 403", vConv.status === 403);
  }
} finally {
  // 清理
  const cleanups = [];
  if (created.conversationId) cleanups.push(call(`/api/ai/conversations/${created.conversationId}`, { method: "DELETE", cookie: adminCookie }));
  if (created.providerId) cleanups.push(call(`/api/ai/providers/${created.providerId}`, { method: "DELETE", cookie: adminCookie }));
  if (created.channelId) cleanups.push(call(`/api/channels?id=${created.channelId}`, { method: "DELETE", cookie: adminCookie }));
  await Promise.allSettled(cleanups);
  const chAfter = await (await call("/api/channels", { cookie: adminCookie })).json();
  const pvAfter = await (await call("/api/ai/providers", { cookie: adminCookie })).json();
  check("清理完成（无残留通道/提供商）", !(chAfter.channels || []).some((c) => c.id === created.channelId) && !(pvAfter.providers || []).some((p) => p.id === created.providerId));
}

// 清理可能残留的 ai 附件：通过清空对话已删除
console.log(failures ? `\n${failures} 项失败` : "\n全部通过 ✅");
process.exit(failures ? 1 : 0);
