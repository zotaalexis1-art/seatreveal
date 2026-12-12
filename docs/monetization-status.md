# SeatReveal monetization — method assessment (2026-12-12)

Statuses use: not applicable / waiting on owner-provider / implemented /
verified staging / verified live. "Verified staging" = deployed and exercised on
https://seatreveal-staging.zotaalexis1.workers.dev/ (account 112b05f8…).
Production https://seatreveal.zotaalexers1.workers.dev/ lives on a *different*
Cloudflare account (subdomain `zotaalexers1`) that our deployment credentials
do not cover — see blockers.

| # | Method | Status | Notes / exact next action |
|---|--------|--------|---------------------------|
| 1 | Freemium | implemented + verified staging | Free workflow preserved (scan/lookup/compare/save/share-card). Guest cap of 3 enforced atomically with 429; signed-in users unlimited free. |
| 2 | Monthly subscription | implemented (metadata + lifecycle), checkout waiting on owner | Plan catalog entry + entitlement grant on `subscription.activated` verified by unit tests + staging webhook handler; **no Paddle product/price exists**. Next: owner creates Paddle product/price manually and sets `PADDLE_WEBHOOK_SECRET` + price IDs. |
| 3 | Annual subscription | same as #2 | Same entitlement path with `interval: year`. |
| 4 | Lifetime access | same as #2 | `transaction.completed` → lifetime entitlement; refund flips status to `refunded` (tested). |
| 5 | Pay-per-use | implemented + verified staging | Premium export/report costs 1 credit per action via atomic ledger debit; duplicate `Idempotency-Key` never double-charges (409/staging 200-replay). |
| 6 | Credit system | implemented + verified staging | `credits` + `credit_ledger`; atomic debit (`UPDATE … WHERE balance >= ?`), refunds, idempotency keys; 21+ unit tests on real SQLite + staging smoke (2 credits → 2 exports → 402). |
| 7 | Feature unlocking | implemented + verified staging | `premium_export`/`reports`/`api_access` gated at backend (`/api/export`, `/api/report`, `/api/v1/*`); 402 without entitlement/credits (staging + Playwright). |
| 8 | Paid reports | implemented + verified staging | `POST /api/report` returns a sanitized seat report exactly once per idempotency key (duplicate → stored content). |
| 9 | Usage-based pricing | implemented + verified staging | `usage_events` dedup by event id; per-key daily quotas (429 after quota, staging); reconciliation via ledger. Prices still owner-approved in Paddle. |
| 10 | Premium exports | implemented + verified staging | CSV/JSON export gated; sanitizer strips barcode/QR/order/account fields (tested, no leak in staging response); PNG share card stays free. |
| 11 | Banner ads | waiting on owner/provider | No approved AdSense/GAM domain or placement. Next: owner approves domain + placement IDs; then add inert slot component behind approved config. Core controls must stay readable. |
| 12 | Interstitial ads | waiting on owner/provider | Same as #11 plus permitted-break/frequency-cap policy from the ad network. |
| 13 | Rewarded ads | waiting on owner/provider | Needs GAM rewarded ad unit approval; reward would grant exactly one verified export (ledger idempotency already supports it). Next: owner obtains approved rewarded unit. |
| 14 | Affiliate marketing | mechanism implemented; commissions waiting on provider | Outbound links restricted to an allowlist of official venue/photo pages, footer-disclosed as non-commission, clicks tracked via `/api/outbound/click` (no PII), rankings independent. Next: owner enrolls in a ticket affiliate program (e.g. verified event/venue match), then tagged URLs may be added to the allowlist with `rel="sponsored"` disclosure. |
| 15 | Lead generation | implemented + verified staging (capture); delivery waiting on owner | `POST /api/leads` requires literal `consent: true` (422 otherwise), stores email+purpose+recipient, status `captured_pending_recipient`; nothing is sent anywhere. Next: owner names the recipient (`LEAD_RECIPIENT`) and authorizes a sending channel. |
| 16 | Marketplace commissions | not applicable | SeatReveal has no seller–buyer resale workflow; no Stripe Connect account approved. Reassess only if a real marketplace flow is added. |
| 17 | White labeling | waiting on owner/provider | Needs a signed partner agreement + content rights. Next: owner signs agreement; then tenant branding/isolation config. Outreach draft in `docs/outreach-drafts.md` (not sent). |
| 18 | API licensing | implemented + verified staging | `/api/v1/compare`, `/api/v1/export` with Bearer keys (hashed at rest), scopes, daily quotas, dedup usage events; docs at `/api/openapi.json`. Data-licensing terms for resale still need owner/legal review before commercial licensing. |

## Deployment / repo status

- PR: https://github.com/zotaalexis1-art/seatreveal/pull/1 (`monetization` → `master`).
  The assigned repo `zotaalexers1-collab/seatreveal` does not exist (404, 0 repos);
  repo created under `zotaalexis1-art` instead. Next: owner transfers the repo to
  `zotaalexers1-collab/seatreveal` if that account should own it.
- Live in our account: https://seatreveal.zotaalexis1.workers.dev/ deployed
  (version b4f6ed2e-6aa5-40ec-9439-0e1f3abd6534) and verified (31/31 Playwright,
  full API smoke, guest 429, export 402, webhook 503-inactive).
- Original live URL https://seatreveal.zotaalexers1.workers.dev/ is served by a
  different Cloudflare account (subdomain `zotaalexers1`) that our wrangler token
  cannot access. Next: owner grants API access to that account or deploys from the
  established workflow there.
- Staging: https://seatreveal-staging.zotaalexis1.workers.dev/ (D1 database limit
  reached on the free plan, so staging shares the app-scoped tables in D1
  `45f202d8…`; all monetization tables are additive and app-prefixed).

## Test evidence

- `node --test test/` → 23/23 pass (ledger atomicity/idempotency/refunds, Paddle
  HMAC signature accept/reject, event dedupe, entitlement lifecycle, sanitizer,
  compare rules).
- `node worker/build.mjs` + `wrangler deploy --dry-run` (staging config) → OK.
- `node scripts/e2e.mjs` → 31/31 checks pass at 390px and 1280px: page load, no
  horizontal overflow, manual submit, compare (2 cards), export gating (402 → plans
  panel, disabled checkout), save, lead consent accept/reject, outbound beacon,
  bad-file and corrupt-image fallbacks, OCR extraction (section 112 / seat 14),
  4th guest use → 429 notice.
- Staging API smoke: `/api/plans`, `/api/me`, `/api/export` (402/422/200 + no
  barcode leak), `/api/report` (201 + duplicate), `/api/v1/compare` (401/200/409/
  429 quota), `/paddle/webhook` 503 without secret, guest uses 3→429.
- Paddle webhook end-to-end on staging with a temporary TEST secret (removed
  afterwards, endpoint back to 503): valid signature → 200 + 10 credits granted,
  replay → `duplicate:true`, tampered → 401 `bad_signature`, stale → 401
  `stale_timestamp`.
- Same smoke + 31/31 Playwright repeated against the deployed
  https://seatreveal.zotaalexis1.workers.dev/.
- Paddle webhook end-to-end on staging with a temporary TEST secret (removed
  afterwards, endpoint back to 503): valid signature → 200 + 10 credits granted,
  replay → `duplicate:true`, tampered → 401 `bad_signature`, stale → 401
  `stale_timestamp`.
- Same smoke + 31/31 Playwright repeated against the deployed
  https://seatreveal.zotaalexis1.workers.dev/.
