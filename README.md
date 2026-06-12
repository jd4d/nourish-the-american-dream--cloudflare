# Nourish the American Dream — Cloudflare Workers

Monorepo for the small Cloudflare Workers that power dynamic features on the
[Nourish the American Dream](https://www.nourishtheamericandream.com) Webflow site.

Each subfolder is an **independent Worker** with its own `wrangler.toml`,
deployed on its own. They share this git repo, this `.gitignore`, and nothing
else — there is no shared build step.

```
cloudflare/
├── auction-thermometer/     RallyUp auction total → KV → site (cron producer + fetch consumer)
└── declaration-signatures/  Public "sign the Declaration" wall (validate + store in D1)
```

## Working with a worker

Everything is run **from inside the worker's own folder**:

```bash
cd declaration-signatures
npm install
npm run dev        # local dev
npm run deploy     # deploy to Cloudflare
npm run tail       # live logs from the deployed worker
```

## Conventions (shared across workers)

- **Secrets never live in git.** Non-secret config goes in `wrangler.toml`
  under `[vars]`; secrets go in Cloudflare Secrets (`wrangler secret put …`)
  and, for local dev, in a git-ignored `.dev.vars` (see each worker's
  `.dev.vars.example`).
- **CORS is locked to the site** via an `ALLOWED_ORIGINS` var (comma-separated
  origins), so only the live site + the Webflow staging domain can call the
  endpoints from a browser.
