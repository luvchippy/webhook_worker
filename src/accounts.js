// 账号与权限模型
// 权限位（细粒度）：
//   messages.read     查看消息与附件
//   messages.write    标记已读/未读、删除消息
//   channels.manage   创建/编辑/删除通道、轮换密钥、配置转发与存储策略
//   users.manage      管理控制台账号、角色与权限
//   audit.read        查看审计日志
//   ai.chat            使用「对话」功能（与 AI 对话、让 AI 查看通道消息）
//   ai.manage          配置 AI 提供商（名称、地址、密钥、模型列表）
//
// 角色预设：
//   admin   全部权限
//   editor  messages.read + messages.write + channels.manage + ai.chat
//   viewer  messages.read + ai.chat（只读，不能改通道/消息/账号）
//   custom  使用 permissions 字段里的自定义权限组合
//
// 账号来源：
//   1) D1 users 表（控制台创建，admin 管理）—— 优先
//   2) Worker 环境变量（ADMIN_USERNAME/ADMIN_PASSWORD、VIEWER_*、USERS_JSON）—— 仅当 D1 里还没有该用户名时作为“启动/兜底账号”
//      环境变量里的管理员始终可用且不可被禁用，避免把自己锁在外面。

export const ALL_PERMISSIONS = [
  "messages.read",
  "messages.write",
  "channels.manage",
  "users.manage",
  "audit.read",
  "ai.chat",
  "ai.manage",
];

export const ROLE_PERMISSIONS = {
  admin: [...ALL_PERMISSIONS],
  editor: ["messages.read", "messages.write", "channels.manage", "ai.chat"],
  viewer: ["messages.read", "ai.chat"],
  custom: [],
};

export function permissionsForRole(role, extraPermissions = []) {
  if (role === "custom") {
    return ALL_PERMISSIONS.filter((p) => Array.isArray(extraPermissions) && extraPermissions.includes(p));
  }
  return ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.viewer;
}

export function hasPermission(permissions, wanted) {
  return Array.isArray(permissions) && permissions.includes(wanted);
}

// ---------- 密码哈希（PBKDF2-SHA256，Workers 原生 crypto.subtle） ----------
const PBKDF2_ITERATIONS = 100000;
const encoder = new TextEncoder();

function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function unb64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" }, key, 256
  );
  return `pbkdf2:sha256:${PBKDF2_ITERATIONS}:${b64(salt)}:${b64(new Uint8Array(bits))}`;
}

export async function verifyPassword(password, stored) {
  if (!password || !stored) return false;
  const parts = String(stored).split(":");
  if (parts.length !== 5 || parts[0] !== "pbkdf2" || parts[1] !== "sha256") {
    // 兼容明文（环境变量账号不走这里）
    return false;
  }
  const iterations = Number(parts[2]);
  if (!Number.isFinite(iterations) || iterations <= 0) return false;
  const salt = unb64(parts[3]);
  const expected = unb64(parts[4]);
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256
  ));
  if (bits.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
  return diff === 0;
}

// ---------- 环境变量账号（兜底） ----------
export function envAccounts(env) {
  const accounts = new Map();
  if (env.ADMIN_USERNAME && env.ADMIN_PASSWORD) {
    accounts.set(env.ADMIN_USERNAME, {
      username: env.ADMIN_USERNAME,
      password: env.ADMIN_PASSWORD,
      role: "admin",
      permissions: [...ALL_PERMISSIONS],
      displayName: "环境变量管理员",
      fromEnv: true,
      disabled: false,
    });
  }
  if (env.VIEWER_USERNAME && env.VIEWER_PASSWORD) {
    accounts.set(env.VIEWER_USERNAME, {
      username: env.VIEWER_USERNAME,
      password: env.VIEWER_PASSWORD,
      role: "viewer",
      permissions: [...ROLE_PERMISSIONS.viewer],
      displayName: "环境变量只读",
      fromEnv: true,
      disabled: false,
    });
  }
  if (env.USERS_JSON) {
    try {
      const extra = JSON.parse(env.USERS_JSON);
      for (const [user, pass] of Object.entries(extra)) {
        if (user && typeof pass === "string" && pass || typeof pass === "object") {
          if (typeof pass === "string") {
            accounts.set(user, { username: user, password: pass, role: "viewer", permissions: [...ROLE_PERMISSIONS.viewer], displayName: "", fromEnv: true, disabled: false });
          } else if (pass && typeof pass === "object") {
            accounts.set(user, { username: user, password: pass.password, role: pass.role || "viewer", permissions: pass.permissions || ROLE_PERMISSIONS[pass.role || "viewer"], displayName: pass.displayName || "", fromEnv: true, disabled: false });
          }
        }
      }
    } catch (e) {
      console.error("USERS_JSON 解析失败", e);
    }
  }
  return accounts;
}

// 统一把 D1 user 行转成登录主体
export function userFromRow(row) {
  let perms = [];
  try { perms = JSON.parse(row.permissions || "[]"); } catch {}
  return {
    username: row.username,
    role: row.role,
    permissions: permissionsForRole(row.role, perms),
    displayName: row.display_name || "",
    disabled: !!row.disabled,
    fromEnv: false,
  };
}
