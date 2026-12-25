// 控制台账号与凭证：全部来自 Worker 环境变量，不开放注册
//   ADMIN_USERNAME / ADMIN_PASSWORD       —— 管理员（可管理通道、标记已读）
//   VIEWER_USERNAME / VIEWER_PASSWORD     —— 普通只读用户（可选）
//   USERS_JSON                            —— 可选：{"用户名":"密码", ...} 其余只读用户
// 新增/改密码：在 Cloudflare Dashboard 或 `wrangler secret put` 环境变量里改，改完重新部署/等待生效即可

export function getAccounts(env) {
  const accounts = new Map();
  if (env.ADMIN_USERNAME && env.ADMIN_PASSWORD) {
    accounts.set(env.ADMIN_USERNAME, { password: env.ADMIN_PASSWORD, role: "admin" });
  }
  if (env.VIEWER_USERNAME && env.VIEWER_PASSWORD) {
    accounts.set(env.VIEWER_USERNAME, { password: env.VIEWER_PASSWORD, role: "viewer" });
  }
  if (env.USERS_JSON) {
    try {
      const extra = JSON.parse(env.USERS_JSON);
      for (const [user, pass] of Object.entries(extra)) {
        if (user && typeof pass === "string" && pass) accounts.set(user, { password: pass, role: "viewer" });
      }
    } catch (e) {
      console.error("USERS_JSON 解析失败", e);
    }
  }
  return accounts;
}

export const SESSION_COOKIE = "wi_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 3600;

export function sessionCookie(token, env, secure = true) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(secure = true) {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` + (secure ? "; Secure" : "");
}
