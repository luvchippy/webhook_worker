# 第三方站点接入示例：不写代码，用现成 Webhook/表单服务

很多第三方网站（WordPress 插件、Typeform、Tally、Formspree、GitHub、Stripe 等）已经可以在事件发生时调用一个 Webhook URL。
它们通常**不会按我们的 HMAC 规则签名**，所以有两种接法：

## 方式 A：用「X-Webhook-Token」头（推荐给第三方）

在第三方后台填写的 Webhook URL 后面不需要改，只需要多配一个自定义请求头：

- URL：`https://<你的 worker 域名>/hooks/<通道 slug>`
- Header：`X-Webhook-Token: <通道密钥>`

通道密钥在控制台「接入 / 代码」页的通道信息里由管理员可见。这样请求体无论是什么 JSON，都能被接收并落到对应通道。

> 安全提醒：通道密钥相当于这个通道的写入密码，只填在可信的第三方后台里；泄露后在控制台「重新生成密钥」即可作废。

## 方式 B：让第三方服务端签名（如果你的第三方支持自定义签名）

如果对方支持 HMAC 或由你自己的中转服务器转发，按我们的规则签名：

```
X-Webhook-Timestamp: <unix 秒>
X-Webhook-Signature: sha256=<hex(HMAC_SHA256(secret, timestamp + "." + raw_body))>
X-Delivery-Id: <唯一 ID，用于去重>
```

原始请求体必须与签名时**完全一致**（不要先 JSON.parse 再序列化）。

## 消息体约定

```json
{
  "userId": "用户的唯一标识（昵称/邮箱/内部 ID），用于第二层分类",
  "content": "消息正文，支持 Markdown",
  "contentType": "text/markdown",
  "attachments": [
    { "filename": "a.png", "contentType": "image/png", "base64": "..." }
  ]
}
```

- 没有 `userId` 时归到 `anonymous`。
- 没有 `content` 时，整个 JSON 会原样作为消息内容显示。
- 附件支持：`base64`、`dataUrl`（`data:image/png;base64,...`）、远程 `url`（服务端下载后转存 R2）。
- 也支持 `multipart/form-data`：文件字段名用 `file` / `files` / `image`，其余字段作为消息字段。

## 中文表单/网页留言（无代码）

如果第三方站点的表单工具支持自定义请求头（如 Tally、Fillout、Make/Zapier 的 HTTP 模块），
可以把 `userId` 映射为访客邮箱，`content` 映射为留言内容，然后 POST 到 `/hooks/<slug>` 并带上 `X-Webhook-Token`。

## 安全建议

- 每个通道使用不同密钥，最小权限；
- 第三方公开表单场景下，建议在第三方服务端做转发（不要把密钥放进浏览器前端）；
- 定期在控制台里查看消息和审计日志，泄露后立刻「重新生成密钥」。
