# Webhook Inbox：多站点 Webhook 统一收件箱（Cloudflare Worker）

一个人接收多个网站 / 第三方平台的用户反馈：每个站点一个「通道」，消息按 **通道 → 用户** 两级分类，
带控制台、多用户账号与细粒度权限、Markdown / 图片附件、可插拔图片存储策略、可选的 Telegram / 邮箱转发。

> 架构：**Cloudflare Worker + D1（元数据）+ 可选 R2、Telegram、HuggingFace、自建图床（图片）**，零服务器。

---

## 功能对照

| 需求 | 实现 |
|---|---|
| 多对 1 聚合（多个网站 → 你一个人） | 每个网站一个通道，接收地址 `https://<域名>/hooks/<slug>`，全部汇总到同一个控制台 |
| 站点分散 / 第三方网站 | HMAC 签名（推荐）或 `X-Webhook-Token` 简化接入；JSON / 纯文本 / multipart 都收 |
| 控制台生成发送端代码 | 通道「接入 / 代码」页自动带好该通道 URL 和密钥，可复制 Node.js / Python / PHP / cURL / 浏览器 5 种代码 |
| 消息通道命名 | 新建通道时自己填名字（如「官网反馈」「商城工单」） |
| 第一层分类：网站/接收端 | 左侧通道列表 + 未读数 / 消息数 |
| 第二层分类：同一通道不同用户 | 消息页顶部按 `userId` 聚合（总数、未读、最后活动时间），点用户只看他的消息 |
| Markdown | `content` + `contentType: text/markdown`，控制台内置安全渲染器（先转义再排版） |
| 图片 / 附件 | `attachments` 传 `base64` / `dataUrl` / 远程 `url`，或 multipart；**默认不启用**，按通道选择存储策略 |
| 凭证登录，不开放注册 | 管理员在控制台创建账号、改密码、改权限、禁用/删除；环境变量账号作为兜底 |
| 细粒度权限 | `messages.read` / `messages.write` / `channels.manage` / `users.manage` / `audit.read`，角色预设 admin / editor / viewer / custom |
| 第三方转发（可选） | 通道级开关：转发到 Telegram Bot 或邮箱（Resend），未配置自动跳过 |

---

## 图片 / 附件存储策略（默认关闭）

新通道默认 `storageType = disabled`：发送端即使带了图片也会被忽略（消息仍正常保存，返回 `attachments: 0`）。
需要图片时，在控制台通道设置里选预设：

| 预设 | 说明 | 需要配置 |
|---|---|---|
| `disabled`（默认） | 不存任何附件 | 无 |
| `r2` | 存 Cloudflare R2（需绑定 `BUCKET`） | `wrangler.toml` 里 `[[r2_buckets]]` |
| `telegram` | 把图片发到你的 Telegram 频道/群，返回 `t.me/<频道>/<消息>` 外链 | `TELEGRAM_BOT_TOKEN` + `TELEGRAM_STORAGE_CHAT_ID`（或 `TELEGRAM_CHAT_ID`）；通道可覆盖 `chat_id` |
| `huggingface` | 提交到 HuggingFace 公开数据集仓库 | `HF_TOKEN` + `HF_DATASET_REPO`（如 `user/webhook-images`）；可选 `HF_PATH`、`HF_PUBLIC_BASE` |
| `custom` | POST multipart 到自建图床，从返回 JSON 里取 URL | `CUSTOM_STORAGE_URL`（或通道级 `customUrl`）；可选 `CUSTOM_STORAGE_AUTH`、`CUSTOM_STORAGE_FIELD`（默认 `file`）、`CUSTOM_STORAGE_RESULT_PATH`（默认 `url`，支持 `data.url`） |

说明：
- 通道级设置优先于环境变量默认值（在控制台「接入 / 代码」页选择并保存）。
- 密钥类值（Token、鉴权）只放 Worker 环境变量，不会出现在前端或数据库里。
- 存储失败不会导致消息丢失：消息照常保存，只是附件记为 0（详见 `wrangler tail` 日志）。
- 附件下载走登录校验：`/api/attachments/<id>`；外链策略返回 302 到 `url`，R2 策略由 Worker 读出。
- R2 策略对应接口 `/api/files/<key>` 也需要登录。

---

## 控制台账号与权限

| 权限位 | 含义 |
|---|---|
| `messages.read` | 查看消息、用户聚合、下载附件 |
| `messages.write` | 标记已读/未读、删除消息 |
| `channels.manage` | 创建/编辑/删除通道、轮换密钥、配置转发与存储策略、查看密钥和发送端代码 |
| `users.manage` | 管理控制台账号、角色与权限 |
| `audit.read` | 查看审计日志 |

角色预设：`admin`（全部）、`editor`（读+写+通道管理）、`viewer`（只读）、`custom`（自由勾选权限位）。

- 管理员登录后 → 顶部「账号与权限」→ 创建账号 / 改密码 / 改角色 / 禁用 / 删除，立即生效；
- 被禁用、改密码的用户，旧会话立刻失效；
- 不能删除/禁用/降级自己，避免把自己锁在外面；
- 环境变量里的 `ADMIN_USERNAME/ADMIN_PASSWORD` 始终是管理员兜底，可在 Cloudflare 环境变量里修改；
- 密码用 PBKDF2-SHA256（10 万次迭代）哈希后存 D1，会话 token 只存 SHA-256 哈希。

---

## 目录结构

```
webhook-inbox/
├── wrangler.toml          # Worker 配置（D1/可选 R2/静态资源绑定/默认 vars）
├── schema.sql             # D1 建表语句（v2）
├── migrations/
│   └── 001-v2-upgrade.sql # 从 v1 升级到 v2 的 ALTER 脚本
├── package.json
├── src/
│   ├── index.js           # 入口：路由分发
│   ├── api.js             # 控制台 API（通道、消息、用户聚合、账号、附件、审计）
│   ├── accounts.js        # 权限模型、密码哈希、环境变量兜底账号
│   ├── storage.js         # 可插拔图片存储策略
│   ├── auth.js            # 会话 Cookie 工具
│   ├── webhook.js         # POST /hooks/:slug 接收、验签、去重、附件
│   ├── forward.js         # 可选 Telegram / 邮件转发
│   └── util.js             # HMAC、随机 ID、提取 userId/content 等
├── client/
│   ├── index.html         # 控制台页面
│   └── app.js             # 控制台逻辑（通道、消息、存储策略、账号与权限、审计）
├── examples/
│   ├── send-js.mjs        # Node.js 发送端
│   ├── send.py            # Python 发送端
│   └── third-party.md     # 第三方站点接入说明
├── scripts/
│   └── test.mjs           # 本地自测（75 项，无需网络）
└── README.md
```

---

## 部署步骤（Cloudflare 免费账户即可）

### 0. 准备

```bash
npm i -g wrangler          # 或 npx wrangler
wrangler login
cd webhook-inbox
npm install
```

### 1. 创建 D1 数据库（和可选 R2）

```bash
wrangler d1 create webhook_inbox
# 输出里有 database_id，填进 wrangler.toml 的 [[d1_databases]] database_id

# 只有要用 R2 图片存储时才需要：
wrangler r2 bucket create webhook-inbox-files
# 然后把 wrangler.toml 里的 [[r2_buckets]] 取消注释
```

> 本仓库 `wrangler.toml` 中已填入测试账号下的 D1 database_id `a5762d63-054b-4c18-b9a2-b2c490e33478`，
> 你自己账号部署时请替换成自己的 id。

### 2. 初始化表结构

```bash
wrangler d1 execute webhook_inbox --remote --file=./schema.sql
# 本地开发：
wrangler d1 execute webhook_inbox --local --file=./schema.sql
```

如果是从 v1（旧 schema，没有 users/storage_type）升级，先跑一次迁移：

```bash
wrangler d1 execute webhook_inbox --remote --file=./migrations/001-v2-upgrade.sql
```

再跑一遍 `schema.sql`（全部是 `CREATE ... IF NOT EXISTS`，可重复执行）。

### 3. 设置环境变量（账号密码与密钥都在这里）

```bash
wrangler secret put ADMIN_USERNAME    # 例如 admin
wrangler secret put ADMIN_PASSWORD    # 强密码（建议 12 位以上）
# 以下均为可选：
wrangler secret put VIEWER_USERNAME
wrangler secret put VIEWER_PASSWORD
wrangler secret put USERS_JSON        # {"alice":"pass1","bob":"pass2"} 或 {"bob":{"password":"p","role":"editor"}}

# 图片存储（不配 = 默认 disabled，不启用图片）
wrangler secret put TELEGRAM_BOT_TOKEN
wrangler secret put TELEGRAM_STORAGE_CHAT_ID
wrangler secret put HF_TOKEN
wrangler secret put HF_DATASET_REPO
wrangler secret put CUSTOM_STORAGE_URL
wrangler secret put CUSTOM_STORAGE_AUTH

# 消息转发（可选）
wrangler secret put TELEGRAM_CHAT_ID
wrangler secret put RESEND_API_KEY
wrangler secret put MAIL_FROM
wrangler secret put MAIL_TO
```

也可以在 Cloudflare Dashboard → Workers & Pages → 你的 Worker → Settings → Variables and Secrets 里逐条添加（类型选 Secret）。

### 4. 部署

```bash
wrangler deploy
# 输出：https://webhook-inbox.<你的子域>.workers.dev
```

打开该地址 → 用管理员账号登录 → 新建通道 → 「接入 / 代码」页复制发送端代码 → 填到你的站点后端。

### 5. 本地开发

```bash
wrangler dev
# 默认 http://localhost:8787
```

本地会自动使用 `.wrangler/state` 下的本地 D1/R2；先执行一次 `wrangler d1 execute webhook_inbox --local --file=./schema.sql`。

---

## 使用流程

1. **登录**：管理员用 `ADMIN_USERNAME/ADMIN_PASSWORD`（或环境变量兜底账号）登录；其他人在「账号与权限」里由管理员创建。
2. **新建通道**：左侧「+ 新建」，填通道名（如「官网反馈」）和可选 slug（如 `shop`），图片存储默认「不启用」，需要时下拉选择预设，也可勾选转发到 Telegram / 邮箱。
3. **复制发送端代码**：「接入 / 代码」页选语言（Node.js / Python / PHP / cURL / 浏览器），已带好该通道 URL 和密钥。
   - 浏览器方式会把密钥暴露在前端，只适合内部可信页面；公开站点请用后端发送。
4. **查看消息**：消息页上方是用户聚合（第二层分类），点某个用户只看他的消息；左侧通道切换网站（第一层分类）；支持搜索、标记已读/未读、删除。
5. **账号管理**：「账号与权限」页创建账号、重置密码、切换角色、勾选自定义权限、禁用或删除账号。
6. **审计**：管理员可看「审计日志」：登录、通道增删改、密钥轮换、消息已读/删除、账号增删改。

### 可选：转发到 Telegram

1. 找 @BotFather 创建 bot，拿到 token；
2. 把 bot 拉进你的群或私聊它一次，访问 `https://api.telegram.org/bot<token>/getUpdates` 找到 `chat.id`；
3. 设置 `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`；
4. 通道设置里勾选「转发到 Telegram」；新消息推送通道名、用户 ID、正文；R2 存的图片附件用 sendPhoto 发出，外链附件以链接形式发出。

### 可选：转发到邮箱（Resend）

1. 在 resend.com 注册并验证发件域名，拿 API key；
2. 设置 `RESEND_API_KEY`、`MAIL_FROM`（如 `Webhook Inbox <inbox@yourdomain.com>`）、`MAIL_TO`（逗号分隔）；
3. 通道设置里勾选「转发到邮箱」。

### 可选：图片存到 Telegram 频道

1. 建一个公开频道，把 bot 设为管理员（或把 bot 拉进一个群）；
2. 设置 `TELEGRAM_BOT_TOKEN` 与 `TELEGRAM_STORAGE_CHAT_ID`（如 `-1001234567890`，频道 id 一般是 `-100` 开头）；
3. 通道设置 → 图片存储 → Telegram，保存。之后上报的图片会发到该频道，控制台里显示 `t.me/<频道>/<消息>` 链接。
   注意：如果频道是私有的，bot 返回的 `t.me/...` 链接对别人不一定可访问；建议用公开频道。

### 可选：图片存到 HuggingFace

1. 在 HuggingFace 创建公开 Dataset 仓库（如 `你的用户名/webhook-images`），或让 API 用 Token 创建；
2. 创建带写权限的 Access Token（Settings → Access Tokens → Write）；
3. 设置 `HF_TOKEN`、`HF_DATASET_REPO=你的用户名/webhook-images`（可选 `HF_PATH`、`HF_PUBLIC_BASE`）；
4. 通道设置 → 图片存储 → HuggingFace 并保存。图片会以 `时间戳-随机-文件名` 提交到该仓库，外链为 `https://huggingface.co/datasets/<repo>/resolve/main/<path>`。

### 可选：图片存到自建图床

1. 你的图床提供一个接受 `multipart/form-data` 上传的接口，返回 JSON，例如 `{"url":"https://img.example.com/abc.png"}`；
2. 设置 `CUSTOM_STORAGE_URL`（或通道里覆盖）、可选 `CUSTOM_STORAGE_AUTH`（如 `Bearer xxx`）、`CUSTOM_STORAGE_FIELD`（文件字段名，默认 `file`）、`CUSTOM_STORAGE_RESULT_PATH`（默认 `url`，支持 `data.url` 这种点路径）；
3. 通道设置 → 图片存储 → 自建图床 并保存。

---

## 接收协议

### 地址

```
POST https://<你的 worker 域名>/hooks/<通道 slug>
```

### 鉴权方式（二选一）

**A. HMAC 签名（推荐，发送端代码已实现）**

| Header | 说明 |
|---|---|
| `X-Webhook-Timestamp` | Unix 秒，与服务器时间偏差超过 300 秒拒绝 |
| `X-Webhook-Signature` | `sha256=` + hex(HMAC_SHA256(secret, timestamp + "." + rawBody)) |
| `X-Delivery-Id` | 投递唯一 ID（重复投递幂等）；缺省用请求体哈希 |

**B. 简化 token（第三方平台不支持自定义签名时用）**

| Header | 说明 |
|---|---|
| `X-Webhook-Token` | 通道密钥原文（控制台「接入 / 代码」页可见） |

### 消息体

```json
{
  "userId": "user-123",
  "content": "**你好**，页面打不开",
  "contentType": "text/markdown",
  "attachments": [
    { "filename": "shot.png", "contentType": "image/png", "base64": "iVBORw0..." },
    { "filename": "a.jpg", "dataUrl": "data:image/jpeg;base64,..." },
    { "filename": "b.png", "url": "https://example.com/b.png" }
  ]
}
```

- `userId` 缺省为 `anonymous`；也认 `user_id` / `user` / `uid` / `from`，以及请求头 `X-User-Id`。
- `content` 缺省会依次尝试 `text` / `message` / `body`，都没有则把整个 JSON 作为消息内容。
- 也接受 `text/plain`、`text/markdown` 纯文本请求体。
- multipart：文件字段名 `file` / `files` / `image` 均可，其余字段作为消息字段；带 `X-Webhook-Timestamp/X-Webhook-Signature`（对 payload 或字段 JSON 签名）或 `X-Webhook-Token`。
- 附件上限 10MB/个、请求体上限 10MB。
- 响应：`{"ok":true,"messageId":123,"attachments":1}`；默认关闭存储时返回 `{"ok":true,"messageId":123,"attachments":0,"storage":"storage disabled"}`；重复投递返回 `{"ok":true,"duplicate":true,...}`（HTTP 200）。

### 常见状态码

| 状态码 | 含义 |
|---|---|
| 200 | 已接收（含重复投递） |
| 400 | JSON 无效、参数不对 |
| 401 | 签名错误、时间戳过期、token 错误 |
| 404 | 通道不存在（slug 拼错） |
| 413 | 请求体过大 |
| 500 | 服务端异常（看 `wrangler tail`） |

---

## API 一览（控制台使用，均需登录 Cookie）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/login` | 无 | 登录，返回 HttpOnly 会话 Cookie |
| POST | `/api/logout` | 登录 | 退出 |
| GET | `/api/me` | 登录 | 当前用户、权限、存储默认配置 |
| GET | `/api/channels` | 登录 | 通道列表（无 `channels.manage` 时隐藏 secret） |
| POST | `/api/channels` | channels.manage | 新建通道 |
| PATCH | `/api/channels?id=` | channels.manage | 修改名称/slug/备注/转发开关/存储策略 |
| DELETE | `/api/channels?id=` | channels.manage | 删除通道及其消息、附件 |
| POST | `/api/channels/:id/rotate-secret` | channels.manage | 重新生成通道密钥 |
| GET | `/api/messages/users?channel_id=` | messages.read | 第二层：按用户聚合 |
| GET | `/api/messages?channel_id=&user_id=&q=` | messages.read | 消息列表（两级过滤 + 搜索） |
| POST | `/api/messages/:id/read|unread|delete` | messages.write | 已读/未读/删除 |
| GET | `/api/attachments/:id` | messages.read | 下载/预览附件（外链 302） |
| GET | `/api/files/<key>` | messages.read | 读取 R2 内部文件 |
| GET | `/api/users` | users.manage | 账号列表、角色、权限全集 |
| POST | `/api/users` | users.manage | 创建账号 |
| PATCH | `/api/users?username=` | users.manage | 改密码/角色/权限/禁用 |
| DELETE | `/api/users?username=` | users.manage | 删除账号 |
| GET | `/api/audit` | audit.read | 审计日志 |

---

## 安全说明

- 控制台不开放注册；账号密码只存在 D1（PBKDF2-SHA256 哈希）或 Worker 环境变量密钥里。
- 会话 token 只把 SHA-256 哈希存 D1，Cookie 是 `HttpOnly; SameSite=Lax`（HTTPS 下带 `Secure`），7 天过期；改密码/禁用后旧会话立即失效。
- 所有 `/api/*`（除 `/api/login`）都要求登录；写操作按权限位校验；权限不足统一 403。
- 通道密钥按通道隔离，可在控制台「重新生成密钥」让旧发送端立即失效。
- 第三方公开表单不要在前端放密钥：让第三方后台或你自己的服务端转发。
- 附件下载也要登录；响应带 `X-Content-Type-Options: nosniff`。
- 审计日志记录登录、通道增删改、密钥轮换、消息已读/删除、账号增删改（仅 `audit.read` 可见）。

---

## 测试

```bash
node scripts/test.mjs
```

75 项检查，覆盖：登录/角色、未登录 401、通道 CRUD、viewer 权限、HMAC 签名/过期/错误/缺签名、幂等去重、X-Webhook-Token、用户聚合、按用户过滤、搜索、Markdown 原文、默认 disabled 不存图、R2 策略、custom 策略（模拟图床）、附件下载权限、纯文本、已读/删除、密钥轮换、通道改名、多用户创建/角色切换/自定义权限/禁用/改密码/删除、管理员自保护、审计日志、首页。

---

## 已知限制

- 转发是异步尽力而为：失败只写日志；需要保证送达可改 Cloudflare Queues 或 D1 重试队列。
- 附件 10MB 上限受 Worker 内存/请求大小限制。
- D1 免费额度：每天 500 万行读、10 万行写；个人收件箱足够。
- Telegram 存储策略需要公开频道才能让别人通过 `t.me` 链接直接查看；私有频道的链接需要你自己登录 Telegram 查看。
- HuggingFace 公开仓库意味着图片是公开可访问的；不要让用户上传敏感图片。
- 本地 Windows 上若 `wrangler dev` 因 workerd 的 `miniflare-email-store` 临时目录报错，可用 WSL/Linux 或直接部署到 Cloudflare 调试；不影响线上。
