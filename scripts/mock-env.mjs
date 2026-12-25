// 内存版 env（D1 + R2 + ASSETS），供本地自测使用
export function makeD1() {
  const tables = {
    channels: [], messages: [], attachments: [], sessions: [], audit_logs: [], users: [],
    ai_providers: [], ai_conversations: [], ai_messages: [], ai_attachments: [], ai_attachment_chunks: [],
  };
  let seq = { messages: 0, audit_logs: 0, users: 0, ai_messages: 0 };
  const clone = (o) => (o === undefined || o === null) ? null : JSON.parse(JSON.stringify(o));
  function run(sql, args = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    if (/^INSERT INTO channels/i.test(s)) {
      const [id, name, slug, secret, description, ft, fe, st, sc, created] = args;
      if (tables.channels.some((c) => c.slug === slug)) throw new Error("UNIQUE constraint failed: channels.slug");
      tables.channels.push({ id, name, slug, secret, description, forward_telegram: ft, forward_email: fe, storage_type: st || "disabled", storage_config: sc || "{}", created_at: created, last_seen_at: 0 });
      return { success: true, meta: { changes: 1 } };
    }
    if (/^INSERT INTO messages/i.test(s)) {
      const [channel_id, user_id, content, content_type, payload, delivery_id, received_at] = args;
      if (tables.messages.some((x) => x.channel_id === channel_id && x.delivery_id === delivery_id)) throw new Error("UNIQUE constraint failed: messages.channel_id, messages.delivery_id");
      const id = ++seq.messages;
      tables.messages.push({ id, channel_id, user_id, content, content_type, payload, delivery_id, attachments: 0, reply_to: null, received_at, is_read: 0 });
      return { success: true, meta: { changes: 1, last_row_id: id } };
    }
    if (/^INSERT INTO attachments/i.test(s)) {
      const [id, message_id, channel_id, filename, content_type, size, r2_key, url, provider, created_at] = args;
      tables.attachments.push({ id, message_id, channel_id, filename, content_type, size, r2_key: r2_key || "", url: url || "", provider: provider || "r2", created_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (/^INSERT INTO sessions/i.test(s)) {
      const [token_hash, username, role, created_at, expires_at] = args;
      tables.sessions.push({ token_hash, username, role, created_at, expires_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (/^INSERT INTO audit_logs/i.test(s)) {
      const [actor, action, target, detail, created_at] = args;
      tables.audit_logs.push({ id: ++seq.audit_logs, actor, action, target, detail, created_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (/^INSERT INTO users/i.test(s)) {
      const [username, password_hash, display_name, role, permissions, created_at, updated_at] = args;
      if (tables.users.some((u) => u.username === username)) throw new Error("UNIQUE constraint failed: users.username");
      const id = ++seq.users;
      tables.users.push({ id, username, password_hash, display_name, role, permissions, disabled: 0, created_at, updated_at, last_login_at: 0 });
      return { success: true, meta: { changes: 1, last_row_id: id } };
    }
    if (/^INSERT INTO ai_providers/i.test(s)) {
      const [id, name, type, base_url, api_key, models, enabled, created_at, updated_at] = args;
      tables.ai_providers.push({ id, name, type, base_url, api_key, models, enabled, created_at, updated_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (/^INSERT INTO ai_conversations/i.test(s)) {
      const [id, title, provider_id, model, channel_ids, settings, created_by, created_at, updated_at] = args;
      tables.ai_conversations.push({ id, title, provider_id, model, channel_ids, settings, created_by, created_at, updated_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (/^INSERT INTO ai_messages/i.test(s)) {
      if (/attachment_ids/i.test(s)) {
        const [conversation_id, role, content, attachment_ids, created_at] = args;
        const id = ++seq.ai_messages;
        tables.ai_messages.push({ id, conversation_id, role, content, reasoning: "", attachment_ids, provider_id: "", model: "", usage: "{}", error: "", created_at });
        return { success: true, meta: { changes: 1, last_row_id: id } };
      }
      const [conversation_id, role, content, provider_id, model, created_at] = args;
      const id = ++seq.ai_messages;
      tables.ai_messages.push({ id, conversation_id, role, content, reasoning: "", attachment_ids: "[]", provider_id, model, usage: "{}", error: "", created_at });
      return { success: true, meta: { changes: 1, last_row_id: id } };
    }
    if (/^INSERT INTO ai_attachments/i.test(s)) {
      const [id, conversation_id, filename, content_type, size, chunks, created_at] = args;
      tables.ai_attachments.push({ id, conversation_id, filename, content_type, size, chunks, created_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (/^INSERT INTO ai_attachment_chunks/i.test(s)) {
      const [attachment_id, idx, data] = args;
      tables.ai_attachment_chunks.push({ attachment_id, idx, data });
      return { success: true, meta: { changes: 1 } };
    }
    if (/^UPDATE ai_providers SET/i.test(s)) {
      const [name, type, base_url, api_key, models, enabled, updated_at, id] = args;
      const p = tables.ai_providers.find((x) => x.id === id);
      if (p) Object.assign(p, { name, type, base_url, api_key, models, enabled, updated_at });
      return { success: true, meta: { changes: p ? 1 : 0 } };
    }
    if (/^UPDATE ai_conversations SET title=\?, provider_id=\?, model=\?, channel_ids=\?, settings=\?, updated_at=\? WHERE id=\?/i.test(s)) {
      const [title, provider_id, model, channel_ids, settings, updated_at, id] = args;
      const c = tables.ai_conversations.find((x) => x.id === id);
      if (c) Object.assign(c, { title, provider_id, model, channel_ids, settings, updated_at });
      return { success: true, meta: { changes: c ? 1 : 0 } };
    }
    if (/^UPDATE ai_conversations SET provider_id=\?, model=\?, channel_ids=\?, settings=\?, updated_at=\? WHERE id=\?/i.test(s)) {
      const [provider_id, model, channel_ids, settings, updated_at, id] = args;
      const c = tables.ai_conversations.find((x) => x.id === id);
      if (c) Object.assign(c, { provider_id, model, channel_ids, settings, updated_at });
      return { success: true, meta: { changes: c ? 1 : 0 } };
    }
    if (/^UPDATE ai_conversations SET title=\? WHERE id=\?/i.test(s)) {
      const [title, id] = args;
      const c = tables.ai_conversations.find((x) => x.id === id);
      if (c) c.title = title;
      return { success: true, meta: { changes: c ? 1 : 0 } };
    }
    if (/^UPDATE ai_conversations SET updated_at=\? WHERE id=\?/i.test(s)) {
      const [updated_at, id] = args;
      const c = tables.ai_conversations.find((x) => x.id === id);
      if (c) c.updated_at = updated_at;
      return { success: true, meta: { changes: c ? 1 : 0 } };
    }
    if (/^UPDATE ai_messages SET error=\? WHERE id=\?/i.test(s)) {
      const [error, id] = args;
      const m2 = tables.ai_messages.find((x) => x.id === Number(id));
      if (m2) m2.error = error;
      return { success: true, meta: { changes: m2 ? 1 : 0 } };
    }
    if (/^UPDATE ai_messages SET content=\?, reasoning=\?, usage=\? WHERE id=\?/i.test(s)) {
      const [content, reasoning, usage, id] = args;
      const m2 = tables.ai_messages.find((x) => x.id === Number(id));
      if (m2) Object.assign(m2, { content, reasoning, usage });
      return { success: true, meta: { changes: m2 ? 1 : 0 } };
    }
    if (/^DELETE FROM ai_messages WHERE conversation_id/i.test(s)) {
      const [cid] = args; tables.ai_messages = tables.ai_messages.filter((x) => x.conversation_id !== cid);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM ai_attachment_chunks WHERE attachment_id IN/i.test(s)) {
      const ids = args; tables.ai_attachment_chunks = tables.ai_attachment_chunks.filter((x) => !ids.includes(x.attachment_id));
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM ai_attachments WHERE conversation_id/i.test(s)) {
      const [cid] = args; tables.ai_attachments = tables.ai_attachments.filter((x) => x.conversation_id !== cid);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM ai_conversations WHERE id/i.test(s)) {
      const [id] = args; tables.ai_conversations = tables.ai_conversations.filter((x) => x.id !== id);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM ai_providers WHERE id/i.test(s)) {
      const [id] = args; tables.ai_providers = tables.ai_providers.filter((x) => x.id !== id);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^UPDATE channels SET last_seen_at/i.test(s)) {
      const [ts, id] = args;
      const c = tables.channels.find((x) => x.id === id); if (c) c.last_seen_at = ts;
      return { success: true, meta: { changes: c ? 1 : 0 } };
    }
    if (/^UPDATE channels SET secret/i.test(s)) {
      const [secret, id] = args;
      const c = tables.channels.find((x) => x.id === id); if (c) c.secret = secret;
      return { success: true, meta: { changes: c ? 1 : 0 } };
    }
    if (/^UPDATE channels SET name=\?, slug=\?, description=\?, forward_telegram=\?, forward_email=\?, storage_type=\?, storage_config=\? WHERE id=\?/i.test(s)) {
      const [name, slug, description, ft, fe, st, sc, id] = args;
      const c = tables.channels.find((x) => x.id === id);
      if (c) Object.assign(c, { name, slug, description, forward_telegram: ft, forward_email: fe, storage_type: st, storage_config: sc });
      return { success: true, meta: { changes: c ? 1 : 0 } };
    }
    if (/^UPDATE messages SET attachments/i.test(s)) {
      const [n, id] = args; const m2 = tables.messages.find((x) => x.id === id); if (m2) m2.attachments = n;
      return { success: true, meta: { changes: 1 } };
    }
    if (/^UPDATE messages SET is_read/i.test(s)) {
      const [v, id] = args; const m2 = tables.messages.find((x) => x.id === id); if (m2) m2.is_read = v;
      return { success: true, meta: { changes: 1 } };
    }
    if (/^UPDATE users SET last_login_at/i.test(s)) {
      const [t, id] = args; const u = tables.users.find((x) => x.id === id); if (u) u.last_login_at = t;
      return { success: true, meta: { changes: 1 } };
    }
    if (/^UPDATE users SET password_hash=\?, display_name=\?, role=\?, permissions=\?, disabled=\?, updated_at=\? WHERE username=\?/i.test(s)) {
      const [hash, dn, role, perms, disabled, updated, username] = args;
      const u = tables.users.find((x) => x.username === username);
      if (u) Object.assign(u, { password_hash: hash, display_name: dn, role, permissions: perms, disabled, updated_at: updated });
      return { success: true, meta: { changes: u ? 1 : 0 } };
    }
    if (/^DELETE FROM sessions WHERE username/i.test(s)) {
      const [u] = args; tables.sessions = tables.sessions.filter((x) => x.username !== u);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM sessions/i.test(s)) {
      const [h] = args; tables.sessions = tables.sessions.filter((x) => x.token_hash !== h);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM messages WHERE channel_id/i.test(s)) {
      const [cid] = args; tables.messages = tables.messages.filter((x) => x.channel_id !== cid);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM messages WHERE id/i.test(s)) {
      const [id] = args; tables.messages = tables.messages.filter((x) => x.id !== Number(id));
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM attachments WHERE channel_id/i.test(s)) {
      const [cid] = args; tables.attachments = tables.attachments.filter((x) => x.channel_id !== cid);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM attachments WHERE message_id/i.test(s)) {
      const [id] = args; tables.attachments = tables.attachments.filter((x) => x.message_id !== Number(id));
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM channels WHERE id/i.test(s)) {
      const [id] = args; tables.channels = tables.channels.filter((x) => x.id !== id);
      return { success: true, meta: { changes: 1 } };
    }
    if (/^DELETE FROM users WHERE username/i.test(s)) {
      const [u] = args; tables.users = tables.users.filter((x) => x.username !== u);
      return { success: true, meta: { changes: 1 } };
    }
    throw new Error("内存 D1 未实现 SQL: " + s);
  }

  const firstHandlers = [
    [/^SELECT \* FROM channels WHERE slug\s*=\s*\?/i, (a) => tables.channels.find((x) => x.slug === a[0])],
    [/^SELECT \* FROM channels WHERE id\s*=\s*\?/i, (a) => tables.channels.find((x) => x.id === a[0])],
    [/^SELECT \* FROM users WHERE username\s*=\s*\?/i, (a) => tables.users.find((x) => x.username === a[0])],
    [/^SELECT \* FROM users WHERE id\s*=\s*\?/i, (a) => tables.users.find((x) => x.id === Number(a[0]))],
    [/^SELECT id FROM messages WHERE channel_id=\? AND delivery_id=\?/i, (a) => tables.messages.find((x) => x.channel_id === a[0] && x.delivery_id === a[1])],
    [/^SELECT \* FROM sessions WHERE token_hash=\?/i, (a) => tables.sessions.find((x) => x.token_hash === a[0])],
    [/^SELECT \* FROM messages WHERE id=\?/i, (a) => tables.messages.find((x) => x.id === Number(a[0]))],
    [/^SELECT \* FROM attachments WHERE id=\?/i, (a) => tables.attachments.find((x) => x.id === a[0])],
    [/^SELECT id FROM channels WHERE slug=\? AND id<>\?/i, (a) => tables.channels.find((x) => x.slug === a[0] && x.id !== a[1])],
    [/^SELECT id FROM channels WHERE slug=\?/i, (a) => tables.channels.find((x) => x.slug === a[0])],
    [/^SELECT id FROM users WHERE username=\?/i, (a) => tables.users.find((x) => x.username === a[0])],
    [/^SELECT \* FROM ai_providers WHERE id\s*=\s*\?/i, (a) => tables.ai_providers.find((x) => x.id === a[0])],
    [/^SELECT \* FROM ai_conversations WHERE id\s*=\s*\?/i, (a) => tables.ai_conversations.find((x) => x.id === a[0])],
    [/^SELECT \* FROM ai_attachments WHERE id\s*=\s*\?/i, (a) => tables.ai_attachments.find((x) => x.id === a[0])],
  ];
  function first(sql, args = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    for (const [re, fn] of firstHandlers) {
      if (re.test(s)) return clone(fn(args)) || null;
    }
    if (/^SELECT COUNT\(\*\) AS n FROM \(/i.test(s)) return { n: all(sql.replace(/^SELECT COUNT\(\*\) AS n FROM \((.*)\)$/i, "$1"), args).length };
    throw new Error("内存 D1 未实现 first: " + s);
  }
  function all(sql, args = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    if (/^SELECT c\.\*, \(SELECT COUNT\(\*\) FROM messages m WHERE m\.channel_id=c\.id\) AS message_count/i.test(s)) {
      return tables.channels.map((c) => ({ ...clone(c),
        message_count: tables.messages.filter((x) => x.channel_id === c.id).length,
        unread: tables.messages.filter((x) => x.channel_id === c.id && !x.is_read).length,
      }));
    }
    if (/^SELECT id, name, slug FROM channels WHERE id IN/i.test(s)) {
      const ids = args;
      return clone(tables.channels.filter((c) => ids.includes(c.id))).map((c) => ({ id: c.id, name: c.name, slug: c.slug }));
    }
    if (/^SELECT id, name, slug FROM channels/i.test(s)) return clone(tables.channels).sort((a, b) => b.created_at - a.created_at);
    if (/^SELECT \* FROM users ORDER BY id/i.test(s)) return clone(tables.users).sort((a, b) => a.id - b.id);
    if (/^SELECT user_id, COUNT\(\*\) AS total/i.test(s)) {
      const rows = new Map();
      for (const x of tables.messages.filter((t) => t.channel_id === args[0])) {
        const r = rows.get(x.user_id) || { user_id: x.user_id, total: 0, unread: 0, last_at: 0 };
        r.total++; if (!x.is_read) r.unread++; r.last_at = Math.max(r.last_at, x.received_at);
        rows.set(x.user_id, r);
      }
      return [...rows.values()].sort((a, b) => b.last_at - a.last_at);
    }
    if (/^SELECT \* FROM messages WHERE 1=1/i.test(s)) {
      let rows = tables.messages.slice();
      let i = 0;
      if (/ AND channel_id=\?/.test(s)) { const cid = args[i++]; rows = rows.filter((x) => x.channel_id === cid); }
      if (/ AND user_id=\?/.test(s)) { const uid = args[i++]; rows = rows.filter((x) => x.user_id === uid); }
      if (/ AND content LIKE \?/.test(s)) { const pat = String(args[i++]).replace(/%/g, ""); rows = rows.filter((x) => x.content.includes(pat)); }
      rows.sort((a, b) => b.received_at - a.received_at || b.id - a.id);
      const lim = args[i++]; const off = args[i++];
      return clone(rows.slice(off, off + lim));
    }
    if (/^SELECT id, message_id, filename, content_type, size, url, provider FROM attachments WHERE message_id IN/i.test(s)) {
      return clone(tables.attachments.filter((x) => args.includes(x.message_id)))
        .map((a) => ({ id: a.id, message_id: a.message_id, filename: a.filename, content_type: a.content_type, size: a.size, url: a.url, provider: a.provider }));
    }
    if (/^SELECT id, message_id, filename, content_type, size FROM attachments WHERE message_id IN/i.test(s)) {
      return clone(tables.attachments.filter((x) => args.includes(x.message_id)))
        .map((a) => ({ id: a.id, message_id: a.message_id, filename: a.filename, content_type: a.content_type, size: a.size }));
    }
    if (/^SELECT r2_key FROM attachments WHERE message_id=\?/i.test(s)) return clone(tables.attachments.filter((x) => x.message_id === Number(args[0])));
    if (/^SELECT r2_key, provider FROM attachments WHERE channel_id=\?/i.test(s)) return clone(tables.attachments.filter((x) => x.channel_id === args[0]));
    if (/^SELECT r2_key, provider FROM attachments WHERE message_id=\?/i.test(s)) return clone(tables.attachments.filter((x) => x.message_id === Number(args[0])));
    if (/^SELECT \* FROM attachments WHERE message_id=\?/i.test(s)) return clone(tables.attachments.filter((x) => x.message_id === Number(args[0])));
    if (/^SELECT \* FROM audit_logs/i.test(s)) return clone(tables.audit_logs).sort((a, b) => b.id - a.id).slice(0, 100);
    if (/^SELECT channel_id, user_id FROM messages WHERE channel_id IN/i.test(s)) {
      const ids = args.slice(0, -1); const lim = args[args.length - 1];
      return clone(tables.messages.filter((m) => ids.includes(m.channel_id)).sort((a, b) => b.received_at - a.received_at || b.id - a.id).slice(0, lim))
        .map((m) => ({ channel_id: m.channel_id, user_id: m.user_id }));
    }
    if (/^SELECT id, channel_id, user_id, content, content_type, attachments, received_at FROM messages WHERE channel_id IN/i.test(s)) {
      const ids = args.slice(0, -1); const lim = args[args.length - 1];
      return clone(tables.messages.filter((m) => ids.includes(m.channel_id)).sort((a, b) => b.received_at - a.received_at || b.id - a.id).slice(0, lim))
        .map((m) => ({ id: m.id, channel_id: m.channel_id, user_id: m.user_id, content: m.content, content_type: m.content_type, attachments: m.attachments, received_at: m.received_at }));
    }
    if (/^SELECT \* FROM ai_providers ORDER BY created_at ASC/i.test(s)) return clone(tables.ai_providers).sort((a, b) => a.created_at - b.created_at);
    if (/^SELECT c\.\*, \(SELECT COUNT\(\*\) FROM ai_messages m WHERE m\.conversation_id=c\.id\) AS message_count FROM ai_conversations c WHERE c\.created_by=\?/i.test(s)) {
      return clone(tables.ai_conversations.filter((c) => c.created_by === args[0]).sort((a, b) => b.updated_at - a.updated_at))
        .map((c) => ({ ...c, message_count: tables.ai_messages.filter((m) => m.conversation_id === c.id).length }));
    }
    if (/^SELECT \* FROM ai_messages WHERE conversation_id=\? ORDER BY id ASC/i.test(s)) {
      return clone(tables.ai_messages.filter((m) => m.conversation_id === args[0]).sort((a, b) => a.id - b.id).slice(0, args[1] ?? 1000));
    }
    if (/^SELECT \* FROM ai_messages WHERE conversation_id=\? AND id<\? ORDER BY id DESC LIMIT \?/i.test(s)) {
      return clone(tables.ai_messages.filter((m) => m.conversation_id === args[0] && m.id < Number(args[1])).sort((a, b) => b.id - a.id).slice(0, args[2]));
    }
    if (/^SELECT id, filename, content_type, size FROM ai_attachments WHERE id IN/i.test(s)) {
      return clone(tables.ai_attachments.filter((a) => args.includes(a.id)))
        .map((a) => ({ id: a.id, filename: a.filename, content_type: a.content_type, size: a.size }));
    }
    if (/^SELECT data FROM ai_attachment_chunks WHERE attachment_id=\? ORDER BY idx ASC/i.test(s)) {
      return clone(tables.ai_attachment_chunks.filter((c) => c.attachment_id === args[0]).sort((a, b) => a.idx - b.idx)).map((c) => ({ data: c.data }));
    }
    if (/^SELECT id FROM ai_attachments WHERE conversation_id=\?/i.test(s)) {
      return tables.ai_attachments.filter((a) => a.conversation_id === args[0]).map((a) => ({ id: a.id }));
    }
    throw new Error("内存 D1 未实现 all: " + s);
  }
  return {
    run, first, all, _tables: tables,
    prepare(sql) {
      const make = (args) => ({
        bind: (...a) => make(a),
        first: async () => first(sql, args),
        all: async () => ({ results: all(sql, args) }),
        run: async () => run(sql, args),
      });
      return make([]);
    },
    async batch(stmts) {
      const out = [];
      for (const st of stmts) out.push(await st.run());
      return out;
    },
  };
}

export function makeEnv(d1) {
  const store = new Map();
  return {
    DB: d1,
    BUCKET: {
      async put(key, bytes) { store.set(key, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); },
      async get(key) { const b = store.get(key); return b ? { body: b, httpMetadata: {} } : null; },
      async delete(key) { store.delete(key); },
    },
    ASSETS: { async fetch() { return new Response("<!doctype html><title>webhook inbox</title>", { headers: { "content-type": "text/html" } }); } },
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "admin-pass-123",
    VIEWER_USERNAME: "viewer",
    VIEWER_PASSWORD: "viewer-pass-123",
    USERS_JSON: JSON.stringify({ alice: "alice-pass-123" }),
    STORAGE_TYPE: "disabled",
    _store: store,
  };
}

