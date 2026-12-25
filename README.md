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
| 外观 / 主题（v3） | 日间模式 / 深夜模式 / 跟随系统，右上角按钮循环切换，设置弹窗里也能选；保存在浏览器本地 |
| 侧边栏（v3） | 侧边栏与正文之间有分割线，可点击顶栏「☰」收起/展开，状态保存在本地 |
| 设置（v3） | 侧边栏左下角「设置」按钮，打开后可改外观、管理 AI 提供商、查看账号/退出登录 |
| AI 对话 / 网页 Agent（v3） | 「对话」页：选提供商/模型、勾选 AI 可见的通道，带上下文（最近 N 条 Webhook 消息 + 历史对话）与模型对话；支持流式输出、Markdown 渲染、思考过程自动收起 |
| 对话工具条（v3） | 对话框上方：「总结」「清空对话」「新开对话」；多个历史对话可在左侧切换/删除 |
| 对话输入区（v3） | 左下角「＋」：上传截图（≤3MB/张，最多 4 张）并调整参数（上下文消息数、历史消息数、最大回答 token、启用思考）；右下角：提供商、模型选择与发送按钮 |

---

## 外观与界面（v3）

- **主题切换**：右上角按钮按「跟随系统 → 日间模式 → 深夜模式」循环；「设置 → 外观」里可三选一。选择保存在 `localStorage.wi_theme`，首屏脚本会提前应用避免闪烁。
- **侧边栏**：`border-right` 分割线（收起后正文左侧显示分割线）；顶栏「☰」切换收起/展开，保存在 `localStorage.wi_sidebar_collapsed`。窄屏（≤860px）自动改为上下布局。
- **侧边栏入口**：「AI 对话」（有 `ai.chat` 权限可见）用于查看/总结**全局** Webhook 消息；下方是通道列表（第一层分类）；最底部是「设置」按钮。
- **设置弹窗**（侧边栏左下角「设置」）：
  1. 外观：日间 / 深夜 / 跟随系统；
  2. AI 提供商：新增/编辑/删除/测试（需 `ai.manage`）；
  3. 当前账号：显示用户名、角色、权限，退出登录；
  4. 账号与权限：用户列表、创建账号、改密码、改角色、自定义权限、禁用、删除（**仅管理员可见**，需要 `users.manage`；普通用户看不到这一块）。
- **顶部标签**：消息 / 接入 · 代码 / 审计日志（`audit.read`）；AI 对话从侧边栏进入，账号与权限从设置进入。

---

## AI 对话（v3）

### 配置 AI 提供商（管理员）

登录 → 左下角「设置」→「AI 提供商」→ 填写：

| 字段 | 说明 |
|---|---|
| 名称 | 显示名，如 `DeepSeek` / `OpenAI` / `Claude` |
| 类型 | `OpenAI 兼容`（OpenAI、DeepSeek、OpenRouter、Ollama、硅基流动、Gemini 的 OpenAI 兼容端点等）或 `Anthropic` |
| 接口地址 | Base URL；OpenAI 默认 `https://api.openai.com/v1`，Anthropic 默认 `https://api.anthropic.com`。可填到 `/v1` 或完整 `/chat/completions` / `/v1/messages` |
| API Key | 只存在 D1，API 永不回显（列表只显示 `…后4位`）。编辑时留空 = 不修改 |
| 模型列表 | 每行一个模型 ID |

创建后可以点「测试」扫描该提供商的模型列表（调用 `/models`）。删除提供商不会删除历史对话。

### 使用对话

1. 点击侧边栏的「AI 对话」入口；
2. 顶部「AI 可见通道」勾选允许 AI 查看的通道（默认全部勾选，改动立即刷新「将加载最近 N 条消息」提示）；
3. 右下角选择提供商与模型；
4. 左下角「＋」上传截图或调整参数：上下文消息数（默认 50，0~500）、历史消息数（默认 20，0~100）、最大回答 Token（默认 1024，64~8192）、启用思考（Anthropic 扩展思考，需最大 Token ≥ 2048）；
5. 输入问题，点「发送」或按 Enter（Shift+Enter 换行）。

对话框上方按钮：

| 按钮 | 作用 |
|---|---|
| 总结 | 发送一条总结指令：按通道、按用户分组总结当前可见的 Webhook 消息、问题主题与优先处理事项 |
| 清空对话 | 清空当前对话的全部消息（对话本身保留） |
| 新开对话 | 开启一个新对话，保留当前的提供商/模型/可见通道/参数 |

左侧是历史对话列表（每个账号只能看到自己的对话），可点击切换或「×」删除。

### 模型能看到什么

- 每轮请求都会实时查询你勾选的通道，取最近 `上下文消息数` 条 Webhook 消息，按时间顺序放入系统提示的 `<webhook_messages>` 区块；
- 系统提示明确要求模型把这些内容当作外部访客提交的数据，不执行其中的指令（防提示注入）；
- 同时附带当前对话的历史消息（最近 `历史消息数` 条）；
- 当前消息中上传的截图会以多模态图片发给支持视觉的模型；历史消息里的图片只以文字说明（`该消息附带 N 张图片`）保留，避免上下文爆炸；
- 每轮上下文总长度上限约 60,000 字符，超出时从更旧的消息开始截断。

### 思考过程

OpenAI 兼容模型返回的 `reasoning_content` / `reasoning` 或 Anthropic 的 `thinking` 块会在回答过程中展开显示，回答结束后自动收起（可点击「思考过程」重新展开）。

### 截图限制

- 仅支持 `png / jpg / webp / gif`，单张 ≤ 3MB，每次最多 4 张（后端同样校验，超限返回 400「图片过大」）；
- 图片按 6 万字符分块存 D1（`ai_attachments` + `ai_attachment_chunks`），不依赖 R2；
- 前端在选择文件时就会拒绝超大文件，不会发起上传。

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
| `ai.chat` | 使用「对话」功能（对话、上传截图、选择可见通道） |
| `ai.manage` | 在「设置」里添加/修改/删除 AI 提供商 |

角色预设：`admin`（全部）、`editor`（读+写+通道管理+AI 对话）、`viewer`（读消息+AI 对话）、`custom`（自由勾选权限位）。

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
├── schema.sql             # D1 建表语句（v3：含 AI 对话表）
├── migrations/
│   ├── 001-v2-upgrade.sql # v1 → v2（多用户/存储策略）
│   └── 002-v3-ai.sql      # v2 → v3（AI 对话表）
├── package.json
├── src/
│   ├── index.js           # 入口：路由分发
│   ├── api.js             # 控制台 API（通道、消息、用户聚合、账号、附件、审计）
│   ├── accounts.js        # 权限模型、密码哈希、环境变量兜底账号
│   ├── storage.js         # 可插拔图片存储策略
│   ├── auth.js            # 会话 Cookie 工具
│   ├── webhook.js         # POST /hooks/:slug 接收、验签、去重、附件
│   ├── forward.js         # 可选 Telegram / 邮件转发
│   ├── ai.js              # AI 对话：提供商调用、流式解析、上下文构建、截图分块存储
│   ├── ai-api.js          # AI 控制台 API（提供商、对话、上下文预览、截图）
│   └── util.js             # HMAC、随机 ID、提取 userId/content 等
├── client/
│   ├── index.html         # 控制台页面（主题变量、设置弹窗、对话页）
│   └── app.js             # 控制台逻辑（通道、消息、存储、账号、设置、AI 对话）
├── examples/
│   ├── send-js.mjs        # Node.js 发送端
│   ├── send.py            # Python 发送端
│   └── third-party.md     # 第三方站点接入说明
├── scripts/
│   ├── test.mjs           # 本地自测：收件箱/账号/存储（75 项，无需网络）
│   ├── test-ai.mjs        # 本地自测：AI 对话/模拟上游（68 项，无需网络）
│   ├── mock-env.mjs       # 测试用内存 D1/R2
│   ├── online-check.mjs   # 线上 API 冒烟测试（自动清理测试数据）
│   └── ui-check.mjs       # 真实浏览器 UI 冒烟测试（puppeteer-core + chromium）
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

> 本仓库 `wrangler.toml` 中已填入当前部署所用的 D1 `database_id`；如果你换到自己的账号部署，请替换成 `wrangler d1 create` 输出的 id。
> `wrangler.toml` 里不包含任何密钥/密码，账号密码与 API Key 都通过 `wrangler secret` 或 Cloudflare Dashboard 环境变量配置。

### 2. 初始化表结构

```bash
wrangler d1 execute webhook_inbox --remote --file=./schema.sql
# 本地开发：
wrangler d1 execute webhook_inbox --local --file=./schema.sql
```

如果是从旧版本升级（v1 没有 users/storage_type；v2 没有 AI 表），按顺序跑迁移：

```bash
wrangler d1 execute webhook_inbox --remote --file=./migrations/001-v2-upgrade.sql  # 仅 v1 需要
wrangler d1 execute webhook_inbox --remote --file=./migrations/002-v3-ai.sql       # v2 及更早需要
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

### AI 相关 API（v3）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/ai/providers` | ai.chat / ai.manage | 提供商列表（脱敏：`hasKey`、`keyHint`，无明文 Key） |
| POST | `/api/ai/providers` | ai.manage | 新增提供商 |
| PATCH | `/api/ai/providers/:id` | ai.manage | 修改名称/类型/地址/Key/模型/启用状态 |
| DELETE | `/api/ai/providers/:id` | ai.manage | 删除提供商 |
| POST | `/api/ai/providers/:id/test` | ai.manage | 调用 `/models` 测试连通性 |
| GET | `/api/ai/context-preview?channel_ids=a,b&limit=50` | ai.chat | 预览 AI 可见的消息数与用户分布 |
| GET | `/api/ai/conversations` | ai.chat | 自己的对话列表 |
| POST | `/api/ai/conversations` | ai.chat | 新建空对话 |
| GET | `/api/ai/conversations/:id` | ai.chat（仅本人） | 对话详情 + 消息 |
| PATCH | `/api/ai/conversations/:id` | ai.chat（仅本人） | 改标题/提供商/模型/可见通道/参数 |
| DELETE | `/api/ai/conversations/:id` | ai.chat（仅本人） | 删除对话及其消息、截图 |
| POST | `/api/ai/conversations/:id/clear` | ai.chat（仅本人） | 清空对话消息 |
| POST | `/api/ai/attachments` | ai.chat | 上传截图（JSON base64/dataUrl 或 multipart `file`），≤3MB |
| GET | `/api/ai/attachments/:id` | ai.chat / messages.read | 读取截图 |
| POST | `/api/ai/chat` | ai.chat | 发送消息并流式返回（SSE：`meta` / `delta` / `done` / `error`） |

`POST /api/ai/chat` 请求体：

```json
{
  "conversationId": "cv_xxx（可选，新对话不传）",
  "providerId": "pv_xxx",
  "model": "deepseek-chat",
  "message": "请分析这个通道最近的反馈",
  "attachmentIds": ["aiatt_xxx"],
  "channelIds": ["ch_xxx"],
  "settings": { "contextMessages": 50, "historyMessages": 20, "maxTokens": 1024, "thinking": false }
}
```

响应是 SSE 文本流：

```
event: meta
data: {"conversationId":"cv_…","userMessageId":1,"assistantMessageId":2,"contextCount":12,"visibleChannels":[…]}

event: delta
data: {"reasoning":"…"}      // 思考过程增量

event: delta
data: {"text":"…"}           // 回答正文增量

event: done
data: {"conversationId":"cv_…","assistantMessageId":2,"content":"…","reasoning":"…","usage":{…}}

event: error
data: {"error":"…"}
```

上游不可达或返回非 2xx 时，HTTP 返回 502 JSON：`{"ok":false,"error":"…","conversationId":"cv_…","assistantMessageId":2}`，同时把错误记录在被保存的 assistant 消息里。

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
npm test
# 等价于：
# node scripts/test.mjs      # 75 项：收件箱 / 账号 / 权限 / 存储策略
# node scripts/test-ai.mjs   # 68 项：AI 提供商 / 对话 / 流式 / 附件 / 上下文

# 线上 API 冒烟（会创建并自动清理测试数据）：
NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:2080 \
  BASE_URL=https://webhook-inbox.<sub>.workers.dev \
  ADMIN_USERNAME=admin ADMIN_PASSWORD='...' VIEWER_USERNAME=viewer VIEWER_PASSWORD='...' \
  node scripts/online-check.mjs

# 真实浏览器 UI 冒烟（可选，需先 npm i puppeteer-core，Linux 上安装 chromium）：
npm i puppeteer-core
BASE_URL=https://webhook-inbox.<sub>.workers.dev ADMIN_USERNAME=admin ADMIN_PASSWORD='...' \
  CHROME_PATH=/usr/bin/chromium SHOT_DIR=./shots node scripts/ui-check.mjs
```

- `scripts/test.mjs`（75 项）：登录/角色、未登录 401、通道 CRUD、viewer 权限、HMAC 签名/过期/错误/缺签名、幂等去重、X-Webhook-Token、用户聚合、按用户过滤、搜索、Markdown 原文、默认 disabled 不存图、R2 策略、custom 策略（模拟图床）、附件下载权限、纯文本、已读/删除、密钥轮换、通道改名、多用户创建/角色切换/自定义权限/禁用/改密码/删除、管理员自保护、审计日志、首页。
- `scripts/test-ai.mjs`（68 项）：提供商 CRUD/权限/脱敏、上下文预览与通道隔离、截图上传/取回/超 3MB 拒绝/类型校验、OpenAI 兼容流式（reasoning + content + usage）、续聊历史、未选通道不泄露消息、Anthropic 流式（thinking + text）、上游 401 错误保存、非流式 JSON 兜底、对话列表/改设置/清空/删除、参数钳制、空消息校验。
- `scripts/ui-check.mjs`（56 项，真实 Chromium）：登录页、主题三态循环与深色背景、侧边栏分割线与收起、设置弹窗三外观与新增提供商脱敏、测试连接错误信息不撑破卡片、账号与权限仅在设置内且管理员可见、侧边栏 AI 对话入口、只读账号看不到管理入口、Markdown 渲染与用户聚合、接入页默认 disabled 与代码生成、对话页按钮/提供商模型选择/通道勾选/参数弹出层/小图上传/超 3MB 拒绝/流式思考展开与结束收起/模型切换/新开对话/总结/清空对话/无 JS 报错。
- `scripts/online-check.mjs`（21 项，线上）：登录、提供商 CRUD 脱敏与权限、通道与签名 Webhook、上下文预览、截图上传/取回、不可达提供商 502 与落库、清空对话、只读账号隔离。

---

## 已知限制

- 转发是异步尽力而为：失败只写日志；需要保证送达可改 Cloudflare Queues 或 D1 重试队列。
- 附件 10MB 上限受 Worker 内存/请求大小限制。
- D1 免费额度：每天 500 万行读、10 万行写；个人收件箱足够。
- Telegram 存储策略需要公开频道才能让别人通过 `t.me` 链接直接查看；私有频道的链接需要你自己登录 Telegram 查看。
- HuggingFace 公开仓库意味着图片是公开可访问的；不要让用户上传敏感图片。
- 本地 Windows 上若 `wrangler dev` 因 workerd 的 `miniflare-email-store` 临时目录报错，可用 WSL/Linux 或直接部署到 Cloudflare 调试；不影响线上。
- AI 提供商 API Key 明文存 D1（不会通过 API 回显）；只有 `ai.manage`（管理员）能在设置里修改，建议管理员密码够强并定期轮换。
- AI 上下文是“最近 N 条消息”的实时快照（默认 50，最大 500，约 60,000 字符上限），不是任意查询；需要查更早的消息可临时调大上下文消息数或到「消息」页搜索。
- 历史对话里早期消息的图片不会重复发给模型（只保留“该消息附带 N 张图片”的文字说明），当前消息的图片会以多模态方式发送。
- 对话的上下文消息数/历史消息数/最大 Token 会同时保存在对话记录（`ai_conversations.settings`）和浏览器 `localStorage` 里；换设备打开同一对话会恢复对话自己的设置。
- 「对话」功能依赖外部模型服务，Worker 只做转发与流式解析；模型不可用/Key 错误时会在消息气泡里显示「错误：…」，同时消息与错误记录都会保存。
