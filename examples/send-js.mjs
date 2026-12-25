// 发送端示例（Node.js 18+）：网站后端/第三方服务里用这个向通道推送消息
// 用法：WEBHOOK_URL=... WEBHOOK_SECRET=... node examples/send-js.mjs
// 也可以在 Cloudflare Dashboard 的通道「接入 / 代码」页复制现成代码。

export function createSender({ url, secret }) {
  return async function send({ userId, content, contentType = "text/markdown", attachments = [], payload = {}, deliveryId }) {
    const body = JSON.stringify({ userId, content, contentType, attachments, ...payload });
    const ts = Math.floor(Date.now() / 1000);
    const sig = "sha256=" + (await hmacHex(secret, `${ts}.${body}`));
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Timestamp": String(ts),
        "X-Webhook-Signature": sig,
        "X-Delivery-Id": deliveryId || crypto.randomUUID(),
      },
      body,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`webhook failed: ${res.status} ${JSON.stringify(data)}`);
    return data;
  };
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

// 命令行直接运行
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("send-js.mjs")) {
  const url = process.env.WEBHOOK_URL;
  const secret = process.env.WEBHOOK_SECRET;
  if (!url || !secret) {
    console.error("请设置 WEBHOOK_URL 和 WEBHOOK_SECRET");
    process.exit(1);
  }
  const send = createSender({ url, secret });
  console.log(await send({
    userId: "user-123",
    content: "**你好**，这是一条来自 Node.js 的测试消息",
    attachments: [{
      filename: "hello.txt",
      contentType: "text/plain",
      base64: Buffer.from("hello from node").toString("base64"),
    }],
  }));
}
