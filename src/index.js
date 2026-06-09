// Auction thermometer Worker
// ---------------------------------------------------------------------------
// PRODUCER / CONSUMER split (see README for the full rationale):
//
//   scheduled()  runs on the cron in wrangler.toml. It is the ONLY code that
//                talks to RallyUp. It computes the total raised and writes a
//                tiny JSON blob to KV.
//
//   fetch()      runs on every website hit. It ONLY reads KV. It never calls
//                RallyUp, so no visitor ever pays RallyUp's latency or sees its
//                errors, and RallyUp is hit exactly once per cron tick no matter
//                how much traffic the site gets.
// ---------------------------------------------------------------------------

const KV_KEY = "progress";

export default {
  // ── CONSUMER: the browser hits this. KV read only. ──
  async fetch(request, env) {
    const headers = corsHeaders(request, env);

    // Answer CORS preflight (harmless here, but correct if you ever POST).
    if (request.method === "OPTIONS") {
      return new Response(null, { headers });
    }

    const goal = Number(env.GOAL ?? 0);
    const cached = await env.THERMOMETER.get(KV_KEY);

    // Fallback before the first successful cron run (e.g. right after deploy).
    const body =
      cached ?? JSON.stringify({ raised: 0, goal, updatedAt: null, stale: true });

    return new Response(body, { headers });
  },

  // ── PRODUCER: only the cron triggers this. The only caller of RallyUp. ──
  async scheduled(event, env, ctx) {
    try {
      const raised = await getTotalRaised(env);
      const payload = JSON.stringify({
        raised,
        goal: Number(env.GOAL ?? 0),
        updatedAt: new Date().toISOString(),
        stale: false,
      });
      await env.THERMOMETER.put(KV_KEY, payload);
      console.log(`Refreshed: $${raised.toLocaleString()} of $${env.GOAL}`);
    } catch (err) {
      // RallyUp hiccup? Do NOT overwrite KV — the last good value keeps serving.
      console.error("RallyUp refresh failed; keeping previous KV value:", err);
    }
  },
};

// ---------------------------------------------------------------------------
// RallyUp integration. Confirm the exact paths / field names against your
// authenticated RallyUp v2 API docs, then delete whichever of the two
// getTotalRaised strategies you don't use.
// ---------------------------------------------------------------------------

async function getTotalRaised(env) {
  const token = await getToken(env);

  // PREFERRED if RallyUp exposes a campaign-level total: it already accounts
  // for buy-now purchases, fund-a-need, retracted bids, etc., and will match
  // RallyUp's own thermometer. Uncomment and adjust if available:
  //
  // const res = await rallyup(env, `/v1/campaigns/${env.RALLYUP_CAMPAIGN_ID}`, token);
  // const data = await res.json();
  // return Number(data.totalRaised ?? 0);

  // FALLBACK: sum the current high bid across every auction item, paginating.
  // Runs in the background, so looping pages is fine — no user is waiting.
  let total = 0;
  let page = 1;
  const perPage = 100;

  while (true) {
    const res = await rallyup(
      env,
      `/v1/campaigns/${env.RALLYUP_CAMPAIGN_ID}/items?page=${page}&perPage=${perPage}`,
      token
    );
    const data = await res.json();
    const items = Array.isArray(data) ? data : data.items ?? [];
    if (items.length === 0) break;

    for (const item of items) {
      // Sum the CURRENT HIGH BID — not the starting bid, not bid history.
      // Confirm the real field name (currentBid / highBid / winningBid …).
      total += Number(item.currentBid ?? 0);
    }

    if (items.length < perPage) break;
    page++;
  }

  return total;
}

// Exchange org API credentials for a bearer token (RallyUp tokens last ~7 days;
// minting fresh each cron run — at most a few dozen times a day — avoids any
// token-expiry bookkeeping).
async function getToken(env) {
  const res = await fetch(`${env.RALLYUP_API_BASE}/v1/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      // Field names per RallyUp docs (likely apiKey/apiSecret or client_id/secret).
      apiKey: env.RALLYUP_API_KEY,
      apiSecret: env.RALLYUP_API_SECRET,
    }),
  });
  if (!res.ok) throw new Error(`Token request failed: ${res.status}`);
  const data = await res.json();
  const token = data.token ?? data.access_token;
  if (!token) throw new Error("No token in RallyUp response");
  return token;
}

async function rallyup(env, path, token) {
  const res = await fetch(`${env.RALLYUP_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`RallyUp ${path} failed: ${res.status}`);
  return res;
}

// ---------------------------------------------------------------------------
// CORS: only echo back an Allow-Origin when the caller's Origin is on the
// allow-list in wrangler.toml. Keeps the endpoint usable only from your site.
// ---------------------------------------------------------------------------
function corsHeaders(request, env) {
  const allowed = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = request.headers.get("Origin") ?? "";
  const allowOrigin = allowed.includes(origin) ? origin : allowed[0] ?? "*";

  return {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Vary": "Origin",
    // Let the browser/edge soak repeat hits too — belt and suspenders on top of KV.
    "Cache-Control": "public, max-age=60",
  };
}
