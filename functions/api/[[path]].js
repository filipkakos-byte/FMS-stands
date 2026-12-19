// Cloudflare Pages Function: tiny shared store for the team app.
// Routes:  GET /api/all   PUT /api/items/:col/:id   DELETE /api/items/:col/:id
// Storage: D1 table `items` (see schema.sql). Auth: header x-team-key must match the TEAM_KEY secret.

const COLS = new Set(["products", "orders", "partners", "tasks", "settings"]);
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequest({ request, env, params }) {
  if (!env.DB) return json({ error: "no database bound" }, 500);
  if (env.TEAM_KEY && request.headers.get("x-team-key") !== env.TEAM_KEY) return json({ error: "wrong passcode" }, 401);

  const path = params.path || [];
  const method = request.method;

  if (method === "GET" && path[0] === "all") {
    const { results } = await env.DB.prepare("SELECT col, id, data FROM items").all();
    const out = { products: [], orders: [], partners: [], tasks: [], settings: [] };
    for (const r of results) if (out[r.col]) out[r.col].push({ ...JSON.parse(r.data), id: r.id });
    return json(out);
  }

  if (path[0] === "items" && path.length === 3 && COLS.has(path[1])) {
    const [, col, id] = path;
    if (id.length > 80) return json({ error: "bad id" }, 400);
    if (method === "PUT") {
      const text = await request.text();
      if (text.length > 20000) return json({ error: "too big" }, 413);
      let data;
      try { data = JSON.parse(text); } catch { return json({ error: "bad json" }, 400); }
      await env.DB.prepare(
        "INSERT INTO items (col, id, data, updated) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(col, id) DO UPDATE SET data = ?3, updated = ?4"
      ).bind(col, id, JSON.stringify(data), Date.now()).run();
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM items WHERE col = ?1 AND id = ?2").bind(col, id).run();
      return json({ ok: true });
    }
  }
  return json({ error: "not found" }, 404);
}
