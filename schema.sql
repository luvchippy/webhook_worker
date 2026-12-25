-- Webhook Inbox 数据结构 v2（Cloudflare D1 / SQLite）
-- 执行：wrangler d1 execute webhook_inbox --remote --file=./schema.sql
-- 注意：如果是从 v1 升级，先跑 migrations/001-v2-upgrade.sql 再跑本文件（或直接跑本文件，CREATE IF NOT EXISTS 会跳过已有表）

-- 通道：一个网站 / 一个接收端 = 一条通道，名字由管理员自己起
CREATE TABLE IF NOT EXISTS channels (
  id          TEXT PRIMARY KEY,            -- 随机 ID，例如 ch_ab12cd34
  name        TEXT NOT NULL,               -- 通道名称（管理员命名），控制台第一层分类
  slug        TEXT NOT NULL,               -- 接收路径 /hooks/<slug>，只允许 [a-z0-9-]
  secret      TEXT NOT NULL,               -- 该通道专属 HMAC 密钥（发送端用它签名）
  description TEXT DEFAULT '',
  forward_telegram INTEGER NOT NULL DEFAULT 0,  -- 是否转发到全局 Telegram
  forward_email    INTEGER NOT NULL DEFAULT 0,  -- 是否转发到全局邮箱
  storage_type     TEXT NOT NULL DEFAULT 'disabled', -- 图片/附件存储策略：disabled|r2|telegram|huggingface|custom
  storage_config   TEXT NOT NULL DEFAULT '{}',       -- 通道覆盖的存储参数（JSON，密钥类字段不存这里）
  created_at  INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(slug)
);

-- 消息：第二层按 (channel_id, user_id) 归类，看得到同一用户的历史
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id  TEXT NOT NULL,
  user_id     TEXT NOT NULL DEFAULT 'anonymous', -- 不同用户分类的键
  content     TEXT NOT NULL DEFAULT '',          -- 正文（支持 Markdown 原文）
  content_type TEXT NOT NULL DEFAULT 'text/markdown',
  payload     TEXT NOT NULL DEFAULT '{}',        -- 原始 JSON 留档
  delivery_id TEXT NOT NULL,                     -- 幂等去重
  attachments INTEGER NOT NULL DEFAULT 0,        -- 附件数量
  reply_to    INTEGER,                           -- 可选：同一用户多条消息可挂在线程上
  received_at INTEGER NOT NULL,
  is_read     INTEGER NOT NULL DEFAULT 0,
  UNIQUE(channel_id, delivery_id)
);

CREATE INDEX IF NOT EXISTS idx_msg_channel_time ON messages(channel_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_channel_user ON messages(channel_id, user_id, received_at DESC);

-- 附件元数据。url 可能是站外地址（telegram / huggingface / 自建图床），也可能是 R2 的 /api/files/<key>
CREATE TABLE IF NOT EXISTS attachments (
  id          TEXT PRIMARY KEY,             -- att_xxxx
  message_id  INTEGER NOT NULL,
  channel_id  TEXT NOT NULL,
  filename    TEXT NOT NULL DEFAULT 'file',
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size        INTEGER NOT NULL DEFAULT 0,
  r2_key      TEXT NOT NULL DEFAULT '',     -- 仅 r2 策略使用
  url         TEXT NOT NULL DEFAULT '',     -- 外链地址；r2 时为空，走 /api/files
  provider    TEXT NOT NULL DEFAULT 'r2',   -- r2|telegram|huggingface|custom
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_att_message ON attachments(message_id);

-- 控制台账号：由管理员在控制台创建/禁用，不再只依赖环境变量
-- 权限位：messages.read / messages.write / channels.manage / users.manage / audit.read
CREATE TABLE IF NOT EXISTS users (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  username     TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,              -- pbkdf2:sha256:迭代次数:盐:哈希
  display_name TEXT DEFAULT '',
  role         TEXT NOT NULL DEFAULT 'viewer',   -- admin | editor | viewer | custom
  permissions  TEXT NOT NULL DEFAULT '[]',       -- JSON 数组，细粒度权限
  disabled     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL DEFAULT 0
);

-- 登录会话（Cookie 里的 token 只存哈希）
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  username    TEXT NOT NULL,
  role        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

-- 审计日志：谁在什么时候做了什么
CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  target      TEXT DEFAULT '',
  detail      TEXT DEFAULT '',
  created_at  INTEGER NOT NULL
);
