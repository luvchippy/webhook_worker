// 本地自测（无需 wrangler / 网络）：用内存版 env 模拟 D1 + R2 + ASSETS
// 运行：node scripts/test.mjs
import crypto from "node:crypto";
import worker from "../src/index.js";
import { makeD1, makeEnv } from "./mock-env.mjs";

let failures = 0;
const check = (name, cond, extra = "") => {
  console.log((cond ? "PASS" : "FAIL") + " " + name + (cond ? "" : " " + extra));
  if (!cond) failures++;
};

const d1 = makeD1();
const env = makeEnv(d1);
const base = "https://inbox.example.test";

let adminCookie = "";
let viewerCookie = "";
async function call(path, { method = "GET", body, headers = {}, cookie = "", redirect = "manual" } = {}) {
  const req = new Request(base + path, {
    method,
    headers: { ...(body && typeof body !== "string" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
  });
  return worker.fetch(req, env, { waitUntil() {}, passThroughOnException() {} });
}
const cookieOf = (res) => (res.headers.get("set-cookie") || "").split(";")[0];

// ---------- 1. 登录 ----------
{
  const bad = await call("/api/login", { method: "POST", body: { username: "admin", password: "wrong" } });
  check("错误密码 -> 401", bad.status === 401);
  const r = await call("/api/login", { method: "POST", body: { username: "admin", password: "admin-pass-123" } });
  const j = await r.json();
  check("admin 登录成功", r.status === 200 && j.role === "admin");
  adminCookie = cookieOf(r);
  check("返回会话 cookie", adminCookie.startsWith("wi_session="));
  const rv = await call("/api/login", { method: "POST", body: { username: "viewer", password: "viewer-pass-123" } });
  viewerCookie = cookieOf(rv);
  check("viewer 登录成功且 role=viewer", (await rv.clone().json()).role === "viewer");
  const ra = await call("/api/login", { method: "POST", body: { username: "alice", password: "alice-pass-123" } });
  check("USERS_JSON 里的只读账号可登录", ra.status === 200);
  const un = await call("/api/messages");
  check("未登录访问 API -> 401", un.status === 401);
  const me = await (await call("/api/me", { cookie: adminCookie })).json();
  check("/api/me 返回权限列表", me.permissions.includes("users.manage") && me.permissions.includes("messages.write"));
}

// ---------- 2. 通道管理 ----------
let channel, channel2;
{
  const r = await call("/api/channels", { method: "POST", cookie: adminCookie, body: { name: "官网反馈" } });
  const j = await r.json();
  check("创建通道（没填 slug 自动生成）", r.status === 201 && /^[a-z0-9-]+$/.test(j.channel.slug), JSON.stringify(j));
  channel = j.channel;
  check("新通道默认 storageType=disabled", channel.storageType === "disabled");
  const r2 = await call("/api/channels", { method: "POST", cookie: adminCookie, body: { name: "官网反馈" } });
  const j2 = await r2.json();
  check("slug 冲突自动加后缀", r2.status === 201 && j2.channel.slug !== channel.slug && j2.channel.slug.startsWith(channel.slug));
  channel2 = j2.channel;
  const rv = await call("/api/channels", { method: "POST", cookie: viewerCookie, body: { name: "hack" } });
  check("viewer 不能创建通道 -> 403", rv.status === 403);
  const listV = await (await call("/api/channels", { cookie: viewerCookie })).json();
  check("viewer 看不到 secret", listV.channels.every((c) => !("secret" in c)));
  const listA = await (await call("/api/channels", { cookie: adminCookie })).json();
  check("admin 能看到 secret", listA.channels.every((c) => !!c.secret));
  const pv = await call(`/api/channels?id=${channel.id}`, { method: "PATCH", cookie: viewerCookie, body: { name: "x" } });
  check("viewer 不能修改通道 -> 403", pv.status === 403);
}

// ---------- 3. Webhook 接收 + 默认不存图片 ----------
async function signedPost(slug, payloadObj, { secret = channel.secret, ts = Math.floor(Date.now() / 1000), deliveryId = crypto.randomUUID(), extraHeaders = {} } = {}) {
  const body = typeof payloadObj === "string" ? payloadObj : JSON.stringify(payloadObj);
  const sig = "sha256=" + crypto.createHmac("sha256", secret).update(ts + "." + body).digest("hex");
  return call(`/hooks/${slug}`, { method: "POST", body, headers: { "x-webhook-timestamp": String(ts), "x-webhook-signature": sig, "x-delivery-id": deliveryId, ...extraHeaders } });
}
{
  const ok = await signedPost(channel.slug, { userId: "u_1", content: "**你好**，页面打不开" });
  const j = await ok.json();
  check("合法签名 webhook -> 200", ok.status === 200 && j.ok);
  const bad = await signedPost(channel.slug, { userId: "u_1", content: "x" }, { secret: "wrong" });
  check("错误签名 -> 401", bad.status === 401);
  const old = await signedPost(channel.slug, { userId: "u_1", content: "x" }, { ts: Math.floor(Date.now() / 1000) - 1000 });
  check("过期时间戳 -> 401", old.status === 401);
  const noSig = await call(`/hooks/${channel.slug}`, { method: "POST", body: { userId: "u", content: "x" } });
  check("无签名 -> 401", noSig.status === 401);
  const dup = await signedPost(channel.slug, { userId: "u_1", content: "重复" }, { deliveryId: "fixed-delivery-1" });
  const dup2 = await signedPost(channel.slug, { userId: "u_1", content: "重复" }, { deliveryId: "fixed-delivery-1" });
  check("重复投递幂等 -> 200 duplicate", dup.status === 200 && dup2.status === 200 && (await dup2.json()).duplicate === true);
  await signedPost(channel.slug, { userId: "u_1", content: "第二条消息" });
  await signedPost(channel.slug, { userId: "u_2", content: "另一个用户的消息" });
  await signedPost(channel.slug, { content: "匿名用户消息" });
  const tokenRes = await call(`/hooks/${channel.slug}`, { method: "POST", body: { userId: "u_3", content: "token 方式" }, headers: { "x-webhook-token": channel.secret } });
  check("X-Webhook-Token 方式 -> 200", tokenRes.status === 200);
}

// ---------- 4. 两级分类 ----------
{
  const users = await (await call(`/api/messages/users?channel_id=${channel.id}`, { cookie: adminCookie })).json();
  const u1 = users.users.find((u) => u.userId === "u_1");
  check("用户聚合：u_1 有 3 条（含重复被去重后）", u1 && u1.total === 3, JSON.stringify(users.users));
  check("匿名用户归到 anonymous", users.users.some((u) => u.userId === "anonymous"));
  const msgs = await (await call(`/api/messages?channel_id=${channel.id}&user_id=u_1`, { cookie: adminCookie })).json();
  check("按用户过滤消息", msgs.messages.length === 3 && msgs.messages.every((m) => m.userId === "u_1"));
  check("消息保留原始 Markdown 正文", msgs.messages.some((m) => m.content.includes("**你好**")));
  const search = await (await call(`/api/messages?channel_id=${channel.id}&q=页面`, { cookie: adminCookie })).json();
  check("搜索内容", search.messages.length === 1);
}

// ---------- 5. 图片存储策略 ----------
{
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1z8AAAAASUVORK5CYII=", "base64");

  // 默认 disabled：带图片消息仍 200，但附件被忽略
  const rDisabled = await signedPost(channel.slug, { userId: "u_img", content: "默认不存图", attachments: [{ filename: "a.png", contentType: "image/png", base64: png.toString("base64") }] });
  const jDisabled = await rDisabled.json();
  check("默认策略 disabled：消息 200 且 attachments=0", rDisabled.status === 200 && jDisabled.attachments === 0 && jDisabled.storage === "storage disabled", JSON.stringify(jDisabled));

  // 开启 r2 策略
  const patch = await call(`/api/channels?id=${channel.id}`, { method: "PATCH", cookie: adminCookie, body: { storageType: "r2", storageConfig: { r2Prefix: "inbox" } } });
  const pj = await patch.json();
  check("通道切换 storageType=r2", patch.status === 200 && pj.channel.storageType === "r2");

  const r = await signedPost(channel.slug, {
    userId: "u_img",
    content: "# 带图反馈\n\n![截图](att)",
    attachments: [{ filename: "shot.png", contentType: "image/png", base64: png.toString("base64") }],
  });
  const j = await r.json();
  check("r2 策略带 base64 附件 -> 200 且 attachments=1", r.status === 200 && j.attachments === 1, JSON.stringify(j));
  const msgs = await (await call(`/api/messages?channel_id=${channel.id}&user_id=u_img`, { cookie: adminCookie })).json();
  const m = msgs.messages.find((x) => x.content.includes("带图反馈"));
  check("消息含附件元数据(provider=r2)", m && m.attachments.length === 1 && m.attachments[0].content_type === "image/png" && m.attachments[0].provider === "r2" && m.attachments[0].size === png.length, JSON.stringify(m?.attachments));
  const a = await call(`/api/attachments/${m.attachments[0].id}`, { cookie: adminCookie });
  check("附件下载返回 image/png", a.status === 200 && a.headers.get("content-type") === "image/png");
  const bytes = new Uint8Array(await a.arrayBuffer());
  check("附件内容一致", bytes.length === png.length);
  const aNoAuth = await call(`/api/attachments/${m.attachments[0].id}`);
  check("附件下载需要登录", aNoAuth.status === 401);

  // dataUrl 方式 + /api/files/<key> 访问
  const r2 = await signedPost(channel.slug, { userId: "u_img", content: "dataUrl 图片", image: "data:image/png;base64," + png.toString("base64") });
  check("image dataUrl 方式附件 -> 200", r2.status === 200 && (await r2.json()).attachments === 1);
  const key = [...env._store.keys()][0];
  const f = await call(`/api/files/${encodeURIComponent(key)}`, { cookie: viewerCookie });
  check("R2 文件可通过 /api/files/<key> 读取", f.status === 200 && (await f.arrayBuffer()).byteLength === png.length);

  // 纯文本
  const r3 = await call(`/hooks/${channel.slug}`, { method: "POST", body: "纯文本消息，不是 JSON", headers: { "content-type": "text/plain", "x-webhook-token": channel.secret } });
  check("text/plain 纯文本 -> 200", r3.status === 200);

  // custom 策略：换成一个内联 fetch 模拟图床（用 globalThis.fetch 拦截）
  await call(`/api/channels?id=${channel.id}`, { method: "PATCH", cookie: adminCookie, body: { storageType: "custom", storageConfig: { customUrl: "https://img.example.test/upload" } } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).startsWith("https://img.example.test/upload")) {
      const fd = opts?.body;
      const hasFile = fd && typeof fd.get === "function" && !!fd.get("file");
      return new Response(JSON.stringify({ ok: true, data: { url: "https://cdn.example.test/x.png" }, hasFile }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return realFetch(url, opts);
  };
  try {
    const rc = await signedPost(channel.slug, { userId: "u_custom", content: "自建图床", attachments: [{ filename: "c.png", contentType: "image/png", base64: png.toString("base64") }] });
    check("custom 策略上传 -> 200 attachments=1", rc.status === 200 && (await rc.json()).attachments === 1);
    const cm = await (await call(`/api/messages?channel_id=${channel.id}&user_id=u_custom`, { cookie: adminCookie })).json();
    const att = cm.messages[0].attachments[0];
    check("custom 附件保存为外链 URL", att && att.provider === "custom" && att.url === "https://cdn.example.test/x.png", JSON.stringify(att));
    const dl = await call(`/api/attachments/${att.id}`, { cookie: adminCookie });
    check("外链附件 /api/attachments 302 跳转", dl.status === 302 && dl.headers.get("location") === "https://cdn.example.test/x.png", dl.status + " " + dl.headers.get("location"));
  } finally {
    globalThis.fetch = realFetch;
  }

  // 切回 disabled
  const off = await call(`/api/channels?id=${channel.id}`, { method: "PATCH", cookie: adminCookie, body: { storageType: "disabled" } });
  check("通道可切回 disabled", (await off.json()).channel.storageType === "disabled");
}

// ---------- 6. 已读/删除/权限 ----------
{
  const msgs = await (await call(`/api/messages?channel_id=${channel.id}&user_id=u_2`, { cookie: adminCookie })).json();
  const id = msgs.messages[0].id;
  const vr = await call(`/api/messages/${id}/read`, { method: "POST", cookie: viewerCookie });
  check("viewer 不能标记已读 -> 403", vr.status === 403);
  const ar = await call(`/api/messages/${id}/read`, { method: "POST", cookie: adminCookie });
  check("admin 标记已读 -> 200", ar.status === 200);
  const after = await (await call(`/api/messages?channel_id=${channel.id}&user_id=u_2`, { cookie: viewerCookie })).json();
  check("viewer 能看到已读状态", after.messages[0].isRead === true);
  const del = await call(`/api/messages/${id}/delete`, { method: "POST", cookie: adminCookie });
  check("admin 删除消息 -> 200", del.status === 200);
}

// ---------- 7. 密钥轮换、通道更新、删除 ----------
{
  const rot = await call(`/api/channels/${channel2.id}/rotate-secret`, { method: "POST", cookie: adminCookie });
  const rotJ = await rot.json();
  check("轮换密钥返回新 secret", rot.status === 200 && rotJ.secret && rotJ.secret !== channel2.secret);
  const upd = await call(`/api/channels?id=${channel2.id}`, { method: "PATCH", cookie: adminCookie, body: { name: "改名后的通道", forwardTelegram: true } });
  const updJ = await upd.json();
  check("更新通道名称/转发开关", upd.status === 200 && updJ.channel.name === "改名后的通道" && updJ.channel.forwardTelegram === true);
  const del = await call(`/api/channels?id=${channel2.id}`, { method: "DELETE", cookie: adminCookie });
  check("删除通道 -> 200", del.status === 200);
}

// ---------- 8. 多用户账号 + 细粒度权限 ----------
let editorCookie = "";
{
  // admin 创建 editor 账号
  const c1 = await call("/api/users", { method: "POST", cookie: adminCookie, body: { username: "editor1", password: "editor-pass-1", role: "editor", displayName: "编辑" } });
  check("admin 创建 editor 账号 -> 201", c1.status === 201, JSON.stringify(await c1.clone().json()));
  const c2 = await call("/api/users", { method: "POST", cookie: adminCookie, body: { username: "editor1", password: "editor-pass-1", role: "editor" } });
  check("重复用户名 -> 409", c2.status === 409);
  const c3 = await call("/api/users", { method: "POST", cookie: adminCookie, body: { username: "shortpw", password: "123", role: "viewer" } });
  check("弱密码 -> 400", c3.status === 400);
  const c4 = await call("/api/users", { method: "POST", cookie: viewerCookie, body: { username: "hacker", password: "hacker-pass-1", role: "admin" } });
  check("viewer 不能创建账号 -> 403", c4.status === 403);

  // editor 登录
  const le = await call("/api/login", { method: "POST", body: { username: "editor1", password: "editor-pass-1" } });
  editorCookie = cookieOf(le);
  const ej = await le.clone().json();
  check("editor 登录且权限=read/write/channels", ej.role === "editor" && ej.permissions.includes("messages.write") && ej.permissions.includes("channels.manage") && !ej.permissions.includes("users.manage"));

  // editor 能新建通道，但不能管用户
  const ce = await call("/api/channels", { method: "POST", cookie: editorCookie, body: { name: "编辑建的通道" } });
  check("editor 可以建通道 -> 201", ce.status === 201);
  const ue = await call("/api/users", { cookie: editorCookie });
  check("editor 不能访问用户管理 -> 403", ue.status === 403);

  // custom 角色：只给 messages.read
  const cc = await call("/api/users", { method: "POST", cookie: adminCookie, body: { username: "reader1", password: "reader-pass-1", role: "custom", permissions: ["messages.read"] } });
  check("创建 custom 账号 -> 201", cc.status === 201);
  const lr = await call("/api/login", { method: "POST", body: { username: "reader1", password: "reader-pass-1" } });
  const readerCookie = cookieOf(lr);
  const readerMe = await (await call("/api/me", { cookie: readerCookie })).json();
  check("custom 账号权限只有 messages.read", JSON.stringify(readerMe.permissions) === JSON.stringify(["messages.read"]));
  const rr = await call("/api/messages?channel_id=" + channel.id, { cookie: readerCookie });
  check("custom 账号可以看消息", rr.status === 200);
  const rw = await call(`/api/messages/1/read`, { method: "POST", cookie: readerCookie });
  check("custom 账号不能写消息 -> 403", rw.status === 403);

  // 升级该用户为 editor（改 role）
  const up = await call("/api/users?username=reader1", { method: "PATCH", cookie: adminCookie, body: { role: "editor" } });
  check("admin 修改用户角色 -> 200", up.status === 200);
  const lr2 = await call("/api/login", { method: "POST", body: { username: "reader1", password: "reader-pass-1" } });
  const readerCookie2 = cookieOf(lr2);
  const readerMe2 = await (await call("/api/me", { cookie: readerCookie2 })).json();
  check("改角色后权限随之变化", readerMe2.permissions.includes("channels.manage") && readerMe2.permissions.includes("messages.write"));

  // 禁用用户 → 登录被拒 + 旧会话失效
  const dis = await call("/api/users?username=reader1", { method: "PATCH", cookie: adminCookie, body: { disabled: true } });
  check("admin 禁用用户 -> 200", dis.status === 200);
  const lr3 = await call("/api/login", { method: "POST", body: { username: "reader1", password: "reader-pass-1" } });
  check("被禁用用户登录 -> 403", lr3.status === 403);
  const oldSession = await call("/api/me", { cookie: readerCookie2 });
  check("被禁用用户旧会话失效 -> 401", oldSession.status === 401);

  // 改密码 → 旧会话失效，新密码可登录
  const chpw = await call("/api/users?username=editor1", { method: "PATCH", cookie: adminCookie, body: { password: "editor-new-pass-2" } });
  check("admin 重置密码 -> 200", chpw.status === 200);
  const oldEd = await call("/api/me", { cookie: editorCookie });
  check("改密码后旧会话失效 -> 401", oldEd.status === 401);
  const le2 = await call("/api/login", { method: "POST", body: { username: "editor1", password: "editor-new-pass-2" } });
  check("新密码可登录", le2.status === 200);

  // 不能删除/降级自己
  const selfDel = await call("/api/users?username=admin", { method: "DELETE", cookie: adminCookie });
  check("admin 不能删除自己 -> 400", selfDel.status === 400, await selfDel.text());
  const selfDis = await call("/api/users?username=admin", { method: "PATCH", cookie: adminCookie, body: { disabled: true } });
  check("admin 不能禁用自己 -> 400", selfDis.status === 400);
  const selfDown = await call("/api/users?username=admin", { method: "PATCH", cookie: adminCookie, body: { role: "viewer" } });
  check("admin 不能降级自己 -> 400", selfDown.status === 400);

  // 用户列表同时列出环境变量账号
  const list = await (await call("/api/users", { cookie: adminCookie })).json();
  check("用户列表含 D1 与环境变量账号", list.users.some((u) => u.username === "editor1") && list.users.some((u) => u.username === "viewer" && u.fromEnv) && list.users.some((u) => u.username === "admin"));
  check("用户列表返回角色与权限全集", Array.isArray(list.roles) && list.allPermissions.includes("users.manage"));

  // 删除用户
  const del = await call("/api/users?username=editor1", { method: "DELETE", cookie: adminCookie });
  check("admin 删除用户 -> 200", del.status === 200);
  const lr4 = await call("/api/login", { method: "POST", body: { username: "editor1", password: "editor-new-pass-2" } });
  check("删除后无法登录 -> 401", lr4.status === 401);
}

// ---------- 9. 审计 + 页面 ----------
{
  const au = await (await call("/api/audit", { cookie: adminCookie })).json();
  check("审计日志记录了用户管理操作", au.logs.some((l) => l.action === "user.create") && au.logs.some((l) => l.action === "user.delete"));
  const auV = await (await call("/api/audit", { cookie: viewerCookie })).json();
  check("viewer 看不到审计日志", auV.logs.length === 0);
  const page = await call("/");
  check("GET / 返回控制台页面", page.status === 200 && (page.headers.get("content-type") || "").includes("text/html"));
}

console.log(failures ? `\n${failures} 项失败` : "\n全部通过 ✅");
process.exit(failures ? 1 : 0);
