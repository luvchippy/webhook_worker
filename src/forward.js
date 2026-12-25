// 可选转发：Telegram Bot / 邮件（Resend API）
// 全部通过环境变量配置；通道上的 forward_telegram / forward_email 控制是否转发
//   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
//   RESEND_API_KEY, MAIL_FROM, MAIL_TO
// 没有配置对应环境变量时自动跳过，不报错。

function esc(s) {
  return String(s ?? "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
}

function truncate(s, n) {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n) + "…" : s;
}

async function sendTelegram(env, channel, msg, attachmentCount) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  const chat = env.TELEGRAM_CHAT_ID;
  const text =
    `📥 <b>${esc(channel.name)}</b>（${esc(channel.slug)}）\n` +
    `👤 用户：<code>${esc(msg.userId)}</code>  ·  #${msg.messageId}\n` +
    (attachmentCount ? `📎 ${attachmentCount} 个附件\n` : "") +
    `\n${esc(truncate(msg.content, 3500))}`;
  const send = (method, body) =>
    fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  let r = await send("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true });
  if (!r.ok) {
    r = await send("sendMessage", { chat_id: chat, text: text.replace(/<[^>]+>/g, ""), disable_web_page_preview: true });
  }
  if (!r.ok) console.error("telegram sendMessage failed", r.status, await r.text());

  // 附件：如果是 r2 存的才由这里发送图片/文件；外链（telegram/hf/自定义图床）只在正文里带链接
  if (attachmentCount) {
    const atts = await env.DB.prepare("SELECT * FROM attachments WHERE message_id=?").bind(msg.messageId).all();
    for (const a of atts.results || []) {
      try {
        if (a.provider !== "r2" || !a.r2_key || !env.BUCKET) {
          if (a.url) await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ chat_id: chat, text: `📎 ${a.filename}: ${a.url}`, disable_web_page_preview: true }),
          });
          continue;
        }
        const obj = await env.BUCKET.get(a.r2_key);
        if (!obj) continue;
        const form = new FormData();
        form.append("chat_id", String(chat));
        const file = new File([await obj.arrayBuffer()], a.filename, { type: a.content_type });
        const isImage = /^image\/(png|jpe?g|webp|gif)$/i.test(a.content_type);
        form.append(isImage ? "photo" : "document", file);
        const rr = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${isImage ? "sendPhoto" : "sendDocument"}`, { method: "POST", body: form });
        if (!rr.ok) console.error("telegram attachment failed", rr.status, await rr.text());
      } catch (e) {
        console.error("telegram attachment error", e?.message);
      }
    }
  }
}

async function sendEmail(env, channel, msg, attachmentCount) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM || !env.MAIL_TO) return;
  const subject = `[Webhook Inbox] ${channel.name} · ${msg.userId} · #${msg.messageId}`;
  const html = `<h3>${esc(channel.name)}（${esc(channel.slug)}）</h3>
    <p>用户：<code>${esc(msg.userId)}</code> · 消息 #${msg.messageId}${attachmentCount ? ` · 附件 ${attachmentCount} 个` : ""}</p>
    <pre style="white-space:pre-wrap;background:#f6f6f6;padding:12px;border-radius:6px">${esc(truncate(msg.content, 20000))}</pre>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: env.MAIL_TO.split(",").map((s) => s.trim()).filter(Boolean), subject, html }),
  });
  if (!r.ok) console.error("resend failed", r.status, await r.text());
}

export async function forwardMessage(env, channel, msg, attachmentCount = 0) {
  const jobs = [];
  if (channel.forward_telegram) jobs.push(sendTelegram(env, channel, msg, attachmentCount));
  if (channel.forward_email) jobs.push(sendEmail(env, channel, msg, attachmentCount));
  await Promise.allSettled(jobs);
}
