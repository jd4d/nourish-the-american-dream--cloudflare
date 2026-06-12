# declaration-signatures

Cloudflare Worker behind the public **"sign the Declaration"** wall on the
Nourish the American Dream site. It validates a submitted name and stores it in
D1; the site reads back the count and the wall feed.

## Endpoints

| Method | Path                              | Purpose                                            |
| ------ | --------------------------------- | -------------------------------------------------- |
| POST   | `/sign`                           | Validate + store a signature. Body: `{ name, title? }`. Returns the stored row, or `422 { error }` if rejected. |
| GET    | `/count`                          | `{ count }` — total signatures (live counter).     |
| GET    | `/signatures?after=<id>&limit=<n>`| `{ signatures: [...] }` — wall feed, oldest first, cursor-paginated by `id` (`limit` ≤ 200). |

**Fields:** `name` is required. `title` is an optional free description the signer
can add about themselves ("CEO of n8n", "Future Astronaut", "Mom of three"). No
other information is collected.

## Validation (what gets rejected)

Two filters only — we check that a name is **name-shaped** and **not offensive**.
We do *not* try to verify it's real or actually theirs.

1. **Shape** (`src/validate.js`) —
   - *name*: letters + space, `.`, `,`, `'`, `-` only; must start with a letter; 2–60 chars; ≤ 5 words. No digits, URLs, or emoji.
   - *title*: looser — also allows numbers and `& ( ) @ /` (so "CEO of n8n" works); up to 80 chars; URLs still blocked.
2. **Blocklist** (`src/blocklist.js`) — input is normalized (lowercased, accents
   stripped, leetspeak undone), then:
   - ordinary profanity is matched as **whole tokens** (so *Scunthorpe* / *Cockburn* / *Bass Player* pass), with an elongation catch for triple-letter runs (`shiiit`) and a despaced check for spacing evasion (`f u c k`);
   - severe slurs are matched as **substrings on a despaced form** (so `n i g g e r` is still caught).

   The title runs the **same** blocklist; because titles allow digits, leetspeak
   normalization also catches number-smuggled profanity ("5h1t Officer").

The blocklist ships as a **starter** — expand both lists before launch.

## Setup & deploy

```bash
npm install

# 1. Create the D1 database, then paste the printed database_id into wrangler.toml
npm run db:create

# 2. Load the schema (local sim + remote)
npm run db:init
npm run db:init:remote

# 3. Run locally / deploy
npm run dev
npm run deploy
```

Edit `ALLOWED_ORIGINS` in `wrangler.toml` to control which origins may call the
endpoints from a browser.

## Not yet wired (before launch)

- **Spam protection** — Cloudflare Turnstile (invisible captcha): the embed
  sends a token with `POST /sign`, the worker verifies it. Add light per-IP
  rate limiting alongside it.
- **Removal switch** — an authenticated way to pull a specific name down if
  something slips past the filters.
- **Public field set** — `city` / `state` (and a possible `title`) are accepted
  but optional; confirm what we collect and display before launch.
