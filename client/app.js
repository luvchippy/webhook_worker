// Webhook Inbox 控制台前端（无依赖）
const $ = (sel) => document.querySelector(sel);

const state = {
  me: null,
  channels: [],
  channelId: null,
  userId: null,
  messages: [],
  users: [],
  q: "",
  tab: "inbox",
  theme: localStorage.getItem("wi_theme") || "system",
  sidebarCollapsed: localStorage.getItem("wi_sidebar_collapsed") === "1",
  ai: {
    providers: [],
    providersLoaded: false,
    conversations: [],
    conversationId: null,
    messages: [],
    channelIds: null,
    selectedProviderId: localStorage.getItem("wi_ai_provider") || "",
    selectedModel: localStorage.getItem("wi_ai_model") || "",
    settings: loadJson("wi_ai_settings") || { contextMessages: 50, historyMessages: 20, maxTokens: 1024, thinking: false },
    attachments: [],
    sending: false,
    contextPreview: null,
    editingProviderId: null,
  },
};

function loadJson(key) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch { return null; }
}
function saveJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

const api = async (path, opts = {}) => {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (res.status === 401 && path !== "/api/login") {
    showLogin();
    throw new Error("unauthorized");
  }
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
};

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmtTime = (ms) => { if (!ms) return "-"; const d = new Date(Number(ms)); return d.toLocaleString("zh-CN", { hour12: false }); };
const can = (perm) => Array.isArray(state.me?.permissions) && state.me.permissions.includes(perm);
const isAdmin = () => state.me?.role === "admin";
const ROLE_LABELS = { admin: "管理员", editor: "编辑", viewer: "只读", custom: "自定义" };
const PERM_LABELS = {
  "messages.read": "查看消息/附件",
  "messages.write": "标记已读/删除消息",
  "channels.manage": "管理通道/密钥/存储",
  "users.manage": "管理账号与权限",
  "audit.read": "查看审计日志",
  "ai.chat": "使用 AI 对话",
  "ai.manage": "配置 AI 提供商",
};

// ---------- 外观：日间 / 深夜 / 跟随系统 ----------
const THEME_LABELS = { light: "日间模式", dark: "深夜模式", system: "跟随系统" };

function applyTheme() {
  const mode = ["light", "dark", "system"].includes(state.theme) ? state.theme : "system";
  const sysDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const dark = mode === "dark" || (mode === "system" && sysDark);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.themeMode = mode;
  try { localStorage.setItem("wi_theme", mode); } catch {}
  const btn = $("#themeBtn");
  if (btn) btn.textContent = THEME_LABELS[mode];
  const seg = $("#themeSeg");
  if (seg) seg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.themeMode === mode));
}
function setTheme(mode) {
  state.theme = mode;
  applyTheme();
}
function cycleTheme() {
  state.theme = state.theme === "light" ? "dark" : state.theme === "dark" ? "system" : "light";
  applyTheme();
}
if (window.matchMedia) {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (state.theme === "system") applyTheme(); });
}

// ---------- 侧边栏收起 ----------
function applySidebar() {
  const app = $("#appView");
  if (app) app.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
  try { localStorage.setItem("wi_sidebar_collapsed", state.sidebarCollapsed ? "1" : "0"); } catch {}
}

// ---------- 登录 ----------
function showLogin() {
  $("#appView").classList.remove("show");
  $("#loginView").style.display = "flex";
}
function showApp() {
  $("#loginView").style.display = "none";
  $("#appView").classList.add("show");
}

async function doLogin() {
  $("#loginError").textContent = "";
  const username = $("#loginUser").value.trim();
  const password = $("#loginPass").value;
  if (!username || !password) { $("#loginError").textContent = "请输入用户名和密码"; return; }
  try {
    const data = await api("/api/login", { method: "POST", body: JSON.stringify({ username, password }) });
    state.me = data;
    await boot();
  } catch (e) {
    $("#loginError").textContent = e.message || "登录失败";
  }
}

async function doLogout() {
  try { await api("/api/logout", { method: "POST" }); } catch {}
  state.me = null;
  showLogin();
}

// ---------- 启动 ----------
async function boot() {
  if (!state.me) state.me = await api("/api/me");
  showApp();
  applyTheme();
  applySidebar();
  $("#whoName").textContent = state.me.username + (state.me.displayName ? `（${state.me.displayName}）` : "");
  $("#whoRole").textContent = ROLE_LABELS[state.me.role] || state.me.role;
  $("#whoRole").className = "role " + state.me.role;
  document.querySelectorAll("[data-admin-only]").forEach((el) => el.classList.toggle("hidden", !can("channels.manage")));
  // 所有带 data-perm 的元素按权限显示/隐藏（侧边栏 AI 对话、标签页等）
  document.querySelectorAll("[data-perm]").forEach((el) => el.classList.toggle("hidden", !can(el.dataset.perm)));
  // 如果当前视图没权限或已不存在，回到消息页
  if (state.tab === "chat" && !can("ai.chat")) state.tab = "inbox";
  if (state.tab === "users") state.tab = "inbox";
  if (state.tab === "audit" && !can("audit.read")) state.tab = "inbox";
  const activeTab = document.querySelector(`.tabs .tab[data-tab="${state.tab}"]`);
  if (state.tab !== "chat" && activeTab && activeTab.classList.contains("hidden")) state.tab = "inbox";
  state.channels = (await api("/api/channels")).channels;
  renderChannels();
  if (!state.channelId && state.channels.length) state.channelId = state.channels[0].id;
  if (state.channels.length && !state.channels.find((c) => c.id === state.channelId)) state.channelId = state.channels[0].id;
  if (can("ai.chat")) {
    try { await loadAiProviders(); } catch {}
  }
  await refreshAll();
}

// ---------- 通道列表 ----------
function renderChannels() {
  const el = $("#channelList");
  if (!state.channels.length) {
    el.innerHTML = `<div class="muted" style="padding:8px 4px">还没有通道。${can("channels.manage") ? "点击“+ 新建”创建一个。" : "等待管理员创建。"}</div>`;
    return;
  }
  el.innerHTML = state.channels.map((c) => `
    <div class="channel-item ${c.id === state.channelId ? "active" : ""}" data-cid="${esc(c.id)}">
      <span class="name" title="${esc(c.name)}">${esc(c.name)}</span>
      ${c.unread ? `<span class="badge">${c.unread}</span>` : `<span class="badge muted">${c.messageCount || 0}</span>`}
    </div>`).join("");
  el.querySelectorAll(".channel-item").forEach((n) => n.addEventListener("click", async () => {
    state.channelId = n.dataset.cid;
    state.userId = null;
    state.q = "";
    renderChannels();
    // 从 AI 对话点通道 → 回到该通道的消息页（接入页保持不变，方便切换通道配置）
    if (state.tab === "chat") { switchTab("inbox"); return; }
    await refreshAll();
  }));
}

function currentChannel() {
  return state.channels.find((c) => c.id === state.channelId);
}

// ---------- 刷新当前 tab ----------
async function refreshAll() {
  const ch = currentChannel();
  if (state.tab === "chat") { $("#pageTitle").textContent = "AI 对话"; await renderChatTab(); return; }
  if (state.tab === "audit") { $("#pageTitle").textContent = "审计日志"; renderAuditTab(); return; }
  if (!ch) {
    $("#inboxEmpty").classList.remove("hidden");
    $("#inboxWrap").classList.add("hidden");
    $("#setupEmpty").classList.remove("hidden");
    $("#setupWrap").classList.add("hidden");
    $("#pageTitle").textContent = state.tab === "setup" ? "接入 / 代码" : "收件箱";
    return;
  }
  $("#inboxEmpty").classList.add("hidden");
  $("#inboxWrap").classList.remove("hidden");
  $("#setupEmpty").classList.add("hidden");
  $("#setupWrap").classList.remove("hidden");
  $("#pageTitle").textContent = ch.name;
  $("#viewerHint").textContent = can("messages.write") ? "" : "只读账号：可查看，不可操作";

  if (state.tab === "inbox") {
    await refreshUsers();
    await refreshMessages();
  } else {
    renderSetup();
  }
}

async function refreshUsers() {
  const ch = currentChannel();
  if (!ch) return;
  const data = await api(`/api/messages/users?channel_id=${encodeURIComponent(ch.id)}`);
  state.users = data.users;
  renderUsers();
}

function renderUsers() {
  const el = $("#userList");
  const total = state.users.reduce((a, u) => a + u.total, 0);
  const unread = state.users.reduce((a, u) => a + u.unread, 0);
  $("#kpiTotal").textContent = total;
  $("#kpiUnread").textContent = unread;
  $("#kpiUsers").textContent = state.users.length;
  const ch = currentChannel();
  $("#kpiLast").textContent = ch?.lastSeenAt ? fmtTime(ch.lastSeenAt) : "-";

  if (!state.users.length) {
    el.innerHTML = `<div class="muted">还没有消息。用“接入 / 代码”页的发送端代码测试一下。</div>`;
    return;
  }
  el.innerHTML = `
    <div class="userrow ${state.userId === null ? "active" : ""}" data-uid="">
      <span>全部用户</span><span class="muted">${total} 条${unread ? ` · ${unread} 未读` : ""}</span>
    </div>` + state.users.map((u) => `
    <div class="userrow ${state.userId === u.userId ? "active" : ""}" data-uid="${esc(u.userId)}">
      <span><code>${esc(u.userId)}</code></span>
      <span class="muted">${u.total} 条${u.unread ? ` · ${u.unread} 未读` : ""} · ${fmtTime(u.lastAt)}</span>
    </div>`).join("");
  el.querySelectorAll(".userrow").forEach((n) => n.addEventListener("click", async () => {
    state.userId = n.dataset.uid || null;
    renderUsers();
    await refreshMessages();
  }));
}

async function refreshMessages() {
  const ch = currentChannel();
  if (!ch) return;
  const params = new URLSearchParams({ channel_id: ch.id, limit: "100" });
  if (state.userId) params.set("user_id", state.userId);
  if (state.q) params.set("q", state.q);
  const data = await api("/api/messages?" + params.toString());
  state.messages = data.messages;
  renderMessages();
}

function renderMessages() {
  const el = $("#msgList");
  if (!state.messages.length) {
    el.innerHTML = `<div class="empty">没有匹配的消息。</div>`;
    return;
  }
  el.innerHTML = state.messages.map((m) => {
    const isMd = (m.contentType || "").includes("markdown");
    const body = isMd ? `<div class="md">${md(m.content)}</div>` : `<pre>${esc(m.content)}</pre>`;
    const atts = (m.attachments || []).map((a) => {
      const isImg = (a.content_type || "").startsWith("image/");
      const href = a.url && /^https?:\/\//.test(a.url) ? a.url : `/api/attachments/${encodeURIComponent(a.id)}`;
      const badge = a.provider ? `<span class="muted">${esc(a.provider)}</span>` : "";
      return `<div class="att">${isImg && !/^https?:/.test(href) ? `<img src="${href}" alt="" style="max-width:120px;max-height:80px;border-radius:4px;cursor:pointer" onclick="window.open('${href}','_blank')">` : ""}
        <a href="${href}" target="_blank" rel="noopener">${esc(a.filename)}</a><span class="muted">${Math.round((a.size || 0) / 1024)} KB</span>${badge}</div>`;
    }).join("");
    const actions = can("messages.write") ? `
      <div class="actions">
        ${m.isRead ? `<button class="btn small" data-act="unread" data-id="${m.id}">标为未读</button>` : `<button class="btn small" data-act="read" data-id="${m.id}">标为已读</button>`}
        <button class="btn small danger" data-act="delete" data-id="${m.id}">删除</button>
      </div>` : "";
    return `<div class="msg ${m.isRead ? "" : "unread"}">
      <div class="meta">
        <span class="user" data-uid="${esc(m.userId)}" title="只看该用户的消息">${esc(m.userId)}</span>
        <span>${m.id ? "#" + m.id : ""}</span>
        <span>${fmtTime(m.receivedAt)}</span>
        ${m.isRead ? "" : `<span class="pill blue">未读</span>`}
        <span class="pill">${esc((m.contentType || "text/plain").split(";")[0])}</span>
        ${m.attachments?.length ? `<span class="pill">附件 ${m.attachments.length}</span>` : ""}
      </div>
      <div class="body">${body}</div>
      ${atts ? `<div class="atts">${atts}</div>` : ""}
      ${actions}
    </div>`;
  }).join("");

  el.querySelectorAll(".msg .user").forEach((n) => n.addEventListener("click", async () => {
    state.userId = n.dataset.uid;
    renderUsers();
    await refreshMessages();
  }));
  el.querySelectorAll("[data-act]").forEach((n) => n.addEventListener("click", async () => {
    const id = n.dataset.id;
    if (n.dataset.act === "delete" && !confirm("确定删除这条消息？附件也会一并删除。")) return;
    await api(`/api/messages/${id}/${n.dataset.act}`, { method: "POST" });
    state.channels = (await api("/api/channels")).channels;
    renderChannels();
    await refreshAll();
  }));
}

// ---------- 接入 / 生成发送端代码 ----------
function baseUrl() { return location.origin; }

function codeFor(ch, lang) {
  const hook = `${baseUrl()}/hooks/${ch.slug}`;
  const secret = ch.secret;
  if (lang === "curl") {
    return `#!/usr/bin/env bash
# 通道：${ch.name}（${ch.slug}）
URL="${hook}"
SECRET="${secret}"
BODY='{"userId":"demo-user","content":"**你好**，这是一条 Markdown 测试消息 😀"}'
TS=$(date +%s)
SIG="sha256=$(printf '%s' "$TS.$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $NF}')"
curl -sS -X POST "$URL" \\
  -H "Content-Type: application/json" \\
  -H "X-Webhook-Timestamp: $TS" \\
  -H "X-Webhook-Signature: $SIG" \\
  -H "X-Delivery-Id: $(uuidgen 2>/dev/null || date +%s%N)" \\
  -d "$BODY"`;
  }
  if (lang === "browser") {
    return `// 浏览器/前端直接调用（签名会暴露在页面里，仅适合内部可信页面或公开提交场景）
// 更推荐：由你的站点后端转发，避免密钥暴露。
async function sendFeedback(userId, content) {
  const res = await fetch("${hook}", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Webhook-Token": "${secret}",   // 简化方式：直接带通道密钥
    },
    body: JSON.stringify({ userId, content }),
  });
  return res.json();
}`;
  }
  if (lang === "js") {
    return `// Node.js 18+ / 后端（推荐，密钥不出服务端）
import crypto from "node:crypto";

const URL = "${hook}";
const SECRET = "${secret}";   // 建议放环境变量

export async function sendFeedback(userId, content, attachments = []) {
  const body = JSON.stringify({ userId, content, attachments });
  const ts = Math.floor(Date.now() / 1000);
  const sig = "sha256=" + crypto.createHmac("sha256", SECRET).update(\`\${ts}.\${body}\`).digest("hex");
  const res = await fetch(URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Webhook-Timestamp": String(ts),
      "X-Webhook-Signature": sig,
      "X-Delivery-Id": crypto.randomUUID(),
    },
    body,
  });
  return res.json();
}`;
  }
  if (lang === "python") {
    return `# Python 3
import hashlib, hmac, json, time, uuid, requests

URL = "${hook}"
SECRET = "${secret}"

def send_feedback(user_id, content, attachments=None):
    body = json.dumps({"userId": user_id, "content": content, "attachments": attachments or []}, ensure_ascii=False)
    ts = str(int(time.time()))
    sig = "sha256=" + hmac.new(SECRET.encode(), (ts + "." + body).encode(), hashlib.sha256).hexdigest()
    return requests.post(URL, data=body.encode(), headers={
        "Content-Type": "application/json",
        "X-Webhook-Timestamp": ts,
        "X-Webhook-Signature": sig,
        "X-Delivery-Id": str(uuid.uuid4()),
    }, timeout=10)`;
  }
  if (lang === "php") {
    return `<?php
// PHP 7.4+
$url = "${hook}";
$secret = "${secret}";

function send_feedback($userId, $content) {
  global $url, $secret;
  $body = json_encode(["userId" => $userId, "content" => $content], JSON_UNESCAPED_UNICODE);
  $ts = (string) time();
  $sig = "sha256=" . hash_hmac("sha256", $ts . "." . $body, $secret);
  $ch = curl_init($url);
  curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
      "Content-Type: application/json",
      "X-Webhook-Timestamp: " . $ts,
      "X-Webhook-Signature: " . $sig,
      "X-Delivery-Id: " . bin2hex(random_bytes(16)),
    ],
    CURLOPT_POSTFIELDS => $body,
  ]);
  $res = curl_exec($ch);
  curl_close($ch);
  return $res;
}`;
  }
  return "";
}

function storageOptions() {
  return [
    { value: "disabled", label: "不启用（默认）：不接收图片/附件，只存文字" },
    { value: "r2", label: "Cloudflare R2（占用 R2 容量）" },
    { value: "telegram", label: "Telegram Bot 频道（发到频道里换外链）" },
    { value: "huggingface", label: "HuggingFace 公开数据集仓库" },
    { value: "custom", label: "自建图床（POST 到你的上传接口）" },
  ];
}

function renderStorageSection(ch) {
  const admin = can("channels.manage");
  const types = storageOptions();
  const cur = ch.storageType || "disabled";
  const sc = ch.storageConfig || {};
  return `
    <div class="card">
      <h3>图片 / 附件存储策略</h3>
      <p class="muted">默认是“不启用”：发送端带图片也会被忽略，只保存文字。需要图片时选择下面任一预设（通道级设置会覆盖环境变量默认值）。</p>
      <label>存储方式
        <select class="field" id="chStorageType" ${admin ? "" : "disabled"}>
          ${types.map((t) => `<option value="${t.value}" ${t.value === cur ? "selected" : ""}>${esc(t.label)}</option>`).join("")}
        </select>
      </label>
      <div id="storageDetail" style="margin-top:12px"></div>
      <p class="muted" style="margin:10px 0 0">
        当前生效：<span class="pill">${esc(sc.type || cur)}</span>
        ${ch.storageSummary?.hasTelegramToken ? `<span class="pill ok">已配置 Telegram Token</span>` : ""}
        ${ch.storageSummary?.hasHfToken ? `<span class="pill ok">已配置 HF Token</span>` : ""}
        ${ch.storageSummary?.hasCustomAuth ? `<span class="pill ok">已配置自定义鉴权</span>` : ""}
        ${state.me.storage?.r2Available ? `<span class="pill ok">R2 可用</span>` : `<span class="pill warn">R2 未绑定</span>`}
      </p>
    </div>`;
}

function renderStorageDetail(ch) {
  const el = $("#storageDetail");
  if (!el) return;
  const type = $("#chStorageType").value;
  const sc = ch.storageConfig || {};
  const envD = state.me.storage?.envDefaults || {};
  const admin = can("channels.manage");
  const dis = admin ? "" : "disabled";
  const envNote = (t) => `<span class="muted">（环境变量默认：${esc(t || "未设置")}）</span>`;
  let html = "";
  if (type === "disabled") {
    html = `<div class="notice" style="margin:0">不启用图片传输。发送端的 attachments 会被忽略，消息仍正常保存。</div>`;
  } else if (type === "r2") {
    html = `<div class="notice" style="margin:0">图片存到 Cloudflare R2 存储桶（需要在 wrangler.toml 绑定 BUCKET；免费账号 R2 容量有限，请留意）。</div>`;
  } else if (type === "telegram") {
    html = `
      <div class="notice" style="margin:0 0 10px">把图片发到你指定的 Telegram 频道/群，返回 <code>t.me/频道/消息</code> 外链。需要在 Worker 环境变量里设置 <code>TELEGRAM_BOT_TOKEN</code> 和 <code>TELEGRAM_STORAGE_CHAT_ID</code>（或 <code>TELEGRAM_CHAT_ID</code>）。</div>
      <label>Telegram 频道/群 chat_id（可选覆盖）<input class="field" id="scTelegramChatId" value="${esc(sc.telegramChatId || "")}" placeholder="${esc(envD.telegramChatId || "-100...")}" ${dis}>${envNote(envD.telegramChatId)}</label>`;
  } else if (type === "huggingface") {
    html = `
      <div class="notice" style="margin:0 0 10px">把图片提交到 HuggingFace 公开数据集仓库。需要环境变量 <code>HF_TOKEN</code> 与 <code>HF_DATASET_REPO</code>（如 <code>你的用户名/webhook-images</code>）。</div>
      <label>仓库（可选覆盖）<input class="field" id="scHfRepo" value="${esc(sc.huggingfaceRepo || "")}" placeholder="${esc(envD.hfRepo || "user/repo")}" ${dis}>${envNote(envD.hfRepo)}</label>
      <div class="row"><label>子目录<input class="field" id="scHfPath" value="${esc(sc.huggingfacePath || "")}" placeholder="${esc(envD.hfPath || "webhook-inbox")}" ${dis}></label>
      <label>公开访问前缀（可选）<input class="field" id="scHfPublicBase" value="${esc(sc.huggingfacePublicBase || "")}" placeholder="${esc(envD.hfPublicBase || "https://huggingface.co/datasets/.../resolve/main/")}" ${dis}></label></div>`;
  } else if (type === "custom") {
    html = `
      <div class="notice" style="margin:0 0 10px">把图片 POST 到你的图床接口。环境变量 <code>CUSTOM_STORAGE_URL</code>（或这里覆盖），返回 JSON 里找 URL（可用 <code>CUSTOM_STORAGE_RESULT_PATH</code>，如 <code>data.url</code>）。</div>
      <label>上传地址<input class="field" id="scCustomUrl" value="${esc(sc.customUrl || "")}" placeholder="${esc(envD.customUrl || "https://img.example.com/upload")}" ${dis}>${envNote(envD.customUrl)}</label>
      <div class="row"><label>文件字段名<input class="field" id="scCustomField" value="${esc(sc.customField || "")}" placeholder="${esc(envD.customField || "file")}" ${dis}></label>
      <label>请求方法<input class="field" id="scCustomMethod" value="${esc(sc.customMethod || "")}" placeholder="POST" ${dis}></label>
      <label>返回 URL 路径<input class="field" id="scCustomResultPath" value="${esc(sc.customResultPath || "")}" placeholder="url 或 data.url" ${dis}></label></div>`;
  }
  el.innerHTML = html;
}

function collectStorageConfig() {
  const type = $("#chStorageType").value;
  const sc = {};
  const val = (id) => { const e = $(id); return e && e.value ? e.value.trim() : undefined; };
  if (type === "telegram") { if (val("#scTelegramChatId")) sc.telegramChatId = val("#scTelegramChatId"); }
  if (type === "huggingface") {
    if (val("#scHfRepo")) sc.huggingfaceRepo = val("#scHfRepo");
    if (val("#scHfPath")) sc.huggingfacePath = val("#scHfPath");
    if (val("#scHfPublicBase")) sc.huggingfacePublicBase = val("#scHfPublicBase");
  }
  if (type === "custom") {
    if (val("#scCustomUrl")) sc.customUrl = val("#scCustomUrl");
    if (val("#scCustomField")) sc.customField = val("#scCustomField");
    if (val("#scCustomMethod")) sc.customMethod = val("#scCustomMethod");
    if (val("#scCustomResultPath")) sc.customResultPath = val("#scCustomResultPath");
  }
  if (type === "r2") sc.r2Prefix = "webhook-inbox";
  return { type, config: sc };
}

function renderSetup() {
  const ch = currentChannel();
  if (!ch) return;
  const el = $("#setupWrap");
  const admin = can("channels.manage");
  el.innerHTML = `
    <div class="card">
      <h3>通道信息</h3>
      <div class="row">
        <label>名称<input class="field" id="chName" value="${esc(ch.name)}" ${admin ? "" : "disabled"}></label>
        <label>路径 slug<input class="field" id="chSlug" value="${esc(ch.slug)}" ${admin ? "" : "disabled"}></label>
      </div>
      <div class="row" style="margin-top:10px">
        <label>备注<input class="field" id="chDesc" value="${esc(ch.description || "")}" placeholder="例如：官网用户反馈" ${admin ? "" : "disabled"}></label>
      </div>
      <div class="row" style="margin-top:10px">
        <label class="shrink"><input type="checkbox" id="chTg" ${ch.forwardTelegram ? "checked" : ""} ${admin ? "" : "disabled"}> 转发到 Telegram${state.me.telegramConfigured ? "" : "（未配置）"}</label>
        <label class="shrink"><input type="checkbox" id="chMail" ${ch.forwardEmail ? "checked" : ""} ${admin ? "" : "disabled"}> 转发到邮箱${state.me.mailConfigured ? "" : "（未配置）"}</label>
      </div>
      <div class="row" style="margin-top:12px">
        ${admin ? `<button class="btn primary shrink" id="saveChannel">保存通道</button>
        <button class="btn shrink" id="rotateSecret">重新生成密钥</button>
        <button class="btn danger shrink" id="deleteChannel">删除通道</button>` : `<span class="muted">当前账号没有 channels.manage 权限，不能修改通道设置。</span>`}
      </div>
      <p class="muted" style="margin:10px 0 0">接收地址：<code>${esc(baseUrl())}/hooks/${esc(ch.slug)}</code></p>
    </div>

    ${renderStorageSection(ch)}

    ${admin && ch.secret ? `
    <div class="card">
      <h3>发送端代码</h3>
      <p class="muted">选择你站点使用的语言，复制到你的后端即可。每个通道有自己的独立密钥；把密钥改成环境变量更安全。</p>
      <div class="tabs" id="langTabs">
        ${["js", "python", "php", "curl", "browser"].map((l, i) => `<button class="tab ${i === 0 ? "active" : ""}" data-lang="${l}">${ { js: "Node.js", python: "Python", php: "PHP", curl: "cURL", browser: "浏览器/前端" }[l] }</button>`).join("")}
      </div>
      <div class="codebox" style="position:relative"><button class="btn small copy" id="copyCode">复制</button><pre id="codeBox"></pre></div>
    </div>

    <div class="card">
      <h3>消息体格式</h3>
      <p class="muted">发送端 POST JSON，字段约定如下（多出的字段会原样存入 payload 留档）：</p>
      <div class="codebox"><pre>{
  "userId": "用户唯一标识（第二层分类用；缺省为 anonymous）",
  "content": "消息正文，支持 Markdown",
  "contentType": "text/markdown 或 text/plain（可选）",
  "attachments": [
    { "filename": "a.png", "contentType": "image/png", "base64": "..." },
    { "filename": "b.jpg", "dataUrl": "data:image/jpeg;base64,..." },
    { "filename": "c.png", "url": "https://example.com/c.png" }
  ]
}</pre></div>
      <p class="muted" style="margin:10px 0 0">也支持 <code>multipart/form-data</code>：文件放在 <code>file</code>/<code>files</code>/<code>image</code> 字段，其余字段（userId/content）作为消息字段。</p>
    </div>` : admin ? "" : `<div class="notice">发送端代码与通道密钥需要 channels.manage 权限（管理员/编辑账号）。</div>`}
  `;

  if (admin) {
    const storageTypeEl = $("#chStorageType");
    if (storageTypeEl) {
      renderStorageDetail(ch);
      storageTypeEl.addEventListener("change", () => renderStorageDetail(ch));
    }
    $("#saveChannel").onclick = async () => {
      try {
        const store = collectStorageConfig();
        const body = {
          name: $("#chName").value.trim(),
          slug: $("#chSlug").value.trim(),
          description: $("#chDesc").value,
          forwardTelegram: $("#chTg").checked,
          forwardEmail: $("#chMail").checked,
          storageType: store.type,
          storageConfig: store.config,
        };
        await api("/api/channels?id=" + encodeURIComponent(ch.id), { method: "PATCH", body: JSON.stringify(body) });
        await reloadChannels();
      } catch (e) { alert(e.message); }
    };
    $("#rotateSecret").onclick = async () => {
      if (!confirm("重新生成密钥后，旧发送端代码会立即失效，确定吗？")) return;
      try {
        await api(`/api/channels/${encodeURIComponent(ch.id)}/rotate-secret`, { method: "POST" });
        await reloadChannels();
      } catch (e) { alert(e.message); }
    };
    $("#deleteChannel").onclick = async () => {
      if (!confirm(`确定删除通道「${ch.name}」？该通道下的所有消息和附件都会被删除。`)) return;
      try {
        await api("/api/channels?id=" + encodeURIComponent(ch.id), { method: "DELETE" });
        state.channelId = null;
        await reloadChannels();
      } catch (e) { alert(e.message); }
    };
    if (ch.secret) {
      const codeBox = $("#codeBox");
      const setLang = (lang) => {
        codeBox.textContent = codeFor(ch, lang);
        document.querySelectorAll("#langTabs .tab").forEach((t) => t.classList.toggle("active", t.dataset.lang === lang));
      };
      document.querySelectorAll("#langTabs .tab").forEach((t) => t.addEventListener("click", () => setLang(t.dataset.lang)));
      setLang("js");
      $("#copyCode").onclick = async () => {
        try { await navigator.clipboard.writeText(codeBox.textContent); $("#copyCode").textContent = "已复制"; setTimeout(() => ($("#copyCode").textContent = "复制"), 1200); } catch { alert("复制失败，请手动选择复制"); }
      };
    }
  }
}

async function reloadChannels() {
  state.channels = (await api("/api/channels")).channels;
  if (state.channelId && !state.channels.find((c) => c.id === state.channelId)) state.channelId = null;
  if (!state.channelId && state.channels.length) state.channelId = state.channels[0].id;
  renderChannels();
  await refreshAll();
}

// ---------- 新建通道弹窗 ----------
function openNewChannel() {
  const backdrop = $("#modalBackdrop");
  backdrop.style.display = "flex";
  $("#modalBody").innerHTML = `
    <h3 style="margin-top:0">新建通道</h3>
    <p class="muted">通道 = 一个网站/一个接收端。名字由你起，方便认出消息来自哪里。</p>
    <label>通道名称<input class="field" id="mName" placeholder="例如：官网反馈 / 博客留言 / 商城工单"></label>
    <label>路径 slug（可选，留空自动生成）<input class="field" id="mSlug" placeholder="例如：shop"></label>
    <label>备注（可选）<input class="field" id="mDesc" placeholder="例如：官网用户反馈"></label>
    <div class="row">
      <label class="shrink"><input type="checkbox" id="mTg"> 转发 Telegram</label>
      <label class="shrink"><input type="checkbox" id="mMail"> 转发邮箱</label>
    </div>
    <label style="display:block;margin-top:10px">图片/附件存储
      <select class="field" id="mStorageType">
        ${storageOptions().map((t) => `<option value="${t.value}">${esc(t.label)}</option>`).join("")}
      </select>
    </label>
    <div class="row" style="margin-top:14px">
      <button class="btn" id="mCancel">取消</button>
      <button class="btn primary" id="mCreate">创建</button>
    </div>`;
  $("#mCancel").onclick = () => { backdrop.style.display = "none"; };
  $("#mCreate").onclick = async () => {
    const name = $("#mName").value.trim();
    if (!name) { alert("请填写通道名称"); return; }
    try {
      const data = await api("/api/channels", {
        method: "POST",
        body: JSON.stringify({
          name,
          slug: $("#mSlug").value.trim() || undefined,
          description: $("#mDesc").value,
          forwardTelegram: $("#mTg").checked,
          forwardEmail: $("#mMail").checked,
          storageType: $("#mStorageType").value,
        }),
      });
      backdrop.style.display = "none";
      state.channelId = data.channel.id;
      await reloadChannels();
      switchTab("setup");
    } catch (e) { alert(e.message); }
  };
}

// ---------- 账号与权限（放在设置弹窗里，仅管理员可见） ----------
async function renderUsersInto(el) {
  if (!el) return;
  if (!can("users.manage")) { el.innerHTML = `<div class="notice">需要 users.manage 权限。</div>`; return; }
  try {
    const data = await api("/api/users");
    state.allPermissions = data.allPermissions;
    state.roles = data.roles;
    state.users = data.users;
    el.innerHTML = `
      <p class="muted" style="margin:0 0 8px">账号保存在 D1（可在控制台直接改密码、改角色、禁用、删除）。环境变量里的账号（标记“环境变量”）始终可用，作为兜底，只能去 Cloudflare 环境变量里改。</p>
      <div class="row" style="margin:8px 0 0">
        <input class="field" id="uNewName" placeholder="新用户名" style="margin:0">
        <input class="field" id="uNewPass" type="password" placeholder="密码（至少 8 位）" style="margin:0">
        <input class="field" id="uNewDisplay" placeholder="显示名（可选）" style="margin:0">
        <select class="field" id="uNewRole" style="margin:0">
          ${data.roles.map((r) => `<option value="${r}">${ROLE_LABELS[r] || r}</option>`).join("")}
        </select>
        <button class="btn primary shrink" id="uCreate" style="flex:0 0 auto">创建账号</button>
      </div>
      <div id="uCreatePerms" class="perm-grid"></div>
      <div style="margin-top:10px;overflow:auto">
        <table class="user-table">
          <thead><tr><th>用户名</th><th>显示名</th><th>角色</th><th>权限</th><th>状态</th><th>最后登录</th><th>操作</th></tr></thead>
          <tbody>
            ${data.users.map((u) => `<tr>
              <td><code>${esc(u.username)}</code> ${u.fromEnv ? `<span class="tag env">环境变量</span>` : ""}</td>
              <td>${esc(u.displayName || "")}</td>
              <td><span class="tag role-${esc(u.role)}">${esc(ROLE_LABELS[u.role] || u.role)}</span></td>
              <td>${(u.permissions || []).map((p) => `<span class="tag">${esc(PERM_LABELS[p] || p)}</span>`).join("")}</td>
              <td>${u.disabled ? `<span class="tag off">已禁用</span>` : `<span class="tag">正常</span>`}</td>
              <td>${fmtTime(u.lastLoginAt)}</td>
              <td>
                <button class="btn small" data-edit-user="${esc(u.username)}" ${u.fromEnv ? "disabled title='环境变量账号请在 Cloudflare 改'" : ""}>编辑</button>
                ${u.fromEnv ? "" : `<button class="btn small danger" data-del-user="${esc(u.username)}">删除</button>`}
              </td>
            </tr>`).join("")}
          </tbody>
        </table>
      </div>`;

    const rerender = () => renderUsersInto(el);
    const refreshPermsBox = () => {
      const role = $("#uNewRole").value;
      const box = $("#uCreatePerms");
      if (role !== "custom") { box.innerHTML = ""; return; }
      box.innerHTML = data.allPermissions.map((p) => `<label><input type="checkbox" value="${p}"> ${esc(PERM_LABELS[p] || p)} <code>${esc(p)}</code></label>`).join("");
    };
    $("#uNewRole").addEventListener("change", refreshPermsBox);
    refreshPermsBox();

    $("#uCreate").onclick = async () => {
      try {
        const role = $("#uNewRole").value;
        const permissions = [...document.querySelectorAll("#uCreatePerms input:checked")].map((i) => i.value);
        await api("/api/users", { method: "POST", body: JSON.stringify({
          username: $("#uNewName").value.trim(),
          password: $("#uNewPass").value,
          displayName: $("#uNewDisplay").value.trim(),
          role, permissions,
        }) });
        await rerender();
      } catch (e) { alert(e.message); }
    };
    el.querySelectorAll("[data-edit-user]").forEach((b) => b.addEventListener("click", () => openEditUser(b.dataset.editUser)));
    el.querySelectorAll("[data-del-user]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`确定删除账号 ${b.dataset.delUser}？`)) return;
      try { await api("/api/users?username=" + encodeURIComponent(b.dataset.delUser), { method: "DELETE" }); await rerender(); }
      catch (e) { alert(e.message); }
    }));
  } catch (e) {
    el.innerHTML = `<div class="notice">加载失败：${esc(e.message)}</div>`;
  }
}

function openEditUser(username) {
  const u = (state.users || []).find((x) => x.username === username);
  if (!u) return;
  const backdrop = $("#modalBackdrop");
  backdrop.style.display = "flex";
  $("#modalBody").innerHTML = `
    <h3 style="margin-top:0">编辑账号：${esc(u.username)}</h3>
    <label>显示名<input class="field" id="eDisplay" value="${esc(u.displayName || "")}"></label>
    <label>新密码（留空表示不改）<input class="field" id="ePass" type="password" placeholder="至少 8 位"></label>
    <label>角色
      <select class="field" id="eRole">
        ${(state.roles || ["admin", "editor", "viewer", "custom"]).map((r) => `<option value="${r}" ${u.role === r ? "selected" : ""}>${ROLE_LABELS[r] || r}</option>`).join("")}
      </select>
    </label>
    <div id="ePerms" class="perm-grid"></div>
    <div class="row"><label class="shrink"><input type="checkbox" id="eDisabled" ${u.disabled ? "checked" : ""}> 禁用此账号</label></div>
    <div class="row" style="margin-top:14px">
      <button class="btn" id="eCancel">取消</button>
      <button class="btn primary" id="eSave">保存</button>
    </div>`;
  const refreshPerms = () => {
    const role = $("#eRole").value;
    const box = $("#ePerms");
    if (role !== "custom") { box.innerHTML = ""; return; }
    box.innerHTML = (state.allPermissions || []).map((p) => `<label><input type="checkbox" value="${p}" ${(u.permissions || []).includes(p) ? "checked" : ""}> ${esc(PERM_LABELS[p] || p)} <code>${esc(p)}</code></label>`).join("");
  };
  $("#eRole").addEventListener("change", refreshPerms);
  refreshPerms();
  $("#eCancel").onclick = () => { backdrop.style.display = "none"; };
  $("#eSave").onclick = async () => {
    try {
      const role = $("#eRole").value;
      const permissions = [...document.querySelectorAll("#ePerms input:checked")].map((i) => i.value);
      const body = {
        displayName: $("#eDisplay").value.trim(),
        role,
        permissions,
        disabled: $("#eDisabled").checked,
      };
      if ($("#ePass").value) body.password = $("#ePass").value;
      await api("/api/users?username=" + encodeURIComponent(username), { method: "PATCH", body: JSON.stringify(body) });
      backdrop.style.display = "none";
      await renderSettings();
    } catch (e) { alert(e.message); }
  };
}

// ---------- 审计日志 ----------
async function renderAuditTab() {
  const el = $("#tab-audit");
  if (!can("audit.read")) { el.innerHTML = `<div class="notice">需要 audit.read 权限。</div>`; return; }
  try {
    const data = await api("/api/audit");
    el.innerHTML = `
      <div class="card">
        <h3>审计日志（最近 100 条）</h3>
        <div style="overflow:auto"><table class="user-table">
          <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>详情</th></tr></thead>
          <tbody>${(data.logs || []).map((l) => `<tr><td>${fmtTime(l.created_at)}</td><td><code>${esc(l.actor)}</code></td><td>${esc(l.action)}</td><td>${esc(l.target || "")}</td><td>${esc(l.detail || "")}</td></tr>`).join("")}</tbody>
        </table></div>
      </div>`;
  } catch (e) {
    el.innerHTML = `<div class="notice">加载失败：${esc(e.message)}</div>`;
  }
}

// =====================================================================
// 设置弹窗：外观 / AI 提供商 / 当前账号 / 账号与权限（仅管理员）
// =====================================================================
async function openSettings() {
  const modal = $("#settingsModal");
  modal.style.display = "flex";
  if (can("ai.chat") && !state.ai.providersLoaded) {
    try { await loadAiProviders(); } catch {}
  }
  await renderSettings();
}
function closeSettings() {
  $("#settingsModal").style.display = "none";
  state.ai.editingProviderId = null;
}

function formatProviderTestError(r) {
  let raw = String(r.error || "");
  let msg = raw;
  try {
    const j = JSON.parse(raw);
    msg = j.error || j.detail || j.message || (j.errors && (j.errors[0]?.message || JSON.stringify(j.errors[0]))) || raw;
    if (typeof msg === "object") msg = JSON.stringify(msg);
  } catch {}
  msg = String(msg || "").replace(/\s+/g, " ").trim();
  if (msg.length > 500) msg = msg.slice(0, 500) + "…";
  return (r.status ? `HTTP ${r.status}：` : "") + (msg || "未知错误");
}

async function renderSettings() {
  const body = $("#settingsBody");
  if (!body) return;
  const canManageAi = can("ai.manage");
  const canChat = can("ai.chat");
  const canManageUsers = can("users.manage");
  const providers = state.ai.providers || [];
  const editing = state.ai.editingProviderId ? providers.find((p) => p.id === state.ai.editingProviderId) : null;
  body.innerHTML = `
    <div class="settings-section">
      <h4>外观</h4>
      <div class="seg" id="themeSeg">
        ${["light", "dark", "system"].map((m) => `<button data-theme-mode="${m}" class="${state.theme === m ? "active" : ""}">${THEME_LABELS[m]}</button>`).join("")}
      </div>
      <p class="muted" style="margin:8px 0 0">也可以在右上角按钮循环切换。选择会保存在当前浏览器。</p>
    </div>

    <div class="settings-section">
      <h4>AI 提供商（用于「对话」功能）</h4>
      ${!canChat && !canManageAi ? `<div class="notice">当前账号没有 ai.chat / ai.manage 权限。</div>` : `
        ${!canManageAi ? `<div class="notice">只有具备 ai.manage 权限的账号（管理员）才能添加/修改提供商。</div>` : ""}
        <div id="providerList">
          ${providers.length ? providers.map((p) => `
            <div class="userrow" style="cursor:default;margin-bottom:6px">
              <span style="min-width:0">
                <b>${esc(p.name)}</b>
                <span class="tag">${esc(p.type)}</span>
                ${p.enabled ? "" : `<span class="tag off">已禁用</span>`}
                <span class="muted" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.baseUrl || "(默认地址)")}</span>
              </span>
              <span style="min-width:0;text-align:right">
                <span class="muted" style="display:block">模型：${esc((p.models || []).join("、") || "未配置")}</span>
                <span class="muted">密钥：${p.hasKey ? "已保存 " + esc(p.keyHint) : "未设置"}</span>
              </span>
              ${canManageAi ? `<span style="flex:0 0 auto;display:flex;gap:4px">
                <button class="btn small" data-edit-provider="${esc(p.id)}">编辑</button>
                <button class="btn small" data-test-provider="${esc(p.id)}">测试</button>
                <button class="btn small danger" data-del-provider="${esc(p.id)}">删除</button>
              </span>` : ""}
            </div>`).join("") : `<div class="muted" style="margin-bottom:8px">还没有 AI 提供商。</div>`}
        </div>

        ${canManageAi ? `
        <div class="card" style="margin-top:10px">
          <h4 id="provFormTitle" style="margin:0 0 8px">${editing ? `编辑提供商：${esc(editing.name)}` : "新增 AI 提供商"}</h4>
          <div class="row">
            <label>名称<input class="field" id="pvName" value="${esc(editing?.name || "")}" placeholder="如 OpenAI / DeepSeek / OpenRouter"></label>
            <label>类型
              <select class="field" id="pvType">
                <option value="openai" ${editing?.type !== "anthropic" ? "selected" : ""}>OpenAI 兼容（OpenAI、DeepSeek、OpenRouter、Ollama、硅基流动…）</option>
                <option value="anthropic" ${editing?.type === "anthropic" ? "selected" : ""}>Anthropic（Claude）</option>
              </select>
            </label>
          </div>
          <label>接口地址（Base URL，留空用默认）
            <input class="field" id="pvBaseUrl" value="${esc(editing?.baseUrl || "")}" placeholder="OpenAI 默认 https://api.openai.com/v1；Anthropic 默认 https://api.anthropic.com">
          </label>
          <label>API Key（${editing ? "留空表示不修改" : "可留空（如本地 Ollama）"}）
            <input class="field" id="pvApiKey" type="password" placeholder="${editing?.hasKey ? "已保存 " + esc(editing.keyHint) : "sk-..."}" autocomplete="off">
          </label>
          <label>模型列表（每行一个）
            <textarea class="field" id="pvModels" rows="3" placeholder="gpt-4o-mini&#10;deepseek-chat">${esc((editing?.models || []).join("\n"))}</textarea>
          </label>
          <div class="row">
            <button class="btn primary shrink" id="pvSave">${editing ? "保存修改" : "添加提供商"}</button>
            <button class="btn shrink" id="pvReset">${editing ? "取消编辑" : "清空表单"}</button>
          </div>
          <pre class="test-result hidden" id="pvTestResult"></pre>
        </div>` : ""}
      `}
    </div>

    <div class="settings-section">
      <h4>当前账号</h4>
      <div class="row">
        <span>当前账号：<code>${esc(state.me?.username || "")}</code> <span class="tag role-${esc(state.me?.role || "")}">${esc(ROLE_LABELS[state.me?.role] || state.me?.role || "")}</span></span>
        <button class="btn small shrink" id="settingsLogout">退出登录</button>
      </div>
      <p class="muted" style="margin:8px 0 0">权限：${(state.me?.permissions || []).map((p) => `<span class="tag">${esc(PERM_LABELS[p] || p)}</span>`).join("")}</p>
    </div>

    ${canManageUsers ? `
    <div class="settings-section">
      <h4>账号与权限 <span class="muted" style="font-weight:400">（仅管理员可见）</span></h4>
      <div id="settingsUsers"><div class="muted">加载中…</div></div>
    </div>` : ""}
  `;

  // 外观
  body.querySelectorAll("#themeSeg button").forEach((b) => b.addEventListener("click", () => {
    setTheme(b.dataset.themeMode);
    body.querySelectorAll("#themeSeg button").forEach((x) => x.classList.toggle("active", x.dataset.themeMode === b.dataset.themeMode));
  }));

  const logoutBtn = $("#settingsLogout");
  if (logoutBtn) logoutBtn.onclick = async () => { closeSettings(); await doLogout(); };

  // 账号与权限（仅管理员可见）
  const maybeRenderUsers = () => (canManageUsers ? renderUsersInto($("#settingsUsers")) : Promise.resolve());

  if (!canManageAi) { await maybeRenderUsers(); return; }
  body.querySelectorAll("[data-edit-provider]").forEach((b) => b.addEventListener("click", () => {
    state.ai.editingProviderId = b.dataset.editProvider;
    renderSettings();
  }));
  body.querySelectorAll("[data-test-provider]").forEach((b) => b.addEventListener("click", async () => {
    const out = $("#pvTestResult");
    const setResult = (text, isError) => {
      if (!out) return;
      out.classList.remove("hidden");
      out.textContent = text;
      out.style.color = isError ? "var(--danger)" : "var(--ok)";
    };
    setResult("测试中…", false);
    try {
      const r = await api(`/api/ai/providers/${encodeURIComponent(b.dataset.testProvider)}/test`, { method: "POST" });
      if (r.ok) {
        setResult(`连接成功（HTTP ${r.status}）：可用模型 ${r.models.length} 个${r.models.length ? "：" + r.models.slice(0, 12).join("、") : ""}`, false);
      } else {
        setResult(`测试失败：${formatProviderTestError(r)}`, true);
      }
    } catch (e) { setResult("测试失败：" + e.message, true); }
  }));
  body.querySelectorAll("[data-del-provider]").forEach((b) => b.addEventListener("click", async () => {
    const p = providers.find((x) => x.id === b.dataset.delProvider);
    if (!confirm(`确定删除 AI 提供商「${p?.name || ""}」？`)) return;
    try { await api(`/api/ai/providers/${encodeURIComponent(b.dataset.delProvider)}`, { method: "DELETE" }); await loadAiProviders(); renderSettings(); renderChatIfVisible(); }
    catch (e) { alert(e.message); }
  }));

  const pvReset = $("#pvReset");
  if (pvReset) pvReset.onclick = () => { state.ai.editingProviderId = null; renderSettings(); };
  const pvSave = $("#pvSave");
  if (pvSave) pvSave.onclick = async () => {
    const name = $("#pvName").value.trim();
    if (!name) { alert("请填写提供商名称"); return; }
    const payload = {
      name,
      type: $("#pvType").value,
      baseUrl: $("#pvBaseUrl").value.trim(),
      models: $("#pvModels").value,
    };
    const key = $("#pvApiKey").value;
    if (key) payload.apiKey = key;
    try {
      if (state.ai.editingProviderId) {
        await api(`/api/ai/providers/${encodeURIComponent(state.ai.editingProviderId)}`, { method: "PATCH", body: JSON.stringify(payload) });
      } else {
        await api("/api/ai/providers", { method: "POST", body: JSON.stringify(payload) });
      }
      state.ai.editingProviderId = null;
      await loadAiProviders();
      await renderSettings();
      renderChatIfVisible();
    } catch (e) { alert(e.message); }
  };

  await maybeRenderUsers();
}

// =====================================================================
// 对话（网页 Agent 模式）
// =====================================================================
const SUMMARY_PROMPT = "请总结当前 AI 可见通道的 Webhook 消息：先按通道分组，再按用户（userId）分组，列出每个用户的核心问题/诉求、重复出现的问题主题，以及建议我优先处理的事项。保留关键原文或链接。";
const MAX_CHAT_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_CHAT_ATTACHMENTS = 4;

async function loadAiProviders() {
  const data = await api("/api/ai/providers");
  state.ai.providers = data.providers || [];
  state.ai.providersLoaded = true;
  const sel = state.ai.selectedProviderId;
  let provider = state.ai.providers.find((p) => p.id === sel) || state.ai.providers.find((p) => p.enabled) || state.ai.providers[0];
  if (provider) {
    state.ai.selectedProviderId = provider.id;
    if (!provider.models.includes(state.ai.selectedModel)) {
      state.ai.selectedModel = provider.models[0] || "";
    }
  } else {
    state.ai.selectedProviderId = "";
    state.ai.selectedModel = "";
  }
  try {
    localStorage.setItem("wi_ai_provider", state.ai.selectedProviderId || "");
    localStorage.setItem("wi_ai_model", state.ai.selectedModel || "");
  } catch {}
  return data;
}

function selectedProvider() {
  return state.ai.providers.find((p) => p.id === state.ai.selectedProviderId);
}

function chatChannelIds() {
  if (state.ai.channelIds === null) {
    const stored = loadJson("wi_ai_channels");
    if (Array.isArray(stored)) {
      const valid = new Set(state.channels.map((c) => c.id));
      state.ai.channelIds = stored.filter((id) => valid.has(id));
    } else {
      state.ai.channelIds = state.channels.map((c) => c.id); // 默认全部通道可见
    }
  } else {
    const valid = new Set(state.channels.map((c) => c.id));
    state.ai.channelIds = state.ai.channelIds.filter((id) => valid.has(id));
  }
  return state.ai.channelIds;
}

async function refreshContextPreview() {
  if (!can("ai.chat")) return;
  const ids = chatChannelIds();
  const params = new URLSearchParams({ channel_ids: ids.join(","), limit: String(state.ai.settings.contextMessages || 50) });
  try {
    state.ai.contextPreview = await api("/api/ai/context-preview?" + params.toString());
  } catch { state.ai.contextPreview = null; }
  if (state.tab === "chat") renderChatChannels();
}

function renderChatIfVisible() {
  if (state.tab === "chat") { renderChatChannels(); renderChatMessages(); renderChatAttachments(); updateChatComposerLabels(); }
}

async function renderChatTab() {
  if (!can("ai.chat")) return;
  if (!state.ai.providersLoaded) await loadAiProviders();
  chatChannelIds();
  await refreshContextPreview();
  renderChatChannels();
  renderChatMessages();
  renderChatAttachments();
  updateChatComposerLabels();
  await refreshConversationList();
}

async function refreshConversationList() {
  try {
    const data = await api("/api/ai/conversations");
    state.ai.conversations = data.conversations || [];
    renderConversationList();
  } catch {}
}

function renderConversationList() {
  const el = $("#convList");
  if (!el) return;
  if (!state.ai.conversations.length) {
    el.innerHTML = `<div class="muted" style="padding:6px 4px">还没有历史对话。</div>`;
    return;
  }
  el.innerHTML = state.ai.conversations.map((c) => `
    <div class="conv-item ${c.id === state.ai.conversationId ? "active" : ""}" data-cid="${esc(c.id)}">
      <span class="t" title="${esc(c.title)}">${esc(c.title || "新对话")}</span>
      <button class="btn small danger" data-del-conv="${esc(c.id)}" title="删除该对话" style="padding:1px 6px">×</button>
    </div>`).join("");
  el.querySelectorAll(".conv-item").forEach((n) => n.addEventListener("click", async (ev) => {
    if (ev.target.closest("[data-del-conv]")) return;
    await openConversation(n.dataset.cid);
  }));
  el.querySelectorAll("[data-del-conv]").forEach((b) => b.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    if (!confirm("确定删除这个对话？")) return;
    try {
      await api(`/api/ai/conversations/${encodeURIComponent(b.dataset.delConv)}`, { method: "DELETE" });
      if (state.ai.conversationId === b.dataset.delConv) newConversation();
      await refreshConversationList();
    } catch (e) { alert(e.message); }
  }));
}

async function openConversation(id) {
  if (state.ai.sending) return;
  try {
    const data = await api(`/api/ai/conversations/${encodeURIComponent(id)}`);
    const conv = data.conversation;
    state.ai.conversationId = conv.id;
    state.ai.messages = data.messages || [];
    state.ai.attachments = [];
    if (conv.providerId && state.ai.providers.some((p) => p.id === conv.providerId)) state.ai.selectedProviderId = conv.providerId;
    else { const p = selectedProvider(); if (p) state.ai.selectedProviderId = p.id; }
    const prov = selectedProvider();
    if (conv.model && (!prov || prov.models.includes(conv.model))) state.ai.selectedModel = conv.model;
    else if (prov) state.ai.selectedModel = prov.models[0] || "";
    state.ai.channelIds = Array.isArray(conv.channelIds) ? conv.channelIds : [];
    state.ai.settings = { ...state.ai.settings, ...(conv.settings || {}) };
    persistAiPrefs();
    await refreshContextPreview();
    renderConversationList();
    renderChatChannels();
    renderChatMessages();
    renderChatAttachments();
    updateChatComposerLabels();
  } catch (e) { alert(e.message); }
}

function persistAiPrefs() {
  try {
    localStorage.setItem("wi_ai_provider", state.ai.selectedProviderId || "");
    localStorage.setItem("wi_ai_model", state.ai.selectedModel || "");
  } catch {}
  saveJson("wi_ai_channels", state.ai.channelIds || []);
  saveJson("wi_ai_settings", state.ai.settings);
}

function newConversation() {
  if (state.ai.sending) return;
  state.ai.conversationId = null;
  state.ai.messages = [];
  state.ai.attachments = [];
  persistAiPrefs();
  renderConversationList();
  renderChatMessages();
  renderChatAttachments();
  updateChatComposerLabels();
}

function renderChatChannels() {
  const el = $("#chatChannels");
  if (!el) return;
  if (!state.channels.length) {
    el.innerHTML = `<span class="muted">还没有通道：AI 看不到任何 Webhook 消息。</span>`;
    return;
  }
  const selected = new Set(chatChannelIds());
  const prev = state.ai.contextPreview;
  el.innerHTML = `<span class="muted">AI 可见通道：</span>` + state.channels.map((c) => `
    <label class="chip ${selected.has(c.id) ? "on" : ""}" data-chip="${esc(c.id)}">
      <input type="checkbox" data-channel="${esc(c.id)}" ${selected.has(c.id) ? "checked" : ""}> ${esc(c.name)}
    </label>`).join("") + `
    <span class="muted" id="ctxHint">${prev ? `将加载最近 ${prev.count} 条消息` : ""}</span>`;
  el.querySelectorAll("input[data-channel]").forEach((cb) => cb.addEventListener("change", async () => {
    const set = new Set(chatChannelIds());
    if (cb.checked) set.add(cb.dataset.channel); else set.delete(cb.dataset.channel);
    state.ai.channelIds = [...set];
    persistAiPrefs();
    await refreshContextPreview();
    renderChatChannels();
    if (state.ai.conversationId) {
      try { await api(`/api/ai/conversations/${encodeURIComponent(state.ai.conversationId)}`, { method: "PATCH", body: JSON.stringify({ channelIds: state.ai.channelIds }) }); } catch {}
    }
  }));
}

function updateChatComposerLabels() {
  const p = selectedProvider();
  const pb = $("#providerBtn");
  const mb = $("#modelBtn");
  if (pb) pb.textContent = (p ? p.name : "提供商") + " ▾";
  if (mb) mb.textContent = (state.ai.selectedModel || "模型") + " ▾";
  const hint = $("#chatModelHint");
  if (hint) {
    const ctx = state.ai.contextPreview;
    hint.textContent = p ? `${p.name} · ${state.ai.selectedModel || "未选模型"}${ctx ? ` · 可见 ${ctx.count} 条消息` : ""}` : "请先在「设置」里添加 AI 提供商";
  }
  const sendBtn = $("#sendBtn");
  if (sendBtn) sendBtn.disabled = state.ai.sending;
}

function renderChatAttachments() {
  const el = $("#chatAttachments");
  if (!el) return;
  el.innerHTML = state.ai.attachments.map((a) => `
    <span class="chat-att">
      <img src="${esc(a.url)}" alt="">
      <span title="${esc(a.filename)}">${esc(a.filename)} · ${Math.round((a.size || 0) / 1024)} KB</span>
      <button data-remove-att="${esc(a.id)}" title="移除">×</button>
    </span>`).join("");
  el.querySelectorAll("[data-remove-att]").forEach((b) => b.addEventListener("click", () => {
    state.ai.attachments = state.ai.attachments.filter((x) => x.id !== b.dataset.removeAtt);
    renderChatAttachments();
  }));
}

function renderChatMessages() {
  const el = $("#chatMessages");
  if (!el) return;
  if (!state.ai.messages.length) {
    el.innerHTML = `<div class="empty">开始和 AI 对话吧。AI 可以查看你在上方勾选的通道里的 Webhook 消息；点左下角「＋」可以上传截图或调整上下文 / 最大 Token。</div>`;
    return;
  }
  el.innerHTML = state.ai.messages.map((m, idx) => renderChatMessage(m, idx)).join("");
  el.scrollTop = el.scrollHeight;
}

function renderChatMessage(m, idx) {
  const atts = (m.attachments || []).map((a) => `<img class="att-img" src="${esc(a.url)}" alt="${esc(a.filename || "")}" loading="lazy">`).join("");
  if (m.role === "user") {
    return `<div class="chat-msg user" data-idx="${idx}">
      <div class="chat-msg-head"><span>我</span><span>${fmtTime(m.createdAt)}</span></div>
      <div class="chat-bubble">${esc(m.content)}${atts ? `<div>${atts}</div>` : ""}</div>
    </div>`;
  }
  const thinking = m.reasoning
    ? `<details class="thinking" ${m.streaming ? "open" : ""}><summary>思考过程</summary><pre>${esc(m.reasoning)}</pre></details>`
    : "";
  const body = m.streaming && !m.content ? `<span class="muted">思考中…</span>` : `<div class="md">${md(m.content || "")}</div>`;
  const error = m.error ? `<div class="chat-error">错误：${esc(m.error)}</div>` : "";
  const usage = m.usage && (m.usage.total_tokens || m.usage.input_tokens)
    ? `<div class="chat-usage">tokens：${esc(JSON.stringify(m.usage))}</div>` : "";
  return `<div class="chat-msg assistant" data-idx="${idx}" data-mid="${esc(m.id ?? "")}">
    <div class="chat-msg-head"><span>AI</span>${m.model ? `<span>${esc(m.model)}</span>` : ""}<span>${fmtTime(m.createdAt)}</span></div>
    <div class="chat-bubble">${thinking}<div class="chat-content">${body}</div>${error}${usage}</div>
  </div>`;
}

// 流式输出时只更新最后一条 assistant 气泡，避免整列表重绘
let chatRenderTimer = null;
function scheduleChatRender() {
  if (chatRenderTimer) return;
  chatRenderTimer = requestAnimationFrame(() => {
    chatRenderTimer = null;
    const el = $("#chatMessages");
    if (!el) return;
    const last = state.ai.messages[state.ai.messages.length - 1];
    if (!last) return;
    const idx = state.ai.messages.length - 1;
    const node = el.querySelector(`.chat-msg[data-idx="${idx}"]`);
    if (!node) { renderChatMessages(); return; }
    const html = renderChatMessage(last, idx);
    const tmp = document.createElement("div");
    tmp.innerHTML = html;
    node.replaceWith(tmp.firstElementChild);
    el.scrollTop = el.scrollHeight;
  });
}

async function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

async function handleChatFiles(files) {
  for (const file of files) {
    if (state.ai.attachments.length >= MAX_CHAT_ATTACHMENTS) { alert(`每次最多上传 ${MAX_CHAT_ATTACHMENTS} 张截图`); break; }
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) { alert(`不支持的文件类型：${file.name}（只支持 png / jpg / webp / gif）`); continue; }
    if (file.size > MAX_CHAT_IMAGE_BYTES) {
      alert(`文件过大：${file.name} 为 ${(file.size / 1024 / 1024).toFixed(2)}MB，最大允许 ${MAX_CHAT_IMAGE_BYTES / 1024 / 1024}MB，不允许上传。`);
      continue;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const res = await api("/api/ai/attachments", { method: "POST", body: JSON.stringify({ filename: file.name, contentType: file.type, dataUrl }) });
      state.ai.attachments.push(res.attachment);
      renderChatAttachments();
    } catch (e) { alert(`上传失败：${file.name}：${e.message}`); }
  }
}

function parseSseBlock(block) {
  let ev = "message";
  const dataLines = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) ev = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return null;
  try { return { ev, data: JSON.parse(dataLines.join("\n")) }; } catch { return null; }
}

async function sendChat(predefinedText) {
  if (state.ai.sending) return;
  if (!can("ai.chat")) { alert("当前账号没有 ai.chat 权限"); return; }
  const inputEl = $("#chatInput");
  const message = (predefinedText !== undefined ? predefinedText : inputEl.value).trim();
  const attachmentIds = state.ai.attachments.map((a) => a.id);
  if (!message && !attachmentIds.length) return;
  if (!state.ai.selectedProviderId) { alert("请先在「设置」里添加 AI 提供商"); return; }
  if (!state.ai.selectedModel) { alert("请先选择模型（在「设置」里为提供商配置模型列表）"); return; }

  const userMsg = { id: null, role: "user", content: message, attachments: state.ai.attachments.slice(), reasoning: "", error: "", createdAt: Date.now() };
  const assistantMsg = { id: null, role: "assistant", content: "", reasoning: "", streaming: true, error: "", createdAt: Date.now(), model: state.ai.selectedModel };
  state.ai.messages.push(userMsg);
  state.ai.messages.push(assistantMsg);
  state.ai.sending = true;
  state.ai.attachments = [];
  if (predefinedText === undefined) inputEl.value = "";
  renderChatAttachments();
  renderChatMessages();
  updateChatComposerLabels();

  const body = {
    conversationId: state.ai.conversationId || undefined,
    providerId: state.ai.selectedProviderId,
    model: state.ai.selectedModel,
    message,
    attachmentIds,
    channelIds: chatChannelIds(),
    settings: state.ai.settings,
  };

  try {
    const res = await fetch("/api/ai/chat", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 401) { showLogin(); throw new Error("unauthorized"); }
    const ct = res.headers.get("content-type") || "";
    if (!res.ok || !ct.includes("text/event-stream")) {
      const j = await res.json().catch(() => ({}));
      assistantMsg.error = j.error || `HTTP ${res.status}`;
      assistantMsg.streaming = false;
      if (j.conversationId) state.ai.conversationId = j.conversationId;
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const evt = parseSseBlock(block);
        if (!evt) continue;
        const { ev, data } = evt;
        if (ev === "meta") {
          state.ai.conversationId = data.conversationId;
          userMsg.id = data.userMessageId;
          assistantMsg.id = data.assistantMessageId;
          state.ai.contextPreview = { ...(state.ai.contextPreview || {}), count: data.contextCount };
        } else if (ev === "delta") {
          if (data.reasoning) assistantMsg.reasoning += data.reasoning;
          if (data.text) assistantMsg.content += data.text;
          scheduleChatRender();
        } else if (ev === "done") {
          assistantMsg.content = data.content || "";
          assistantMsg.reasoning = data.reasoning || "";
          assistantMsg.usage = data.usage || {};
          assistantMsg.streaming = false;
        } else if (ev === "error") {
          assistantMsg.error = data.error || "AI 返回错误";
          assistantMsg.streaming = false;
        }
      }
    }
    assistantMsg.streaming = false;
  } catch (e) {
    if (!assistantMsg.error) assistantMsg.error = e.message || String(e);
    assistantMsg.streaming = false;
  } finally {
    state.ai.sending = false;
    renderChatMessages();
    updateChatComposerLabels();
    refreshConversationList().catch(() => {});
    refreshContextPreview().then(() => { if (state.tab === "chat") renderChatChannels(); }).catch(() => {});
  }
}

function openProviderMenu() {
  const menu = $("#providerMenu");
  const modelMenu = $("#modelMenu");
  modelMenu.classList.add("hidden");
  if (!menu.classList.contains("hidden")) { menu.classList.add("hidden"); return; }
  if (!state.ai.providers.length) {
    menu.innerHTML = `<div class="menu-item" id="noProviderItem">还没有 AI 提供商，点击去设置</div>`;
    menu.classList.remove("hidden");
    $("#noProviderItem").onclick = () => { menu.classList.add("hidden"); openSettings(); };
    return;
  }
  menu.innerHTML = state.ai.providers.map((p) => `
    <div class="menu-item ${p.id === state.ai.selectedProviderId ? "active" : ""}" data-pid="${esc(p.id)}">
      ${esc(p.name)} <span class="muted">· ${esc(p.type)}${p.enabled ? "" : " · 已禁用"}</span>
    </div>`).join("");
  menu.classList.remove("hidden");
  menu.querySelectorAll("[data-pid]").forEach((n) => n.addEventListener("click", () => {
    const p = state.ai.providers.find((x) => x.id === n.dataset.pid);
    state.ai.selectedProviderId = p.id;
    if (!p.models.includes(state.ai.selectedModel)) state.ai.selectedModel = p.models[0] || "";
    persistAiPrefs();
    menu.classList.add("hidden");
    updateChatComposerLabels();
  }));
}

function openModelMenu() {
  const menu = $("#modelMenu");
  const providerMenu = $("#providerMenu");
  providerMenu.classList.add("hidden");
  if (!menu.classList.contains("hidden")) { menu.classList.add("hidden"); return; }
  const p = selectedProvider();
  if (!p || !p.models.length) {
    menu.innerHTML = `<div class="menu-item" id="noModelItem">该提供商没有配置模型，去设置里添加</div>`;
    menu.classList.remove("hidden");
    $("#noModelItem").onclick = () => { menu.classList.add("hidden"); openSettings(); };
    return;
  }
  menu.innerHTML = p.models.map((m) => `<div class="menu-item ${m === state.ai.selectedModel ? "active" : ""}" data-model="${esc(m)}">${esc(m)}</div>`).join("");
  menu.classList.remove("hidden");
  menu.querySelectorAll("[data-model]").forEach((n) => n.addEventListener("click", () => {
    state.ai.selectedModel = n.dataset.model;
    persistAiPrefs();
    menu.classList.add("hidden");
    updateChatComposerLabels();
  }));
}

function openPlusPopover() {
  const pop = $("#plusPopover");
  const open = pop.classList.toggle("hidden") === false;
  if (open) {
    $("#setCtx").value = state.ai.settings.contextMessages ?? 50;
    $("#setHistory").value = state.ai.settings.historyMessages ?? 20;
    $("#setMaxTokens").value = state.ai.settings.maxTokens ?? 1024;
    $("#setThinking").checked = !!state.ai.settings.thinking;
    $("#providerMenu").classList.add("hidden");
    $("#modelMenu").classList.add("hidden");
  }
}

function applyPlusSettings() {
  const num = (v, min, max, dflt) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  state.ai.settings = {
    contextMessages: num($("#setCtx").value, 0, 500, 50),
    historyMessages: num($("#setHistory").value, 0, 100, 20),
    maxTokens: num($("#setMaxTokens").value, 64, 8192, 1024),
    thinking: $("#setThinking").checked,
  };
  persistAiPrefs();
  $("#plusPopover").classList.add("hidden");
  refreshContextPreview().then(() => { if (state.tab === "chat") renderChatChannels(); }).catch(() => {});
  if (state.ai.conversationId) {
    api(`/api/ai/conversations/${encodeURIComponent(state.ai.conversationId)}`, { method: "PATCH", body: JSON.stringify({ settings: state.ai.settings }) }).catch(() => {});
  }
}

// ---------- 视图切换 ----------
function switchTab(tab) {
  if (tab === "chat" && !can("ai.chat")) return;
  state.tab = tab;
  document.querySelectorAll(".tabs .tab[data-tab]").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
  const navChat = $("#navChat");
  if (navChat) navChat.classList.toggle("active", tab === "chat");
  ["inbox", "chat", "setup", "audit"].forEach((t) => {
    const el = $(`#tab-${t}`);
    if (el) el.classList.toggle("hidden", t !== tab);
  });
  refreshAll();
}

// ---------- 事件绑定 ----------
$("#loginBtn").onclick = doLogin;
$("#loginPass").addEventListener("keydown", (e) => { if (e.key === "Enter") doLogin(); });
$("#logoutBtn").onclick = doLogout;
$("#newChannelBtn").onclick = openNewChannel;
$("#themeBtn").onclick = cycleTheme;
$("#sidebarToggle").onclick = () => { state.sidebarCollapsed = !state.sidebarCollapsed; applySidebar(); };
$("#navChat").onclick = () => switchTab("chat");
$("#settingsBtn").onclick = openSettings;
$("#settingsClose").onclick = closeSettings;
$("#settingsModal").addEventListener("click", (e) => { if (e.target.id === "settingsModal") closeSettings(); });
$("#modalBackdrop").addEventListener("click", (e) => { if (e.target.id === "modalBackdrop") e.target.style.display = "none"; });

document.querySelectorAll(".tabs .tab[data-tab]").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));

$("#searchBtn").onclick = async () => { state.q = $("#searchInput").value.trim(); await refreshMessages(); };
$("#searchInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#searchBtn").click(); });
$("#clearSearchBtn").onclick = async () => { state.q = ""; $("#searchInput").value = ""; await refreshMessages(); };
$("#refreshBtn").onclick = async () => { await boot(); };

// 对话事件
$("#plusBtn").onclick = openPlusPopover;
$("#uploadBtn").onclick = () => $("#chatFileInput").click();
$("#chatFileInput").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  await handleChatFiles(files);
});
$("#plusDone").onclick = applyPlusSettings;
$("#providerBtn").onclick = openProviderMenu;
$("#modelBtn").onclick = openModelMenu;
$("#sendBtn").onclick = () => sendChat();
$("#chatInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendChat(); }
});
$("#newConvBtn").onclick = newConversation;
$("#newConvBtn2").onclick = newConversation;
$("#summarizeBtn").onclick = () => sendChat(SUMMARY_PROMPT);
$("#clearConvBtn").onclick = async () => {
  if (state.ai.sending) return;
  if (state.ai.conversationId) {
    if (!confirm("确定清空当前对话的所有消息？")) return;
    try {
      await api(`/api/ai/conversations/${encodeURIComponent(state.ai.conversationId)}/clear`, { method: "POST" });
      state.ai.messages = [];
      state.ai.attachments = [];
      renderChatMessages();
      renderChatAttachments();
      refreshConversationList();
    } catch (e) { alert(e.message); }
  } else {
    state.ai.messages = [];
    state.ai.attachments = [];
    renderChatMessages();
    renderChatAttachments();
  }
};

// 关闭 popover：点击外部
document.addEventListener("click", (e) => {
  const pop = $("#plusPopover");
  if (pop && !pop.classList.contains("hidden") && !e.target.closest("#plusPopover") && !e.target.closest("#plusBtn")) pop.classList.add("hidden");
  const pm = $("#providerMenu");
  if (pm && !pm.classList.contains("hidden") && !e.target.closest("#providerMenu") && !e.target.closest("#providerBtn")) pm.classList.add("hidden");
  const mm = $("#modelMenu");
  if (mm && !mm.classList.contains("hidden") && !e.target.closest("#modelMenu") && !e.target.closest("#modelBtn")) mm.classList.add("hidden");
});

(async () => {
  applyTheme();
  applySidebar();
  try {
    const res = await fetch("/api/me", { credentials: "same-origin" });
    if (res.ok) { state.me = await res.json(); await boot(); }
    else showLogin();
  } catch { showLogin(); }
})();
