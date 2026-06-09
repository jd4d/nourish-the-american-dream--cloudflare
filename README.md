# Auction Thermometer — Cloudflare Worker

Serves the "how much have we raised toward $5M" number for the Nourish the
American Dream auction thermometer, sourced from RallyUp.

## How it works

```
RallyUp API ──(once per cron tick)──► scheduled()  ──writes──► KV
                                                                 │
your Webflow page ──(every page load)──► fetch() ──reads─────────┘
```

- **`scheduled()`** is the cron **producer**. It is the *only* code that calls
  RallyUp. It computes the total raised and writes a small JSON blob to KV.
- **`fetch()`** is the HTTP **consumer**. It *only* reads KV. It never calls
  RallyUp.

Why this shape (instead of a TTL cache on the fetch path):

1. No visitor ever pays RallyUp's latency or sees its errors — every page load
   is a fast KV read of an already-computed value.
2. RallyUp is hit **exactly once per cron tick**, regardless of traffic and
   regardless of which Cloudflare data center a visitor lands on. (Edge/TTL
   caches are per-data-center, so they can mean dozens of RallyUp calls per
   window — this avoids that.)
3. If RallyUp errors during a tick, the cron skips the write and the last good
   value keeps serving. Users never see a broken thermometer.
4. Refresh frequency is a one-line knob (`crons` in `wrangler.toml`) with zero
   impact on the site's performance.

## Files

| File                | Purpose                                                        |
| ------------------- | ------------------------------------------------------------- |
| `src/index.js`      | The Worker: `scheduled()` + `fetch()` + RallyUp integration.  |
| `wrangler.toml`     | Cron schedule, KV binding, and non-secret config (`[vars]`).  |
| `.dev.vars.example` | Template for local secrets. Copy to `.dev.vars` (gitignored). |

## First-time setup

```bash
cd cloudflare
npm install                 # installs the pinned wrangler
npx wrangler login          # opens a browser to authorize your Cloudflare account
```

### 1. Create the KV namespace

```bash
npm run kv:create           # = wrangler kv namespace create THERMOMETER
```

Copy the printed `id` into `wrangler.toml` (the `REPLACE_WITH_KV_NAMESPACE_ID`
line).

### 2. Set the non-secret config

In `wrangler.toml` `[vars]`, fill in:

- `RALLYUP_CAMPAIGN_IDS` — comma-separated campaign id(s) to include (e.g.
  `"1144"` or `"1144,1132"`). **Set this** — without it, every campaign in the
  org (including test ones) is summed. Find ids via `npm run dev` + a token, or
  the RallyUp dashboard URL.
- `REVENUE_SOURCE` — `"campaigns"` (default, recommended) or `"auction"`.
- `GOAL` — `"5000000"`, or `"auto"` to use RallyUp's summed `AmountGoal`.
- `ALLOWED_ORIGINS` — the site origin(s) allowed to read the endpoint.

### 3. Store the RallyUp secrets (production)

These are RallyUp **account login** credentials (email + password) used to mint
the API token. Prefer a dedicated, read-only RallyUp user over a personal admin
login. They live only as encrypted Cloudflare secrets — never in the client.

```bash
npm run secret:email        # paste the RallyUp user email
npm run secret:password     # paste the RallyUp user password
```

### 4. RallyUp endpoints — already confirmed

See `RALLYUP_API.md`. Base URL `https://go.rallyup.com`; auth is `POST /v1/token`
(OAuth2 password grant). Default mode sums `AmountRaised` from
`GET /v2/api/listcampaigns`; auction mode sums winning `BidAmount` from
`GET /v3/api/auctionBids`. The only unconfirmed detail is the token response's
field name (its saved example was empty) — the Worker parses it defensively and
logs a snippet if it can't find the token, so the first live run will reveal it.

## Local development & testing

You do **not** need to deploy to test. `wrangler dev` runs the Worker on your
machine with a *local* KV namespace (nothing touches the cloud).

```bash
cp .dev.vars.example .dev.vars   # then fill in real RallyUp creds for local runs
npm run dev                      # serves http://localhost:8787
```

- **Test the read path:** open <http://localhost:8787>. Before any cron has run
  it returns the `{ raised: 0, ... stale: true }` fallback.
- **Test the cron/producer path:** with `npm run dev` running, in another shell:

  ```bash
  npm run cron:test    # curls the local /__scheduled hook to fire scheduled()
  ```

  Then refresh <http://localhost:8787> — it now returns the freshly computed
  total written to local KV.

## Deploy

```bash
npm run deploy        # = wrangler deploy
npm run tail          # live-stream production logs (watch a real cron tick)
```

The deployed URL looks like `https://auction-thermometer.<subdomain>.workers.dev/`.
Point the Webflow page script at it.

## Webflow side

Page Settings → Custom Code, against your thermometer markup:

```html
<script>
fetch("https://auction-thermometer.<subdomain>.workers.dev/")
  .then((r) => r.json())
  .then(({ raised, goal }) => {
    const pct = Math.min(100, (raised / goal) * 100);
    document.querySelector(".thermo-fill").style.height = pct + "%";
    document.querySelector(".thermo-raised").textContent =
      "$" + raised.toLocaleString();
  })
  .catch(() => {
    /* leave the static fallback markup as-is */
  });
</script>
```
