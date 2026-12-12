# SeatReveal

See before you buy: scan a ticket or enter a seat, check view evidence and
sightline disclosures, and compare two tickets by price and view. Runs as a
single Cloudflare Worker that serves embedded static assets plus a small JSON
API.

- Live (original account): https://seatreveal.zotaalexers1.workers.dev/ — different Cloudflare account, not deployable with current credentials
- Live (this account): https://seatreveal.zotaalexis1.workers.dev/ — deployed 2026-12-12 (version b4f6ed2e-6aa5-40ec-9439-0e1f3abd6534), verified 31/31 Playwright + API smoke
- Staging: https://seatreveal-staging.zotaalexis1.workers.dev/
- Repo/PR: https://github.com/zotaalexis1-art/seatreveal/pull/1 (branch `monetization` → `master`)

## Layout

- `dist/` — served static assets (`index.html` app, `studio-access.js/.css` auth UI, legal pages). Edited directly; embedded into the worker at build time.
- `worker/` — Worker source: `studio-auth.mjs` (Google sign-in + guest uses + age gate), `api.mjs` (HTTP API), `plans.mjs`, `db.mjs`, `paddle.mjs`, `sanitize.mjs`, `compare.mjs`, `index.mjs`, `build.mjs`.
- `drizzle/` — D1 migrations (`0000` guest uses, `0001` monetization tables).
- `test/` — unit tests (`node --test test/`), using `node:sqlite` as a D1 stand-in.
- `scripts/e2e.mjs` — Playwright checks at phone (390px) and desktop (1280px) widths against a deployed URL.

## Commands

- `npm run build` — embed `dist/` into `dist/server/index.js`.
- `npm test` — unit tests (ledger, Paddle adapter, sanitizer, compare).
- `node scripts/e2e.mjs [baseUrl]` — Playwright success/failure flows.
- `wrangler deploy --config wrangler.staging.jsonc` — staging (after `npm run build`).
- `wrangler deploy --config wrangler.jsonc` — production, owner-authorized releases only.
- `wrangler deploy --dry-run` — verify the bundle without deploying.

## Auth & free tier

`/studio-access/*`: Google sign-in (RS256 ID-token verification, nonce-bound)
or a guest cookie with 3 uses (`seatreveal_studio_guest_uses`, atomic increment,
429 when exhausted). An age gate (`/studio-access/age`) restricts Google
sign-in to 14+; younger users continue as guests. Submits call
`window.studioUse()` before rendering a result.

## Monetization core (Paddle stays manual)

No Paddle products, keys, prices, accounts or live checkout are created.
`worker/paddle.mjs` only verifies signed webhooks (`Paddle-Signature`
HMAC-SHA256) and is **inactive** (503) until the owner sets
`PADDLE_WEBHOOK_SECRET`. Plan metadata lives in `worker/plans.mjs`; in-app
checkout buttons render disabled until the owner supplies the approved setup.

- Entitlements: `entitlements` table; features checked via `hasFeature`.
- Credits: `credits` + `credit_ledger`, atomic debits/refunds with idempotency keys.
- Metering: `usage_events` deduplicated by event id; daily API quotas enforced.
- Premium export / paid report: `POST /api/export`, `POST /api/report` — gated by
  entitlement or 1 credit, sanitized (`worker/sanitize.mjs` strips barcode/QR/
  order/account fields and credential query params).
- Leads: `POST /api/leads` — explicit consent required; stored only, delivered
  solely to `LEAD_RECIPIENT` once the owner authorizes a channel.
- Outbound links: allowlist of official venue/photo pages, disclosed in the
  footer, click attribution via `POST /api/outbound/click` (no PII).
- Public API: `POST /api/v1/compare`, `POST /api/v1/export` with Bearer API keys
  (created by signed-in users via `POST /studio-access/api-key`), scopes, daily
  quotas, idempotency. Docs at `/api/openapi.json`.

## Privacy rules

Screenshots are processed on-device (tesseract.js); saved comparisons stay in
localStorage. Never put barcodes, QR codes, order numbers or account details in
exports, affiliate URLs or analytics. A venue seating map is never presented as
the exact seat view.
