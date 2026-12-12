# Outreach drafts — NOT SENT

Nothing below has been submitted to any external party. Sending requires explicit
owner authorization.

## 1. Ticket affiliate program (method 14)

To: partnerships@<official ticketing/affiliate program for the venues in scope>
Subject: SeatReveal — request to join your affiliate/referral program

Body draft: SeatReveal is a free seat-view checker that sends users to official
venue/event pages (currently Scotiabank Arena, Bell Centre/Centre Bell, Madison
Square Garden). We would like to join your affiliate program so outbound ticket
links can be tagged, with visible disclosure and independent rankings. Please
share eligibility requirements, commission terms, approved link format and any
restrictions on seat-view content. We will only tag links after written approval.

## 2. Google AdSense / Ad Manager (methods 11–13)

To: AdSense/Ad Manager support or publisher account
Subject: Placement approval request for seatreveal.zotaalexers1.workers.dev

Body draft: Requesting review of our domain for display (banner) placements and a
rewarded unit. Core flows (upload, compare, result) must remain readable; we will
place slots below the result actions only, with frequency caps and a clear dismissal
route for interstitials. Please confirm approved placements and policies.

## 3. White-label partner (method 17)

To: <prospective partner>
Subject: White-label SeatReveal proposal

Body draft: We can offer a branded, tenant-isolated SeatReveal under a partner
agreement covering content rights, data handling (no barcodes/QR/order/account
data in exports), and revenue share. Please confirm interest so we can draft terms.

## 4. API licensing (method 18)

To: <prospective data/API customer>
Subject: SeatReveal API licensing

Body draft: Scoped, quota'd API access to seat-comparison and sanitized export
endpoints with documented OpenAPI, usage records and per-key quotas. Commercial
licensing terms require legal review before signature.

## 5. Paddle setup (owner action, methods 2–6, 10)

Owner manually creates products/prices in Paddle (monthly, annual, lifetime,
credit pack, single export), copies the webhook signing secret into
`wrangler secret put PADDLE_WEBHOOK_SECRET` (never committed), and maps price IDs
into `worker/plans.mjs` via env vars. Until then all checkout UI stays disabled
and the webhook endpoint returns 503.
