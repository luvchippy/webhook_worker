// Cloudflare Worker 入口
// 路由：
//   POST /hooks/:slug             Webhook 接收（HMAC 签名，无需登录）
//   GET  /api/*                   控制台 API（需登录，除 /api/login）
//   GET  /api/ai/*                AI 对话、提供商、对话记录、截图附件
//   GET  /                        控制台页面（[assets] 配置处理 client/ 目录）

import { json } from "./util.js";
import { handleWebhook } from "./webhook.js";
import {
  requireAuth, handleLogin, handleLogout, handleMe, handleChannels, handleRotateSecret,
  handleMessages, handleMessageAction, handleAttachment, handleFile, handleAudit, handleUsers,
} from "./api.js";
import {
  handleAiProviders, handleAiConversations, handleAiContextPreview, handleAiAttachments,
} from "./ai-api.js";
import { runChat } from "./ai.js";

export default {
  async fetch(request, env, ctx) {
    env.ctx = ctx;
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path.startsWith("/hooks/") && request.method === "POST") {
        const slug = decodeURIComponent(path.slice("/hooks/".length)).replace(/\/+$/, "");
        if (!slug) return json({ ok: false, error: "missing channel slug" }, 400);
        return await handleWebhook(request, env, slug);
      }

      if (path === "/api/login" && request.method === "POST") return await handleLogin(env, request);

      if (path.startsWith("/api/")) {
        const user = await requireAuth(env, request);
        if (!user) return json({ ok: false, error: "unauthorized" }, 401);

        if (path === "/api/logout" && request.method === "POST") return await handleLogout(env, request, user);
        if (path === "/api/me" && request.method === "GET") return await handleMe(env, request, user);
        if (path === "/api/channels" || path === "/api/channels/") return await handleChannels(env, request, user);
        if (path === "/api/messages/users" && request.method === "GET") return await handleMessages(env, request, user);
        if (path === "/api/messages" && request.method === "GET") return await handleMessages(env, request, user);
        if (path === "/api/audit" && request.method === "GET") return await handleAudit(env, user);
        if (path === "/api/users" || path === "/api/users/") return await handleUsers(env, request, user);

        // ---- AI ----
        if (path === "/api/ai/chat" && request.method === "POST") {
          if (!(user.permissions || []).includes("ai.chat")) return json({ ok: false, error: "forbidden: 需要权限 ai.chat" }, 403);
          let body;
          try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
          return await runChat(env, user, body);
        }
        if (path.startsWith("/api/ai/providers")) return await handleAiProviders(env, request, user);
        if (path.startsWith("/api/ai/conversations")) return await handleAiConversations(env, request, user);
        if (path === "/api/ai/context-preview" && request.method === "GET") return await handleAiContextPreview(env, request, user);
        if (path.startsWith("/api/ai/attachments")) return await handleAiAttachments(env, request, user);

        let m;
        if ((m = path.match(/^\/api\/channels\/([^/]+)\/rotate-secret$/)) && request.method === "POST") {
          return await handleRotateSecret(env, user, decodeURIComponent(m[1]));
        }
        if ((m = path.match(/^\/api\/messages\/(\d+)\/(read|unread|delete)$/)) && request.method === "POST") {
          return await handleMessageAction(env, request, user, Number(m[1]), m[2]);
        }
        if ((m = path.match(/^\/api\/attachments\/([^/]+)$/)) && request.method === "GET") {
          return await handleAttachment(env, request, user, decodeURIComponent(m[1]));
        }
        if ((m = path.match(/^\/api\/files\/(.+)$/)) && request.method === "GET") {
          return await handleFile(env, request, user, decodeURIComponent(m[1]));
        }
        return json({ ok: false, error: "not found" }, 404);
      }

      if (path === "/" || path === "/index.html") {
        const url2 = new URL(request.url);
        url2.pathname = "/index.html";
        const asset = await env.ASSETS?.fetch(new Request(url2.toString(), request));
        if (asset) return asset;
      }
      if (env.ASSETS) {
        const asset = await env.ASSETS.fetch(request);
        if (asset.status !== 404) return asset;
      }
      return new Response("Not found", { status: 404 });
    } catch (e) {
      console.error("unhandled", e && e.stack ? e.stack : e);
      return json({ ok: false, error: "internal error" }, 500);
    }
  },
};
