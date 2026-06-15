// Auction thermometer Worker
// ---------------------------------------------------------------------------
// PRODUCER / CONSUMER split (see README):
//   scheduled()  runs on the cron. The ONLY code that talks to RallyUp.
//                Computes the total raised and writes a tiny JSON blob to KV.
//   fetch()      runs on every website hit. ONLY reads KV. Never calls RallyUp.
//
// RallyUp API (base https://go.rallyup.com), confirmed from the Postman collection:
//   POST /v1/token            -> auth: user-email/password HEADERS (your RallyUp
//                                user login) + Org API login/secret in the BODY
//   GET  /v2/api/listcampaigns-> { Result: { Items: [ {Id, AmountRaised, AmountGoal, ...} ] } }
//   GET  /v3/api/auctionBids  -> [ { CampaignID, ItemId, BidAmount, BidStatus, ... } ]
//
// REVENUE_SOURCE (wrangler.toml [vars]) picks the strategy:
//   "campaigns" (default, recommended) — sum AmountRaised across the configured
//       campaign IDs. This is RallyUp's own total: auction winning bids PLUS
//       donations / fund-a-need / buy-now. Truest "progress toward the $5M goal".
//   "auction" — auction revenue only: sum BidAmount where BidStatus == "Winning"
//       (the current top bid per item). Misses non-auction donations.
// ---------------------------------------------------------------------------

const KV_KEY = "progress";

export default {
  // ── CONSUMER: the browser hits this. KV read only. ──
  async fetch(request, env) {
    const headers = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { headers });

    const cached = await env.THERMOMETER.get(KV_KEY);
    const fallback = JSON.stringify({
      raised: 0,
      goal: Number(env.GOAL) || 0,
      updatedAt: null,
      stale: true,
    });
    return new Response(cached ?? fallback, { headers });
  },

  // ── PRODUCER: only the cron triggers this. The only caller of RallyUp. ──
  async scheduled(event, env, ctx) {
    try {
      const { raised, goal } = await getTotalRaised(env);
      const payload = JSON.stringify({
        raised,
        goal: goal ?? Number(env.GOAL) ?? 0,
        updatedAt: new Date().toISOString(),
        stale: false,
      });
      await env.THERMOMETER.put(KV_KEY, payload);
      console.log(`Refreshed: raised=${raised} goal=${goal ?? env.GOAL}`);
    } catch (err) {
      // RallyUp hiccup? Do NOT overwrite KV — the last good value keeps serving.
      console.error("RallyUp refresh failed; keeping previous KV value:", err?.stack || err);
    }
  },
};

// ---------------------------------------------------------------------------
// RallyUp integration
// ---------------------------------------------------------------------------

async function getTotalRaised(env) {
  const token = await getToken(env);
  const ids = parseIds(env.RALLYUP_CAMPAIGN_IDS); // Set<number> or null (= all)
  const source = (env.REVENUE_SOURCE || "campaigns").toLowerCase();

  if (source === "auction") {
    // Auction-only: sum the current winning bid on each item.
    const data = await rallyupJson(env, "/v3/api/auctionBids", token);
    const bids = Array.isArray(data) ? data : data.Result?.Items ?? data.Result ?? [];
    let raised = 0;
    for (const b of bids) {
      if (b.BidStatus !== "Winning") continue; // one winning bid per item = money owed
      if (ids && !ids.has(Number(b.CampaignID))) continue;
      raised += Number(b.BidAmount) || 0;
    }
    return { raised, goal: null };
  }

  // Default "campaigns": RallyUp's own total raised, summed across our campaign(s).
  const data = await rallyupJson(env, "/v2/api/listcampaigns", token);
  const items = data.Result?.Items ?? [];
  let raised = 0;
  let goal = 0;
  for (const c of items) {
    if (ids && !ids.has(Number(c.Id))) continue; // skip unrelated/test campaigns
    raised += Number(c.AmountRaised) || 0;
    goal += Number(c.AmountGoal) || 0;
  }
  // GOAL="auto" -> use the summed RallyUp goal; otherwise the fixed GOAL var wins.
  const auto = String(env.GOAL).toLowerCase() === "auto";
  return { raised, goal: auto ? goal : null };
}

// POST /v1/token — needs TWO credential pairs (confirmed from the Postman collection):
//   • Headers  user-email / user-password  -> your RallyUp USER login
//   • Body     username / password         -> the ORGANIZATION API Login / Secret
//     (issued by RallyUp support; these are NOT your user login)
// Minting fresh each cron run (a few dozen/day) avoids token-expiry bookkeeping.
async function getToken(env) {
  const email = env.RALLYUP_USER_EMAIL;
  const password = env.RALLYUP_USER_PASSWORD;
  const loginKey = env.RALLYUP_LOGIN_KEY; // Organization API Login
  const secretKey = env.RALLYUP_SECRET_KEY; // Organization API Secret
  if (!email || !password || !loginKey || !secretKey) {
    throw new Error(
      "Missing one of RALLYUP_USER_EMAIL / RALLYUP_USER_PASSWORD / RALLYUP_LOGIN_KEY / RALLYUP_SECRET_KEY"
    );
  }

  const res = await fetch(`${env.RALLYUP_API_BASE}/v1/token`, {
    method: "POST",
    headers: {
      "user-email": email, // RallyUp USER login
      "user-password": password,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    // Body carries the ORGANIZATION API credentials.
    body: new URLSearchParams({
      grant_type: "password",
      username: loginKey,
      password: secretKey,
    }),
  });

  const raw = await res.text();
  if (!res.ok) throw new Error(`Token request failed: ${res.status} ${raw.slice(0, 200)}`);

  // The token endpoint's example response was empty, so parse defensively:
  // handle OAuth2 JSON ({access_token}), RallyUp's {Result} wrapper, or a raw string.
  let token;
  try {
    const j = JSON.parse(raw);
    token =
      j.access_token ||
      j.token ||
      (typeof j.Result === "string" ? j.Result : j.Result?.access_token || j.Result?.token);
  } catch {
    token = raw.trim(); // plain-text token
  }
  if (!token) throw new Error(`No token in response. First 200 chars: ${raw.slice(0, 200)}`);
  return token;
}

async function rallyupJson(env, path, token) {
  const res = await fetch(`${env.RALLYUP_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`RallyUp ${path} failed: ${res.status} ${raw.slice(0, 200)}`);
  return JSON.parse(raw);
}

function parseIds(str) {
  const ids = (str || "")
    .split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  return ids.length ? new Set(ids) : null; // null = include all campaigns
}

// ---------------------------------------------------------------------------
// CORS: only echo Access-Control-Allow-Origin when the caller's Origin matches
// the allow-list in wrangler.toml (ALLOWED_ORIGINS). Supports exact origins and
// wildcard subdomains, e.g. "https://*.nourishtheamericandream.com".
// Note: CORS is browser-enforced — it limits which sites can read this in a
// browser, but the number is public, so non-browser clients (curl, no Origin)
// can still read it. That's fine for a fundraising total.
// ---------------------------------------------------------------------------
function corsHeaders(request, env) {
  const patterns = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = request.headers.get("Origin") ?? "";

  const headers = {
    "Content-Type": "application/json",
    "Vary": "Origin",
    "Cache-Control": "public, max-age=60",
  };
  if (origin && originAllowed(origin, patterns)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
  }
  return headers;
}

function originAllowed(origin, patterns) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  for (const p of patterns) {
    if (p === origin) return true; // exact origin match
    const m = p.match(/^(https?):\/\/\*\.(.+)$/); // wildcard: scheme://*.base.com
    if (m && url.protocol === m[1] + ":") {
      const base = m[2].toLowerCase();
      if (host === base || host.endsWith("." + base)) return true;
    }
  }
  return false;
}
