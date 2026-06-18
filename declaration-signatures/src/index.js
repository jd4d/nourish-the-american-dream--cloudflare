// Public "sign the Declaration" worker.
//
//   POST /sign         { name, title? }   -> validate + store, returns the row
//   GET  /count                            -> { count }
//   GET  /signatures?after=<id>&limit=<n>  -> { signatures: [...] } (oldest first)
//
// Storage is D1 (binding: DB). Validation is shape + blocklist only (validate.js).

import { validateName, validateTitle, normalize } from "./validate.js";

const MAX_PAGE = 200;
const DEFAULT_PAGE = 100;
const RATE_MAX = 5;            // max signatures per IP per window
const RATE_WINDOW = 3600000;   // 1 hour, in ms

// Salted SHA-256 of the IP — used only for dedupe + rate limiting, never stored raw.
async function ipHashOf(ip, salt) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip + "|" + salt));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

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

      const t = validateTitle(body?.title);
      if (!t.ok) return json({ error: t.reason }, 422, cors);

      const now = Date.now();
      const ip = req.headers.get("CF-Connecting-IP") || "0.0.0.0";
      const ipHash = await ipHashOf(ip, env.IP_SALT ?? "ntad");
      const nameNorm = normalize(v.name);

      // Rate limit: debounce double-submits (1 per minute) AND cap volume (5 per hour).
      const rlMin = await env.DB
        .prepare("SELECT COUNT(*) AS n FROM signatures WHERE ip_hash = ? AND created_at > ?")
        .bind(ipHash, now - 60000).first();
      if (rlMin && rlMin.n >= 1) return json({ error: "rate" }, 429, cors);
      const rl = await env.DB
        .prepare("SELECT COUNT(*) AS n FROM signatures WHERE ip_hash = ? AND created_at > ?")
        .bind(ipHash, now - RATE_WINDOW).first();
      if (rl && rl.n >= RATE_MAX) return json({ error: "rate" }, 429, cors);

      // Dedupe: same name from the same device can't be added twice.
      const dup = await env.DB
        .prepare("SELECT 1 AS x FROM signatures WHERE name_norm = ? AND ip_hash = ? LIMIT 1")
        .bind(nameNorm, ipHash).first();
      if (dup) return json({ error: "duplicate" }, 409, cors);

      try {
        const { meta } = await env.DB
          .prepare("INSERT INTO signatures (name, title, name_norm, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)")
          .bind(v.name, t.title, nameNorm, ipHash, now)
          .run();
        return json({ id: meta.last_row_id, name: v.name, title: t.title }, 201, cors);
      } catch {
        // Unique-index backstop against a race on the dedupe check.
        return json({ error: "duplicate" }, 409, cors);
      }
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
        .prepare("SELECT id, name, title FROM signatures WHERE id > ? ORDER BY id ASC LIMIT ?")
        .bind(after, limit)
        .all();
      return json({ signatures: results ?? [] }, 200, cors);
    }

    return json({ error: "not_found" }, 404, cors);
  },
};
