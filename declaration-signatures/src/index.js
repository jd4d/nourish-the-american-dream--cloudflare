// Public "sign the Declaration" worker.
//
//   POST /sign         { name, city?, state? }  -> validate + store, returns the row
//   GET  /count                                  -> { count }
//   GET  /signatures?after=<id>&limit=<n>        -> { signatures: [...] } (oldest first)
//
// Storage is D1 (binding: DB). Validation is shape + blocklist only (validate.js).

import { validateName } from "./validate.js";

const MAX_PAGE = 200;
const DEFAULT_PAGE = 100;

// ── CORS, locked to env.ALLOWED_ORIGINS ──────────────────────────────────────
function corsHeaders(req, env) {
  const allowed = (env.ALLOWED_ORIGINS ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get("Origin");
  const allow = origin && allowed.includes(origin) ? origin : allowed[0] ?? "";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

const json = (data, status, cors) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...cors },
  });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);

    if (req.method === "OPTIONS") return new Response(null, { headers: cors });

    // ── POST /sign ──
    if (req.method === "POST" && url.pathname === "/sign") {
      let body;
      try {
        body = await req.json();
      } catch {
        return json({ error: "bad_json" }, 400, cors);
      }

      const v = validateName(body?.name);
      if (!v.ok) return json({ error: v.reason }, 422, cors);

      const city = (body.city ?? "").toString().trim().slice(0, 60) || null;
      const state = (body.state ?? "").toString().trim().slice(0, 40) || null;
      const now = Date.now();

      const { meta } = await env.DB
        .prepare("INSERT INTO signatures (name, city, state, created_at) VALUES (?, ?, ?, ?)")
        .bind(v.name, city, state, now)
        .run();

      return json({ id: meta.last_row_id, name: v.name, city, state }, 201, cors);
    }

    // ── GET /count ──
    if (req.method === "GET" && url.pathname === "/count") {
      const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM signatures").first();
      return json({ count: row?.n ?? 0 }, 200, cors);
    }

    // ── GET /signatures?after=<id>&limit=<n>  (cursor pagination, oldest first) ──
    if (req.method === "GET" && url.pathname === "/signatures") {
      const after = parseInt(url.searchParams.get("after") ?? "0", 10) || 0;
      const limit = Math.min(
        parseInt(url.searchParams.get("limit") ?? `${DEFAULT_PAGE}`, 10) || DEFAULT_PAGE,
        MAX_PAGE,
      );
      const { results } = await env.DB
        .prepare("SELECT id, name, city, state FROM signatures WHERE id > ? ORDER BY id ASC LIMIT ?")
        .bind(after, limit)
        .all();
      return json({ signatures: results ?? [] }, 200, cors);
    }

    return json({ error: "not_found" }, 404, cors);
  },
};
