// Cloudflare Pages Function: login + shared store for the FMS stands team app.
// Public:  POST /api/login {name, password} -> {token, me}
// Signed in (Authorization: Bearer <token>):
//   GET /api/me   GET /api/all   PUT|DELETE /api/items/:col/:id
//   POST /api/logout   POST /api/password {old, new}
// Rescue:  POST /api/admin/reset {name, password} with header x-team-key = TEAM_KEY secret
// Tables are created on first use (users, sessions, items).

const COLS = ["products", "orders", "partners", "tasks", "settings", "sellers", "prints", "stock"];
const EDIT_ALL = Object.fromEntries(COLS.map((c) => [c, "edit"]));

// Who can do what. "edit" = add/change/delete, "view" = read only.
// For now everyone can edit everything; Filip will set real roles later.
const ACCOUNTS = {
  "Filip": { role: "admin", perms: EDIT_ALL },
  "Simon": { role: "member", perms: EDIT_ALL },
  "Matúš": { role: "member", perms: EDIT_ALL },
};

// Starting passwords (PBKDF2-SHA256, 100k rounds). Only used when the account does not exist yet.
// Each person should change theirs in the app after first login.
const SEEDS = {
  "Filip": {
    "salt": "fa9da51b2d464eb8b7a5c576cee0c307",
    "hash": "e5b632561d971ea09fc656b44eaa68745fc645c1aed7938b443a9991153d1eed"
  },
  "Simon": {
    "salt": "174830dc302b32e4c3ab6e0938e4508a",
    "hash": "bce50537e4d5ef50d78b630397d6e0de2245bcc3b6500fe72a5f63cbfc337703"
  },
  "Matúš": {
    "salt": "0615fc2a18db0ba06f9b74bb7a73bfa3",
    "hash": "df3a53f6916d5e9a8c7ed911c704d1593c4257c4819a3badf9fd4b4aedfd4e07"
  }
};

const ITER = 100000, SESSION_DAYS = 60, MAX_FAILS = 8, LOCK_MIN = 15;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function pbkdf2(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unhex(saltHex), iterations: ITER }, key, 256));
}
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const same = (a, b) => a.length === b.length && [...a].reduce((d, c, i) => d | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

let ready = false;
async function setup(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS items (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (col, id))"),
    db.prepare("CREATE TABLE IF NOT EXISTS users (name TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0)"),
    db.prepare("CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, name TEXT NOT NULL, expires INTEGER NOT NULL)"),
  ]);
  await db.batch(Object.entries(SEEDS).map(([name, s]) =>
    db.prepare("INSERT OR IGNORE INTO users (name, salt, hash) VALUES (?1, ?2, ?3)").bind(name, s.salt, s.hash)));
  ready = true;
}
const me = (name) => ({ name, ...(ACCOUNTS[name] || { role: "member", perms: {} }) });

async function signedIn(request, db) {
  const m = (request.headers.get("authorization") || "").match(/^Bearer ([a-f0-9]{64})$/);
  if (!m) return null;
  const row = await db.prepare("SELECT name, expires FROM sessions WHERE token_hash = ?1").bind(await sha(m[1])).first();
  if (!row || row.expires < Date.now() || !ACCOUNTS[row.name]) return null;
  return row.name;
}
async function newSession(db, name) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await db.prepare("DELETE FROM sessions WHERE expires < ?1").bind(Date.now()).run();
  await db.prepare("INSERT INTO sessions (token_hash, name, expires) VALUES (?1, ?2, ?3)")
    .bind(await sha(token), name, Date.now() + SESSION_DAYS * 864e5).run();
  return token;
}
async function setPassword(db, name, password) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  await db.prepare("UPDATE users SET salt = ?2, hash = ?3, fails = 0, locked_until = 0 WHERE name = ?1")
    .bind(name, salt, await pbkdf2(password, salt)).run();
}
async function body(request) { try { return await request.json(); } catch { return {}; } }

export async function onRequest({ request, env, params }) {
  if (!env.DB) return json({ error: "no database bound" }, 500);
  const db = env.DB;
  await setup(db);
  const path = params.path || [];
  const method = request.method;
  const route = method + " " + path.join("/");

  if (route === "POST login") {
    const { name, password } = await body(request);
    const u = typeof name === "string" && await db.prepare("SELECT * FROM users WHERE name = ?1").bind(name).first();
    if (!u || !ACCOUNTS[name]) return json({ error: "Wrong name or password" }, 401);
    if (u.locked_until > Date.now()) return json({ error: `Too many tries. Wait ${LOCK_MIN} minutes.` }, 429);
    if (typeof password !== "string" || !same(await pbkdf2(password, u.salt), u.hash)) {
      const fails = u.fails + 1;
      await db.prepare("UPDATE users SET fails = ?2, locked_until = ?3 WHERE name = ?1")
        .bind(name, fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS ? Date.now() + LOCK_MIN * 6e4 : 0).run();
      return json({ error: "Wrong name or password" }, 401);
    }
    await db.prepare("UPDATE users SET fails = 0, locked_until = 0 WHERE name = ?1").bind(name).run();
    return json({ token: await newSession(db, name), me: me(name) });
  }

  if (route === "POST admin/reset") {
    if (!env.TEAM_KEY || request.headers.get("x-team-key") !== env.TEAM_KEY) return json({ error: "no" }, 401);
    const { name, password } = await body(request);
    if (!ACCOUNTS[name] || typeof password !== "string" || password.length < 6) return json({ error: "bad input" }, 400);
    await setPassword(db, name, password);
    await db.prepare("DELETE FROM sessions WHERE name = ?1").bind(name).run();
    return json({ ok: true });
  }

  const user = await signedIn(request, db);
  if (!user) return json({ error: "sign in" }, 401);
  const perms = ACCOUNTS[user].perms;

  if (route === "GET me") return json(me(user));

  if (route === "POST logout") {
    const t = (request.headers.get("authorization") || "").slice(7);
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(await sha(t)).run();
    return json({ ok: true });
  }

  if (route === "POST password") {
    const b = await body(request);
    const u = await db.prepare("SELECT salt, hash FROM users WHERE name = ?1").bind(user).first();
    if (typeof b.old !== "string" || !same(await pbkdf2(b.old, u.salt), u.hash)) return json({ error: "Old password is wrong" }, 400);
    if (typeof b.new !== "string" || b.new.length < 6) return json({ error: "New password needs at least 6 characters" }, 400);
    await setPassword(db, user, b.new);
    return json({ ok: true });
  }

  if (route === "GET all") {
    const { results } = await db.prepare("SELECT col, id, data FROM items").all();
    const out = Object.fromEntries(COLS.map((c) => [c, []]));
    for (const r of results) if (out[r.col] && perms[r.col]) out[r.col].push({ ...JSON.parse(r.data), id: r.id });
    return json(out);
  }

  if (path[0] === "items" && path.length === 3 && COLS.includes(path[1])) {
    const [, col, id] = path;
    if (perms[col] !== "edit") return json({ error: "You can't change this" }, 403);
    if (id.length > 80) return json({ error: "bad id" }, 400);
    if (method === "PUT") {
      const text = await request.text();
      if (text.length > 20000) return json({ error: "too big" }, 413);
      let data;
      try { data = JSON.parse(text); } catch { return json({ error: "bad json" }, 400); }
      data.editedBy = user; data.editedAt = Date.now();
      if (col === "orders" && !data.addedBy) data.addedBy = user;
      await db.prepare(
        "INSERT INTO items (col, id, data, updated) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(col, id) DO UPDATE SET data = ?3, updated = ?4"
      ).bind(col, id, JSON.stringify(data), Date.now()).run();
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await db.prepare("DELETE FROM items WHERE col = ?1 AND id = ?2").bind(col, id).run();
      return json({ ok: true });
    }
  }
  return json({ error: "not found" }, 404);
}
