// 真实浏览器 UI 冒烟测试（可选，需要 puppeteer-core + chromium）
// 用法：
//   npm i puppeteer-core
//   BASE_URL=https://webhook-inbox.<sub>.workers.dev ADMIN_USERNAME=admin ADMIN_PASSWORD='...' \
//     CHROME_PATH=/usr/bin/chromium SHOT_DIR=/data/workspace/wi-uitest/shots \
//     node scripts/ui-check.mjs
// 会创建：通道 UI测试站点(slug=uitest)、AI 提供商 UI测试提供商、若干消息；结束时自动清理。
import puppeteer from "puppeteer-core";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const BASE = (process.env.BASE_URL || "").replace(/\/+$/, "");
const USER = process.env.ADMIN_USERNAME || "admin";
const PASS = process.env.ADMIN_PASSWORD || "";
const CHROME = process.env.CHROME_PATH || "/usr/bin/chromium";
const SHOT_DIR = process.env.SHOT_DIR || "";
if (!BASE || !PASS) { console.error("请设置 BASE_URL 与 ADMIN_PASSWORD"); process.exit(1); }
if (SHOT_DIR) fs.mkdirSync(SHOT_DIR, { recursive: true });

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1z8AAAAASUVORK5CYII=";
fs.writeFileSync("/tmp/wi-small.png", Buffer.from(PNG_B64, "base64"));
fs.writeFileSync("/tmp/wi-big.png", Buffer.alloc(3 * 1024 * 1024 + 2048, 1));

let failures = 0;
const check = (name, cond, extra = "") => {
  console.log((cond ? "PASS" : "FAIL") + " " + name + (cond ? "" : " " + extra));
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => {
  if (!SHOT_DIR) return;
  await page.screenshot({ path: path.join(SHOT_DIR, name + ".png") });
};

function signedHeaders(secret, body) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = "sha256=" + crypto.createHmac("sha256", secret).update(ts + "." + body).digest("hex");
  return { ts, sig };
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--window-size=1440,1000"],
  defaultViewport: { width: 1440, height: 1000 },
});

const page = await browser.newPage();
const dialogs = [];
const pageErrors = [];
page.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept(); });
page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) pageErrors.push("console: " + m.text()); });

let channelId = "", providerId = "";

try {
  // ---------- 登录 ----------
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector("#loginBtn");
  check("未登录显示登录页", await page.$("#loginView") !== null && (await page.evaluate(() => getComputedStyle(document.querySelector("#loginView")).display)) !== "none");
  await page.type("#loginUser", USER);
  await page.type("#loginPass", PASS);
  await page.click("#loginBtn");
  await page.waitForSelector("#appView.show", { timeout: 15000 });
  check("登录后进入控制台", true);
  check("侧边栏底部有设置按钮", await page.$("#settingsBtn") !== null);
  check("顶栏有主题切换按钮", (await page.$eval("#themeBtn", (e) => e.textContent)).includes("跟随系统"));

  // ---------- 外观切换：跟随系统 → 日间 → 深夜 → 跟随系统 ----------
  const themeState = () => page.evaluate(() => ({
    mode: document.documentElement.dataset.themeMode,
    theme: document.documentElement.dataset.theme,
    btn: document.querySelector("#themeBtn").textContent,
    bg: getComputedStyle(document.body).backgroundColor,
  }));
  const t0 = await themeState();
  check("默认跟随系统（浅色）", t0.mode === "system" && t0.theme === "light", JSON.stringify(t0));
  await page.click("#themeBtn"); await sleep(100);
  const t1 = await themeState();
  check("点击 → 日间模式", t1.mode === "light" && t1.theme === "light" && t1.btn.includes("日间模式"), JSON.stringify(t1));
  await page.click("#themeBtn"); await sleep(100);
  const t2 = await themeState();
  check("再点 → 深夜模式且背景变深", t2.mode === "dark" && t2.theme === "dark" && t2.btn.includes("深夜模式") && t2.bg === "rgb(11, 15, 22)", JSON.stringify(t2));
  await shot(page, "dark-inbox");
  await page.click("#themeBtn"); await sleep(100);
  const t3 = await themeState();
  check("再点 → 回到跟随系统", t3.mode === "system" && t3.theme === "light" && t3.btn.includes("跟随系统"), JSON.stringify(t3));

  // ---------- 侧边栏分割线与收起 ----------
  const side = await page.evaluate(() => {
    const s = document.querySelector("#sidebar");
    const cs = getComputedStyle(s);
    return { borderRightWidth: cs.borderRightWidth, borderRightStyle: cs.borderRightStyle, width: s.offsetWidth };
  });
  check("侧边栏与正文有分割线（border-right 1px）", side.borderRightWidth === "1px" && side.borderRightStyle === "solid" && side.width > 200, JSON.stringify(side));
  await page.click("#sidebarToggle"); await sleep(150);
  const collapsed = await page.evaluate(() => ({
    cls: document.querySelector("#appView").classList.contains("sidebar-collapsed"),
    sideW: document.querySelector("#sidebar").offsetWidth,
    mainBorder: getComputedStyle(document.querySelector(".main")).borderLeftWidth,
  }));
  check("点击收起：侧边栏宽度 0 且正文左侧有分割线", collapsed.cls && collapsed.sideW === 0 && collapsed.mainBorder === "1px", JSON.stringify(collapsed));
  await shot(page, "sidebar-collapsed");
  await page.click("#sidebarToggle"); await sleep(150);
  const expanded = await page.evaluate(() => ({ cls: document.querySelector("#appView").classList.contains("sidebar-collapsed"), sideW: document.querySelector("#sidebar").offsetWidth }));
  check("再点展开侧边栏", !expanded.cls && expanded.sideW > 200, JSON.stringify(expanded));

  // ---------- 设置弹窗 ----------
  await page.click("#settingsBtn");
  await page.waitForSelector("#settingsModal", { visible: true });
  await page.waitForSelector("#themeSeg button", { timeout: 10000 });
  const settings = await page.evaluate(() => ({
    text: document.querySelector("#settingsBody").innerText,
    themeBtns: [...document.querySelectorAll("#themeSeg button")].map((b) => b.textContent),
    active: document.querySelector("#themeSeg button.active")?.textContent,
  }));
  check("设置弹窗有三个外观选项", settings.themeBtns.length === 3 && settings.active.includes("跟随系统") && settings.themeBtns.some((t) => t.includes("日间")) && settings.themeBtns.some((t) => t.includes("深夜")));
  check("设置弹窗包含 AI 提供商与账号区块", settings.text.includes("AI 提供商") && settings.text.includes("账号") && settings.text.includes("当前账号：admin"));
  await page.waitForFunction(() => document.querySelector("#settingsUsers .user-table"), { timeout: 10000 });
  const settingsAdmin = await page.evaluate(() => ({
    hasUsersSection: !!document.querySelector("#settingsUsers .user-table"),
    hasTabUsers: !!document.querySelector("#tab-users"),
    text: document.querySelector("#settingsBody").innerText,
  }));
  check("「账号与权限」在设置弹窗内，且不再有独立标签页", settingsAdmin.hasUsersSection && !settingsAdmin.hasTabUsers && settingsAdmin.text.includes("账号与权限"));
  check("设置弹窗里能看到 admin/viewer 账号", settingsAdmin.text.includes("admin") && settingsAdmin.text.includes("viewer") && settingsAdmin.text.includes("环境变量"));
  check("顶栏标签栏不再有「对话」「账号与权限」", await page.evaluate(() => {
    const tabs = [...document.querySelectorAll(".tabs .tab[data-tab]")].map((t) => t.textContent);
    return !tabs.includes("对话") && !tabs.includes("账号与权限") && tabs.includes("消息") && tabs.includes("接入 / 代码") && tabs.includes("审计日志");
  }));
  check("侧边栏有「AI 对话」入口", await page.evaluate(() => {
    const n = document.querySelector("#navChat");
    return !!n && n.innerText.includes("AI 对话") && !n.classList.contains("hidden");
  }));
  // 在设置里切换主题
  await page.evaluate(() => { [...document.querySelectorAll("#themeSeg button")].find((b) => b.dataset.themeMode === "dark").click(); });
  await sleep(100);
  check("设置里切到深夜模式生效", (await page.evaluate(() => document.documentElement.dataset.theme)) === "dark");
  await shot(page, "settings-dark");
  // 添加 AI 提供商
  await page.evaluate(() => {
    const set = (sel, v) => { const el = document.querySelector(sel); el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); };
    set("#pvName", "UI测试提供商");
    set("#pvBaseUrl", "https://mock-ai.invalid/v1");
    set("#pvApiKey", "sk-ui-test-1234");
    set("#pvModels", "mock-model-1\nmock-model-2");
  });
  await page.click("#pvSave");
  await page.waitForFunction(() => document.querySelector("#providerList")?.innerText.includes("UI测试提供商"), { timeout: 10000 });
  const provText = await page.$eval("#providerList", (e) => e.innerText);
  check("设置里新增提供商成功并脱敏显示密钥", provText.includes("UI测试提供商") && provText.includes("…1234") && provText.includes("mock-model-1"));
  check("设置页不显示 API Key 明文", !provText.includes("sk-ui-test-1234"));
  // 点击「测试」：错误信息不能撑破设置卡片（自动换行 + 内部滚动）
  await page.click("[data-test-provider]");
  await page.waitForFunction(() => {
    const o = document.querySelector("#pvTestResult");
    return o && !o.classList.contains("hidden") && o.textContent && !o.textContent.includes("测试中");
  }, { timeout: 30000 });
  const overflow = await page.evaluate(() => {
    const card = document.querySelector(".settings-card");
    const out = document.querySelector("#pvTestResult");
    const cardRect = card.getBoundingClientRect();
    const outRect = out.getBoundingClientRect();
    return {
      outInside: outRect.left >= cardRect.left - 1 && outRect.right <= cardRect.right + 1,
      cardNoHScroll: card.scrollWidth <= card.clientWidth + 1,
      outNoHScroll: out.scrollWidth <= out.clientWidth + 1,
      text: out.textContent.slice(0, 120),
      whiteSpace: getComputedStyle(out).whiteSpace,
    };
  });
  check("测试连接的错误信息不突破设置卡片（无横向溢出）", overflow.outInside && overflow.cardNoHScroll && overflow.outNoHScroll, JSON.stringify(overflow));
  check("测试结果文本被截短且可读", overflow.text.startsWith("测试失败：HTTP ") && overflow.text.length <= 220, overflow.text);
  await shot(page, "settings-test-result");
  await page.click("#settingsClose");
  await sleep(100);
  // 切回跟随系统（浅色）
  await page.evaluate(() => { setTheme("system"); });

  // ---------- 创建通道并投递一条 Markdown 消息 ----------
  const chRes = await page.evaluate(async () => {
    const r = await fetch("/api/channels", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "UI测试站点", slug: "uitest" }) });
    return r.json();
  });
  channelId = chRes.channel.id;
  const secret = chRes.channel.secret;
  {
    const body = JSON.stringify({ userId: "u_ui", content: "**你好**，这是来自 UI 测试的消息\n\n- 第一条\n- 第二条", contentType: "text/markdown" });
    const { ts, sig } = signedHeaders(secret, body);
    const r = await fetch(`${BASE}/hooks/uitest`, { method: "POST", headers: { "content-type": "application/json", "x-webhook-timestamp": String(ts), "x-webhook-signature": sig, "x-delivery-id": "ui-test-" + ts }, body });
    check("Node 直连投递签名 Webhook 成功", r.status === 200 && (await r.json()).ok === true);
  }
  {
    const body = JSON.stringify({ userId: "u_ui", content: "第二条：同一用户的补充消息", contentType: "text/markdown" });
    const { ts, sig } = signedHeaders(secret, body);
    await fetch(`${BASE}/hooks/uitest`, { method: "POST", headers: { "content-type": "application/json", "x-webhook-timestamp": String(ts), "x-webhook-signature": sig, "x-delivery-id": "ui-test-2-" + ts }, body });
  }

  await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector("#appView.show");
  await page.waitForFunction(() => document.querySelector("#channelList")?.innerText.includes("UI测试站点"), { timeout: 10000 });
  check("刷新后侧边栏出现新通道", (await page.$eval("#channelList", (e) => e.innerText)).includes("UI测试站点"));
  await page.evaluate(() => { [...document.querySelectorAll("#channelList .channel-item")].find((n) => n.innerText.includes("UI测试站点")).click(); });
  await page.waitForSelector("#msgList .msg", { timeout: 10000 });
  const inbox = await page.evaluate(() => ({
    msgCount: document.querySelectorAll("#msgList .msg").length,
    hasStrong: !!document.querySelector("#msgList .md strong"),
    strongText: document.querySelector("#msgList .md strong")?.textContent,
    hasList: document.querySelectorAll("#msgList .md ul li").length,
    userRows: [...document.querySelectorAll("#userList .userrow")].map((n) => n.innerText.replace(/\s+/g, " ")),
    kpiTotal: document.querySelector("#kpiTotal").textContent,
    kpiUsers: document.querySelector("#kpiUsers").textContent,
  }));
  check("消息列表显示 2 条消息", inbox.msgCount === 2, JSON.stringify(inbox));
  check("Markdown 渲染为 <strong>/<ul>", inbox.hasStrong && inbox.strongText === "你好" && inbox.hasList === 2);
  check("用户聚合显示 u_ui 2 条", inbox.kpiTotal === "2" && inbox.kpiUsers === "1" && inbox.userRows.some((r) => r.includes("u_ui") && r.includes("2 条")), JSON.stringify(inbox.userRows));
  // 点击用户过滤
  await page.evaluate(() => { [...document.querySelectorAll("#userList .userrow")].find((n) => n.innerText.includes("u_ui")).click(); });
  await sleep(300);
  check("点击用户后仍显示该用户的 2 条消息", (await page.evaluate(() => document.querySelectorAll("#msgList .msg").length)) === 2);
  await shot(page, "inbox-light");

  // ---------- 接入 / 代码页 ----------
  await page.click('.tabs .tab[data-tab="setup"]');
  await page.waitForSelector("#chStorageType");
  const setup = await page.evaluate(() => ({
    storageType: document.querySelector("#chStorageType").value,
    storageText: document.querySelector("#tab-setup").innerText,
    code: document.querySelector("#codeBox")?.textContent || "",
  }));
  check("接入页默认图片存储为 disabled（不启用）", setup.storageType === "disabled");
  check("存储策略预设齐全", ["Cloudflare R2", "Telegram", "HuggingFace", "自建图床"].every((x) => setup.storageText.includes(x)));
  check("生成的 Node.js 发送端代码含该通道地址与密钥", setup.code.includes("/hooks/uitest") && setup.code.includes(secret) && setup.code.includes("X-Webhook-Signature"));
  await page.evaluate(() => { [...document.querySelectorAll("#langTabs .tab")].find((t) => t.dataset.lang === "python").click(); });
  await sleep(100);
  check("切换到 Python 代码模板", (await page.$eval("#codeBox", (e) => e.textContent)).includes("import hashlib, hmac, json, time, uuid, requests"));

  // ---------- 对话页（入口在侧边栏） ----------
  await page.click("#navChat");
  await page.waitForSelector("#tab-chat:not(.hidden)");
  await page.waitForFunction(() => document.querySelectorAll("#chatChannels input[data-channel]").length > 0, { timeout: 10000 });
  // 线上可能已有其他通道：只勾选本次测试的通道
  await page.evaluate((cid) => {
    document.querySelectorAll("#chatChannels input[data-channel]").forEach((cb) => {
      if (cb.dataset.channel !== cid && cb.checked) cb.click();
    });
  }, channelId);
  await page.waitForFunction(() => document.querySelector("#ctxHint")?.textContent.includes("2 条"), { timeout: 10000 });
  // 选择本次测试的提供商与模型（线上可能已有其他提供商）
  await page.click("#providerBtn");
  await page.waitForSelector("#providerMenu [data-pid]", { timeout: 5000 });
  await page.evaluate(() => { [...document.querySelectorAll("#providerMenu .menu-item")].find((n) => n.innerText.includes("UI测试提供商")).click(); });
  await sleep(100);
  await page.click("#modelBtn");
  await page.waitForSelector("#modelMenu [data-model]", { timeout: 5000 });
  await page.evaluate(() => { [...document.querySelectorAll("#modelMenu .menu-item")].find((n) => n.dataset.model === "mock-model-1").click(); });
  await sleep(100);
  const chatInit = await page.evaluate((cid) => ({
    tabs: ["#summarizeBtn", "#clearConvBtn", "#newConvBtn", "#newConvBtn2", "#plusBtn", "#providerBtn", "#modelBtn", "#sendBtn"].map((s) => !!document.querySelector(s)),
    providerBtn: document.querySelector("#providerBtn").textContent,
    modelBtn: document.querySelector("#modelBtn").textContent,
    chips: [...document.querySelectorAll("#chatChannels input[data-channel]")].map((i) => ({ id: i.dataset.channel, checked: i.checked })),
    ctxHint: document.querySelector("#ctxHint").textContent,
    convList: document.querySelector("#convList").innerText,
  }), channelId);
  check("对话页按钮齐全", chatInit.tabs.every(Boolean), JSON.stringify(chatInit.tabs));
  check("选中 UI测试提供商 / mock-model-1", chatInit.providerBtn.includes("UI测试提供商") && chatInit.modelBtn.includes("mock-model-1"), JSON.stringify(chatInit));
  check("仅勾选测试通道时提示 2 条消息", chatInit.chips.filter((c) => c.checked).length === 1 && chatInit.chips.find((c) => c.id === channelId)?.checked && chatInit.ctxHint.includes("2 条"), JSON.stringify(chatInit.chips));
  await shot(page, "chat-empty");

  // 取消勾选通道 → 提示 0 条
  await page.click(`#chatChannels input[data-channel="${channelId}"]`);
  await page.waitForFunction(() => document.querySelector("#ctxHint")?.textContent.includes("0 条"), { timeout: 10000 });
  check("取消勾选通道后可见消息变为 0 条", true);
  await page.click(`#chatChannels input[data-channel="${channelId}"]`);
  await page.waitForFunction(() => document.querySelector("#ctxHint")?.textContent.includes("2 条"), { timeout: 10000 });

  // + 弹出层与参数
  await page.click("#plusBtn");
  const plus = await page.evaluate(() => ({
    visible: !document.querySelector("#plusPopover").classList.contains("hidden"),
    ctx: document.querySelector("#setCtx").value,
    hist: document.querySelector("#setHistory").value,
    max: document.querySelector("#setMaxTokens").value,
  }));
  check("点击 + 打开弹出层，默认参数 50/20/1024", plus.visible && plus.ctx === "50" && plus.hist === "20" && plus.max === "1024", JSON.stringify(plus));
  await page.evaluate(() => {
    document.querySelector("#setCtx").value = "5";
    document.querySelector("#setHistory").value = "3";
    document.querySelector("#setMaxTokens").value = "333";
    document.querySelector("#setThinking").click();
  });
  await page.click("#plusDone");
  await sleep(200);
  const savedSettings = await page.evaluate(() => JSON.parse(localStorage.getItem("wi_ai_settings") || "{}"));
  check("参数保存到 localStorage", savedSettings.contextMessages === 5 && savedSettings.historyMessages === 3 && savedSettings.maxTokens === 333 && savedSettings.thinking === true, JSON.stringify(savedSettings));

  // 上传小图
  const fileInput = await page.$("#chatFileInput");
  await fileInput.uploadFile("/tmp/wi-small.png");
  await page.waitForSelector(".chat-att", { timeout: 10000 });
  check("小图上传成功并显示预览", (await page.$$eval(".chat-att", (n) => n.length)) === 1);
  // 上传超大图 → 被拒绝
  const beforeDialogs = dialogs.length;
  await (await page.$("#chatFileInput")).uploadFile("/tmp/wi-big.png");
  await sleep(900);
  check("超过 3MB 的截图被拒绝并提示", dialogs.length > beforeDialogs && dialogs[dialogs.length - 1].includes("文件过大"), JSON.stringify(dialogs.slice(-2)));
  check("超大图没有加入附件列表", (await page.$$eval(".chat-att", (n) => n.length)) === 1);

  // ---------- 模拟流式对话（拦截 /api/ai/chat）----------
  await page.evaluate(() => {
    window.__realFetch = window.fetch;
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url === "/api/ai/chat") {
        const enc = new TextEncoder();
        const chunks = [
          'event: meta\ndata: {"conversationId":"cv_fake_ui","userMessageId":901,"assistantMessageId":902,"contextCount":2}\n\n',
          'event: delta\ndata: {"reasoning":"先读一下消息"}\n\n',
          'event: delta\ndata: {"text":"**结论**："}\n\n',
          'event: delta\ndata: {"reasoning":"，再给答案"}\n\n',
          'event: delta\ndata: {"text":"UI 测试通过"}\n\n',
          'event: done\ndata: {"conversationId":"cv_fake_ui","assistantMessageId":902,"content":"**结论**：UI 测试通过","reasoning":"先读一下消息，再给答案","usage":{"total_tokens":10}}\n\n',
        ];
        const stream = new ReadableStream({
          async start(controller) {
            for (const c of chunks) {
              controller.enqueue(enc.encode(c));
              await new Promise((r) => setTimeout(r, 200));
            }
            controller.close();
          },
        });
        return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
      }
      return window.__realFetch(input, init);
    };
  });

  await page.type("#chatInput", "请帮我看看这些反馈");
  await page.click("#sendBtn");
  // 流式过程中：思考过程展开
  await page.waitForFunction(() => {
    const d = document.querySelector(".chat-msg.assistant details.thinking");
    return d && d.hasAttribute("open");
  }, { timeout: 5000 });
  check("流式回答过程中思考过程默认展开", true);
  // 等流式结束：思考过程收起 + 内容渲染
  await page.waitForFunction(() => {
    const d = document.querySelector(".chat-msg.assistant details.thinking");
    const c = document.querySelector(".chat-msg.assistant .chat-content");
    return d && !d.hasAttribute("open") && c && c.innerText.includes("UI 测试通过");
  }, { timeout: 8000 });
  const chatDone = await page.evaluate(() => ({
    assistantCount: document.querySelectorAll(".chat-msg.assistant").length,
    userText: document.querySelector(".chat-msg.user .chat-bubble")?.innerText || "",
    hasStrong: !!document.querySelector(".chat-msg.assistant .chat-content strong"),
    thinkingOpen: document.querySelector(".chat-msg.assistant details.thinking")?.hasAttribute("open"),
    thinkingText: document.querySelector(".chat-msg.assistant details.thinking pre")?.textContent,
    inputCleared: document.querySelector("#chatInput").value === "",
    attachmentsCleared: document.querySelectorAll(".chat-att").length === 0,
    usage: document.querySelector(".chat-usage")?.textContent || "",
  }));
  check("用户消息显示在对话里", chatDone.userText.includes("请帮我看看这些反馈"));
  check("AI 回答 Markdown 渲染 + 思考过程回答结束后收起", chatDone.hasStrong && chatDone.thinkingOpen === false && chatDone.thinkingText === "先读一下消息，再给答案", JSON.stringify(chatDone));
  check("发送后清空输入框与附件列表", chatDone.inputCleared && chatDone.attachmentsCleared);
  check("显示 token 用量", chatDone.usage.includes("10"));
  await shot(page, "chat-done");

  // 提供商 / 模型菜单
  await page.click("#providerBtn");
  check("提供商菜单列出 UI测试提供商", (await page.$eval("#providerMenu", (e) => e.innerText)).includes("UI测试提供商"));
  await page.click("#providerBtn");
  await page.click("#modelBtn");
  const modelMenu = await page.$eval("#modelMenu", (e) => e.innerText);
  check("模型菜单列出两个模型", modelMenu.includes("mock-model-1") && modelMenu.includes("mock-model-2"), modelMenu);
  await page.evaluate(() => { [...document.querySelectorAll("#modelMenu .menu-item")].find((n) => n.dataset.model === "mock-model-2").click(); });
  await sleep(100);
  check("切换模型后右下角按钮更新", (await page.$eval("#modelBtn", (e) => e.textContent)).includes("mock-model-2"));

  // 新开对话
  await page.click("#newConvBtn2");
  await sleep(150);
  check("新开对话后消息区清空", (await page.$$eval("#chatMessages .chat-msg", (n) => n.length)) === 0);

  // 总结按钮
  await page.click("#summarizeBtn");
  await page.waitForFunction(() => {
    const u = document.querySelector(".chat-msg.user .chat-bubble");
    const d = document.querySelector(".chat-msg.assistant details.thinking");
    return u && u.innerText.includes("请总结当前 AI 可见通道的 Webhook 消息") && d && !d.hasAttribute("open");
  }, { timeout: 8000 });
  check("「总结」发送总结指令并得到回答", true);

  // 清空对话：先建一个真实会话，把它设为当前会话，发送（模拟流式）后点「清空对话」
  await page.click("#newConvBtn2");
  await sleep(150);
  const realConv = await page.evaluate(async () => {
    const r = await fetch("/api/ai/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "UI测试对话", providerId: "", model: "", channelIds: [], settings: {} }) });
    return r.json();
  });
  const realConvId = realConv.conversation.id;
  await page.evaluate((id) => { state.ai.conversationId = id; }, realConvId);
  await page.type("#chatInput", "测试清空");
  await page.click("#sendBtn");
  await page.waitForFunction(() => {
    const a = document.querySelectorAll(".chat-msg.assistant");
    return a.length === 1 && document.querySelector(".chat-msg.assistant .chat-usage") && !document.querySelector(".chat-msg.assistant details.thinking")?.hasAttribute("open") && !document.querySelector("#sendBtn").disabled;
  }, { timeout: 8000 });
  const beforeClear = await page.$$eval("#chatMessages .chat-msg", (n) => n.length);
  await page.evaluate((id) => { state.ai.conversationId = id; }, realConvId);
  let clearOk = true;
  try { await page.click("#clearConvBtn"); } catch (e) { clearOk = false; }
  await page.waitForFunction(() => document.querySelectorAll("#chatMessages .chat-msg").length === 0, { timeout: 8000 }).catch(() => {});
  const afterClear = await page.$$eval("#chatMessages .chat-msg", (n) => n.length);
  check("「清空对话」清空消息区", clearOk && beforeClear === 2 && afterClear === 0 && dialogs.every((d) => !d.includes("failed")), `${beforeClear} -> ${afterClear}`);

  // 深夜模式下的对话截图
  await page.evaluate(() => { setTheme("dark"); });
  await sleep(150);
  await shot(page, "chat-dark");
  await page.evaluate(() => { setTheme("light"); });

  // ---------- 只读账号的设置：没有账号管理区块 ----------
  if (process.env.VIEWER_USERNAME && process.env.VIEWER_PASSWORD) {
    await page.click("#logoutBtn");
    await page.waitForSelector("#loginBtn", { visible: true });
    await page.type("#loginUser", process.env.VIEWER_USERNAME);
    await page.type("#loginPass", process.env.VIEWER_PASSWORD);
    await page.click("#loginBtn");
    await page.waitForSelector("#appView.show");
    await page.waitForFunction(() => !!document.querySelector("#navChat"));
    await page.click("#settingsBtn");
    await page.waitForSelector("#settingsModal", { visible: true });
    await sleep(300);
    const viewerSettings = await page.evaluate(() => ({
      text: document.querySelector("#settingsBody").innerText,
      hasUsers: !!document.querySelector("#settingsUsers"),
      hasTheme: document.querySelectorAll("#themeSeg button").length === 3,
      newChannelHidden: document.querySelector("#newChannelBtn").classList.contains("hidden"),
      navChatVisible: !document.querySelector("#navChat").classList.contains("hidden"),
      editProviderButtons: document.querySelectorAll("[data-edit-provider]").length,
    }));
    check("普通只读账号的设置里没有「账号与权限」管理", !viewerSettings.hasUsers && !viewerSettings.text.includes("账号与权限"), JSON.stringify(viewerSettings).slice(0, 200));
    check("普通只读账号仍可切换外观", viewerSettings.hasTheme);
    check("只读账号看不到「+ 新建」、不能编辑提供商、仍能看到 AI 对话入口", viewerSettings.newChannelHidden && viewerSettings.editProviderButtons === 0 && viewerSettings.navChatVisible, JSON.stringify(viewerSettings));
  }

  // 页面无 JS 报错
  check("页面没有未捕获的 JS 错误", pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 5)));
} catch (e) {
  check("测试脚本未抛异常", false, e && e.stack ? e.stack : String(e));
} finally {
  // 注意：结束时可能停在只读账号的会话上，所以清理用管理员账号在 Node 侧重新登录来做
  try {
    const lr = await fetch(BASE + "/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: USER, password: PASS }),
    });
    const adminCookie = (lr.headers.get("set-cookie") || "").split(";")[0];
    const jget = async (p) => (await fetch(BASE + p, { headers: { cookie: adminCookie } })).json();
    const jdel = (p) => fetch(BASE + p, { method: "DELETE", headers: { cookie: adminCookie } });
    const chs = (await jget("/api/channels")).channels || [];
    for (const c of chs) if (c.slug === "uitest") await jdel("/api/channels?id=" + c.id);
    const ps = (await jget("/api/ai/providers")).providers || [];
    for (const p of ps) if (p.name === "UI测试提供商") await jdel("/api/ai/providers/" + p.id);
    const cs = (await jget("/api/ai/conversations")).conversations || [];
    for (const c of cs) if (/UI测试|请帮我看看这些反馈|请总结当前/.test(c.title || "")) await jdel("/api/ai/conversations/" + c.id);
  } catch {}
  await browser.close();
}

console.log(failures ? `\n${failures} 项失败` : "\n全部通过 ✅");
process.exit(failures ? 1 : 0);
