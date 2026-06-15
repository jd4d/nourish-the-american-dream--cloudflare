# RallyUp API — confirmed reference

Pulled from the **RallyUp REST API v2** Postman collection (workspace "Jesse
Fordyce's Workspace"). Base URL for everything: **`https://go.rallyup.com`**.

## Auth — `POST /v1/token`

Needs **two different credential pairs** (mirror this exactly):

- Headers: `user-email: <RallyUp user email>`, `user-password: <user password>`,
  `Content-Type: application/x-www-form-urlencoded`
- Body (urlencoded): `grant_type=password`, `username=<Org API Login>`,
  `password=<Org API Secret>`

The **Organization API Login/Secret** (body) are issued by RallyUp support and
are **not** your user login (which goes in the headers). Env vars:
`RALLYUP_USER_EMAIL` / `RALLYUP_USER_PASSWORD` (headers) and `RALLYUP_LOGIN_KEY` /
`RALLYUP_SECRET_KEY` (body).

Confirmed live: the response is OAuth2 JSON — the token is in **`access_token`**
(alongside `token_type`, `expires_in`, `OrganizationId`, `UserName`). Token is
short-lived; the Worker mints a fresh one each cron run.

Every data endpoint below is called with `Authorization: Bearer <token>`.

## The endpoints that carry money

### `GET /v2/api/listcampaigns`  ← used by default ("campaigns" mode)

```json
{ "Result": { "Items": [
  { "Id": 1144, "Name": "Sale for API", "CampaignStatus": "Started",
    "AmountRaised": 100, "AmountGoal": 100, "TotalSupporters": 1, ... }
], "Count": 8 }, "Ok": true }
```

- `AmountRaised` per campaign is RallyUp's own total — auction winning bids PLUS
  donations, fund-a-need, buy-now. Sum it across our campaign ID(s).
- The example includes test campaigns ("Sale for API", "Sweepstakes for API"),
  so **filter to specific `Id`s** (`RALLYUP_CAMPAIGN_IDS`) — don't sum all.
- `AmountGoal` is also here (used when `GOAL="auto"`).

### `GET /v2/api/campaign/{campaignId}`

Single-campaign version of the above. `Result.AmountRaised` / `Result.AmountGoal`.
Equivalent to `listcampaigns` filtered to one ID; we use `listcampaigns` so one
call covers single- and multi-campaign setups.

### `GET /v3/api/auctionBids`  ← used by "auction" mode

```json
[ { "CampaignID": 110982, "ItemId": 153755, "ItemName": "An auction item",
    "BidAmount": 136, "MaximumBid": null, "BidStatus": "Winning", ... } ]
```

- Returns **every** bid across the org's campaigns (full history).
- Auction revenue = sum `BidAmount` where `BidStatus == "Winning"` (one winning
  bid per item). Do NOT sum all bids — that counts the whole escalation ladder.
- Misses non-auction donations toward the goal, which is why "campaigns" is the
  default for a goal thermometer.

## Considered and rejected for the total

- `GET /v3/api/transactionItems/{campaignType}` — itemized purchases with nested
  RaffleTickets / SaleItems / EventTickets / CrowdfundingPerks arrays. Useful for
  a breakdown, awkward for a single "raised" number.
- `GET /v3/api/activityResults` — a-thon units (miles run, etc.), not dollars.

## Other available endpoints (not used)

`/v2/api/version`, `/v2/api/finduser/{email}`, `/v2/api/listdonations`,
`/v2/api/auctionWinners`, `/v3/api/recurringDonations`, `/v3/api/liveStreamStatus`,
`/v3/api/campaignUpdates`, `/v3/api/raffleWinners`, `/v3/api/sweepstakesWinners`,
`/v3/api/participants`, `/v3/api/teams`, `/v3/api/contactOrganizerMessages`.
