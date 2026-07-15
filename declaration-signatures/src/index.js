// Public "sign the Declaration" worker.
//
//   POST /sign  { name, zip, title?, org? }  -> validate + store, returns { id, name }
//   GET  /count                              -> { count }
//   GET  /names                              -> { names: [...], count } ALL names, edge-cached ~60s
//   GET  /signatures?after=<id>&limit=<n>    -> { signatures: [...] } (oldest first)
//
// Storage is D1 (binding: DB). Validation is shape + blocklist only (validate.js).
// zip/title/org are stored for internal use but NEVER returned by any endpoint —
// the public wall shows names only.

import { validateName, validateTitle, validateZip, validateOrg, normalize } from "./validate.js";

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

// Edge-cache key for the full /names payload (per-colo). Busted on every new sign.
const namesKey = (url) => new Request(new URL("/names", url).toString());

export default {
  async fetch(req, env, ctx) {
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

      const z = validateZip(body?.zip);
      if (!z.ok) return json({ error: z.reason }, 422, cors);

      const o = validateOrg(body?.org);
      if (!o.ok) return json({ error: o.reason }, 422, cors);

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
          .prepare("INSERT INTO signatures (name, title, zip, org, name_norm, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(v.name, t.title, z.zip, o.org, nameNorm, ipHash, now)
          .run();
        // New signature -> drop the cached names list so the wall picks it up.
        ctx.waitUntil(caches.default.delete(namesKey(url)));
        // Only echo public fields — zip/title/org are internal-only.
        return json({ id: meta.last_row_id, name: v.name }, 201, cors);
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

    // ── GET /names  (ALL names in one shot, oldest first; edge-cached ~60s) ──
    if (req.method === "GET" && url.pathname === "/names") {
      const cache = caches.default;
      const key = namesKey(url);
      const hit = await cache.match(key);
      if (hit) {
        const body = await hit.text();
        return new Response(body, { headers: { "Content-Type": "application/json", "X-Cache": "HIT", ...cors } });
      }
      const { results } = await env.DB
        .prepare("SELECT name FROM signatures ORDER BY id ASC")
        .all();
      const names = (results ?? []).map((r) => r.name);
      const body = JSON.stringify({ names, count: names.length });
      // Cache the bare body (no CORS headers — those are applied fresh per request).
      ctx.waitUntil(cache.put(key, new Response(body, {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
      })));
      return new Response(body, { headers: { "Content-Type": "application/json", "X-Cache": "MISS", ...cors } });
    }

    // ── GET /signatures?after=<id>&limit=<n>  (cursor pagination, oldest first) ──
    if (req.method === "GET" && url.pathname === "/signatures") {
      const after = parseInt(url.searchParams.get("after") ?? "0", 10) || 0;
      const limit = Math.min(
        parseInt(url.searchParams.get("limit") ?? `${DEFAULT_PAGE}`, 10) || DEFAULT_PAGE,
        MAX_PAGE,
      );
      const { results } = await env.DB
        .prepare("SELECT id, name FROM signatures WHERE id > ? ORDER BY id ASC LIMIT ?")
        .bind(after, limit)
        .all();
      return json({ signatures: results ?? [] }, 200, cors);
    }

    return json({ error: "not_found" }, 404, cors);
  },
};
