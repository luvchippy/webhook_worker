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
};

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

const ESC = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const esc = ESC;
const fmtTime = (ms) => { if (!ms) return "-"; const d = new Date(Number(ms)); return d.toLocaleString("zh-CN", { hour12: false }); };
const can = (perm) => Array.isArray(state.me?.permissions) && state.me.permissions.includes(perm);
const isAdmin = () => state.me?.role === "admin";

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
  $("#whoName").textContent = state.me.username;
  $("#whoRole").textContent = state.me.role === "admin" ? "管理员" : state.me.role === "editor" ? "编辑" : state.me.role === "custom" ? "自定义" : "只读";
  $("#whoRole").className = "role " + state.me.role;
  // 按权限显示操作按钮
  document.querySelectorAll("[data-admin-only]").forEach((el) => el.classList.toggle("hidden", !can("channels.manage")));
  document.querySelectorAll(".tabs .tab[data-perm]").forEach((el) => el.classList.toggle("hidden", !can(el.dataset.perm)));
  state.channels = (await api("/api/channels")).channels;
  renderChannels();
  if (!state.channelId && state.channels.length) state.channelId = state.channels[0].id;
  await refreshAll();
}

// ---------- 通道列表 ----------
function renderChannels() {
  const el = $("#channelList");
  if (!state.channels.length) {
    el.innerHTML = `<div class="muted" style="padding:8px 4px">还没有通道。${isAdmin() ? "点击“+ 新建”创建一个。" : "等待管理员创建。"}</div>`;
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
    await refreshAll();
  }));
}

function currentChannel() {
  return state.channels.find((c) => c.id === state.channelId);
}

// ---------- 刷新当前通道 ----------
async function refreshAll() {
  const ch = currentChannel();
  if (state.tab === "users") { renderUsersTab(); return; }
  if (state.tab === "audit") { renderAuditTab(); return; }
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
        ${m.attachments?.length ? `<span class="pill">📎 ${m.attachments.length}</span>` : ""}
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
  const envD = state.me.storage?.envDefaults || {};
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

function collectStorageConfig(ch) {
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
        <button class="btn danger shrink" id="deleteChannel">删除通道</button>` : `<span class="muted">只读账号不能修改通道设置</span>`}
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
    </div>` : admin ? "" : `<div class="notice">发送端代码与通道密钥仅管理员可见。</div>`}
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

// ---------- 账号与权限 / 审计日志 ----------
const ROLE_LABELS = { admin: "管理员", editor: "编辑", viewer: "只读", custom: "自定义" };
const PERM_LABELS = {
  "messages.read": "查看消息/附件",
  "messages.write": "标记已读/删除消息",
  "channels.manage": "管理通道/密钥/存储",
  "users.manage": "管理账号与权限",
  "audit.read": "查看审计日志",
};

async function renderUsersTab() {
  const el = $("#tab-users");
  if (!can("users.manage")) { el.innerHTML = `<div class="notice">需要 users.manage 权限。</div>`; return; }
  try {
    const data = await api("/api/users");
    state.allPermissions = data.allPermissions;
    state.roles = data.roles;
    state.users = data.users;
    el.innerHTML = `
      <div class="card">
        <h3>账号与权限（仅管理员可管理）</h3>
        <p class="muted">账号保存在 D1（可在控制台直接改密码、改角色、禁用、删除）。环境变量里的账号（标记“环境变量”）始终可用，作为兜底，只能去 Cloudflare 环境变量里改。</p>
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
        <div style="margin-top:14px;overflow:auto">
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
        </div>
      </div>`;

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
        await renderUsersTab();
      } catch (e) { alert(e.message); }
    };
    el.querySelectorAll("[data-edit-user]").forEach((b) => b.addEventListener("click", () => openEditUser(b.dataset.editUser)));
    el.querySelectorAll("[data-del-user]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`确定删除账号 ${b.dataset.delUser}？`)) return;
      try { await api("/api/users?username=" + encodeURIComponent(b.dataset.delUser), { method: "DELETE" }); await renderUsersTab(); }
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
      await renderUsersTab();
    } catch (e) { alert(e.message); }
  };
}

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

// ---------- 标签页 ----------
function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll(".tabs .tab[data-tab]").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
  $("#tab-inbox").classList.toggle("hidden", tab !== "inbox");
  $("#tab-setup").classList.toggle("hidden", tab !== "setup");
  $("#tab-users").classList.toggle("hidden", tab !== "users");
  $("#tab-audit").classList.toggle("hidden", tab !== "audit");
  refreshAll();
}

// ---------- 事件绑定 ----------
$("#loginBtn").onclick = doLogin;
$("#loginPass").addEventListener("keydown", (e) => { if (e.key === "Enter") doLogin(); });
$("#logoutBtn").onclick = doLogout;
$("#newChannelBtn").onclick = openNewChannel;
document.querySelectorAll(".tabs .tab[data-tab]").forEach((t) => t.addEventListener("click", () => {
  if (!currentChannel()) {
    // 没有通道时仍允许切换提示
  }
  switchTab(t.dataset.tab);
}));
$("#searchBtn").onclick = async () => { state.q = $("#searchInput").value.trim(); await refreshMessages(); };
$("#searchInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#searchBtn").click(); });
$("#clearSearchBtn").onclick = async () => { state.q = ""; $("#searchInput").value = ""; await refreshMessages(); };
$("#refreshBtn").onclick = async () => { await boot(); };

(async () => {
  try {
    const res = await fetch("/api/me", { credentials: "same-origin" });
    if (res.ok) { state.me = await res.json(); await boot(); }
    else showLogin();
  } catch { showLogin(); }
})();
