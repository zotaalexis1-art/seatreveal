// HTTP API surface: plan metadata, account/entitlement state, gated premium
// exports and paid reports, consent-only lead capture, outbound-link attribution
// (approved links only, disclosed), the scoped public API (/api/v1/*) and the
// manual Paddle webhook endpoint.
import { publicPlans } from './plans.mjs';
import { grantEntitlement, listEntitlements, hasFeature, getCredits, moveCredits, recordUsage, countUsage, createLead, recordOutboundClick, authenticateApiKey } from './db.mjs';
import { verifyWebhookSignature, handlePaddleEvent } from './paddle.mjs';
import { sanitizeComparison, sanitizeUrl, toCsv } from './sanitize.mjs';
import { recommend, validateTicket } from './compare.mjs';

const encoder = new TextEncoder();

function json(value, status = 200, headers = new Headers()) {
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return Response.json(value, { status, headers });
}
const bad = (message, status = 400) => json({ error: message }, status);

// Approved outbound destinations: official venue/event pages only. No link is
// affiliate-tagged unless the owner enrolls in a provider program and adds the
// tagged URL here; until then every outbound link is an ordinary disclosed link.
const OUTBOUND_ALLOWLIST = [
  /^https:\/\/([a-z0-9-]+\.)*centrebell\.ca\//,
  /^https:\/\/([a-z0-9-]+\.)*scotiabankarena\.com\//,
  /^https:\/\/([a-z0-9-]+\.)*msg\.com\//,
  /^https:\/\/([a-z0-9-]+\.)*aviewfrommyseat\.com\//
];
function isApprovedOutbound(url) {
  const clean = sanitizeUrl(url);
  if (!clean) return null;
  return OUTBOUND_ALLOWLIST.some(pattern => pattern.test(clean)) ? clean : null;
}

const EXPORT_COST_CREDITS = 1;

async function actor(env, request, headers) {
  // Reuse the studio session: signed-in Google user or guest cookie identity.
  const session = studioCookieValue(request, '__Host-studio_google');
  if (session) {
    const claims = await studioVerifyRequest(request, session);
    if (claims) return { kind: 'user', userId: 'google:' + claims.sub };
  }
  const existing = studioCookieValue(request, '__Host-studio_guest');
  if (/^[0-9a-f-]{36}$/.test(existing)) return { kind: 'guest', userId: 'guest:' + existing };
  const fresh = crypto.randomUUID();
  if (headers) studioSetCookie(headers, '__Host-studio_guest', fresh, 60 * 60 * 24 * 180);
  return { kind: 'guest', userId: 'guest:' + fresh };
}

// Minimal local copies to avoid a circular import with studio-auth.mjs.
function studioCookieValue(request, name) {
  return (request.headers.get('cookie') || '').split(';').map(pair => pair.trim())
    .find(pair => pair.startsWith(name + '='))?.slice(name.length + 1) || '';
}
function studioSetCookie(headers, name, value, seconds) {
  headers.append('Set-Cookie', name + '=' + value + '; Path=/; Max-Age=' + seconds + '; HttpOnly; Secure; SameSite=Lax');
}
async function studioVerifyRequest(request, token) {
  try {
    const segments = token.split('.');
    if (segments.length !== 3) return null;
    const [head, body, signature] = segments;
    const decode = encoded => Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const header = JSON.parse(decoder.decode(decode(head)));
    const claims = JSON.parse(decoder.decode(decode(body)));
    const now = Math.floor(Date.now() / 1000);
    const host = new URL(request.url).host;
    if (header.alg !== 'RS256' || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) return null;
    if (claims.aud !== '681290934264-kehndl0ftb1jb0m87elmh7i5juas6gmr.apps.googleusercontent.com') return null;
    if (typeof claims.sub !== 'string' || !claims.sub) return null;
    if (!claims.nonce?.startsWith(host + ':') || !Number.isFinite(claims.exp) || claims.exp <= now) return null;
    const response = await fetch('https://www.googleapis.com/oauth2/v3/certs');
    const { keys } = await response.json();
    const key = keys.find(candidate => candidate.kid === header.kid);
    if (!key) return null;
    const publicKey = await crypto.subtle.importKey('jwk', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, decode(signature), encoder.encode(head + '.' + body));
    return ok ? claims : null;
  } catch {
    return null;
  }
}

async function readJson(request, limit = 64 * 1024) {
  const raw = await request.text();
  if (raw.length > limit) throw Object.assign(new Error('body too large'), { status: 413 });
  try { return JSON.parse(raw || '{}'); } catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }); }
}

// Gate: entitlement feature OR credit debit. Returns {ok, userId, headers} or an error response.
async function gate(env, request, { feature, costCredits = 0, kind, subject, headers = new Headers() }) {
  const who = subject || await actor(env, request, headers);
  const entitlements = await listEntitlements(env, who.userId);
  if (hasFeature(entitlements, feature)) return { ok: true, userId: who.userId, headers, via: 'entitlement' };
  if (costCredits > 0) {
    const idempotencyKey = request.headers.get('idempotency-key') || kind + ':' + crypto.randomUUID();
    const movement = await moveCredits(env, { userId: who.userId, delta: -costCredits, reason: kind, idempotencyKey });
    if (movement.ok) return { ok: true, userId: who.userId, headers, via: 'credits', balance: movement.balance, duplicate: movement.duplicate };
    if (movement.error === 'duplicate') return { ok: true, userId: who.userId, headers, via: 'credits', duplicate: true };
    return { ok: false, response: json({ error: 'payment_required', feature, creditsNeeded: costCredits, plans: '/api/plans' }, 402, headers) };
  }
  return { ok: false, response: json({ error: 'payment_required', feature, plans: '/api/plans' }, 402, headers) };
}

async function handleExport(env, request) {
  let body;
  try { body = await readJson(request); } catch (error) { return bad(error.message, error.status || 400); }
  const comparison = body.comparison || body;
  const errors = [];
  (Array.isArray(comparison.tickets) ? comparison.tickets : []).forEach((ticket, index) => errors.push(...validateTicket(ticket, index)));
  if (!Array.isArray(comparison.tickets) || !comparison.tickets.length) errors.push('comparison.tickets must be a non-empty array');
  if (errors.length) return bad(errors.join('; '), 422);
  const idempotencyKey = request.headers.get('idempotency-key');
  if (!idempotencyKey || idempotencyKey.length > 120) return bad('Idempotency-Key header is required', 400);
  const gateResult = await gate(env, request, { feature: 'premium_export', costCredits: EXPORT_COST_CREDITS, kind: 'export' });
  if (!gateResult.ok) return gateResult.response;
  const clean = sanitizeComparison(comparison);
  const eventId = JSON.stringify(['export', gateResult.userId, idempotencyKey]);
  await recordUsage(env, { eventId, userId: gateResult.userId, kind: 'export', meta: { via: gateResult.via } });
  const format = body.format === 'json' ? 'json' : 'csv';
  const content = format === 'json' ? JSON.stringify(clean, null, 2) : toCsv(clean);
  return json({ format, content, demo: Boolean(body.demo) }, 200, gateResult.headers);
}

async function handleReport(env, request) {
  let body;
  try { body = await readJson(request); } catch (error) { return bad(error.message, error.status || 400); }
  const comparison = body.comparison || body;
  if (!Array.isArray(comparison.tickets) || comparison.tickets.length !== 2) return bad('comparison.tickets must contain two tickets', 422);
  const errors = comparison.tickets.flatMap(validateTicket);
  if (errors.length) return bad(errors.join('; '), 422);
  const idempotencyKey = request.headers.get('idempotency-key');
  if (!idempotencyKey || idempotencyKey.length > 120) return bad('Idempotency-Key header is required', 400);
  const headers = new Headers();
  const who = await actor(env, request, headers);
  const reportKey = JSON.stringify([who.userId, idempotencyKey]);
  const findReport = () => env.DB.prepare('SELECT content, format FROM reports WHERE user_id = ? AND idempotency_key IN (?, ?) ORDER BY (idempotency_key = ?) DESC LIMIT 1')
    .bind(who.userId, reportKey, idempotencyKey, reportKey).first();
  const existing = await findReport();
  if (existing) return json({ format: existing.format, content: existing.content, duplicate: true }, 200, headers);
  const gateResult = await gate(env, request, { feature: 'reports', costCredits: EXPORT_COST_CREDITS, kind: 'report', subject: who, headers });
  if (!gateResult.ok) return gateResult.response;
  const clean = sanitizeComparison(comparison);
  const rec = recommend(clean.tickets[0], clean.tickets[1], clean.priority || 'balanced');
  const lines = [
    'SeatReveal seat report',
    'Generated: ' + new Date().toISOString(),
    '',
    ...clean.tickets.map((ticket, index) => [
      'Ticket ' + (index ? 'B' : 'A') + ': ' + [ticket.venue, ticket.event, ticket.date, 'section ' + (ticket.section ?? ''), 'row ' + (ticket.row ?? ''), 'seat ' + (ticket.seat ?? '')].filter(Boolean).join(' · '),
      '  price: ' + (ticket.price ?? 'unknown') + ' ' + (ticket.currency || '') + ', fees: ' + (ticket.fees ?? 'unknown'),
      '  view disclosure: ' + (ticket.restriction || 'unknown') + (ticket.angle ? ' — ' + ticket.angle : ''),
      '  evidence: ' + [ticket.source, ticket.photo, ticket.chart].filter(Boolean).join(' | ') || 'none on file'
    ].join('\n')),
    '',
    'Recommendation: ' + (rec.pick === null ? 'no winner' : 'Ticket ' + (rec.pick ? 'A' : 'B')),
    ...rec.lines.map(line => '- ' + line),
    '',
    'Note: a venue seating map is not the exact seat view. Confirm evidence on the original listing before buying.'
  ];
  const content = lines.join('\n');
  const saved = await env.DB.prepare('INSERT INTO reports (idempotency_key, user_id, format, content) VALUES (?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING')
    .bind(reportKey, gateResult.userId, 'txt', content).run();
  if (!saved.meta.changes) {
    const stored = await findReport();
    return json({ format: stored.format, content: stored.content, duplicate: true }, 200, headers);
  }
  await recordUsage(env, { eventId: 'report:' + reportKey, userId: gateResult.userId, kind: 'report', meta: { via: gateResult.via } });
  return json({ format: 'txt', content }, 201, gateResult.headers);
}

async function handleLead(env, request) {
  let body;
  try { body = await readJson(request); } catch (error) { return bad(error.message, error.status || 400); }
  const email = String(body.email || '').trim().slice(0, 254);
  const purpose = String(body.purpose || '').trim().slice(0, 120);
  // Explicit opt-in only: consent must be literally true. No pre-ticked boxes.
  if (body.consent !== true) return bad('Explicit consent (consent: true) is required.', 422);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad('A valid email address is required.', 422);
  if (!purpose) return bad('purpose is required.', 422);
  const recipient = String(env.LEAD_RECIPIENT || '').trim() || null;
  const result = await createLead(env, { email, purpose, recipient });
  // Nothing is sent anywhere: leads are stored locally and delivered to the agreed
  // recipient only when the owner authorizes a channel. Track accepted leads via status.
  return json({ status: result.status, note: 'Stored with your consent. No message is sent until the owner authorizes delivery to: ' + (recipient || 'a named recipient (not yet configured)') }, 201);
}

async function handleOutboundClick(env, request) {
  let body;
  try { body = await readJson(request, 8 * 1024); } catch (error) { return bad(error.message, error.status || 400); }
  const approved = isApprovedOutbound(String(body.url || ''));
  if (!approved) return bad('Only approved outbound links can be tracked.', 422);
  await recordOutboundClick(env, { url: approved, label: String(body.label || '').slice(0, 80) || null });
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

async function handleApiCompare(env, request, key) {
  let body;
  try { body = await readJson(request); } catch (error) { return bad(error.message, error.status || 400); }
  const tickets = Array.isArray(body.tickets) ? body.tickets.slice(0, 2) : [];
  const errors = tickets.flatMap((ticket, index) => validateTicket(ticket, index));
  if (!tickets.length) errors.push('tickets must be a non-empty array');
  if (errors.length) return bad(errors.join('; '), 422);
  const idempotencyKey = request.headers.get('idempotency-key');
  if (!idempotencyKey || idempotencyKey.length > 120) return bad('Idempotency-Key header is required', 400);
  const day = new Date().toISOString().slice(0, 10);
  const kind = 'api:' + key.id + ':' + day;
  const eventId = 'api-compare:' + key.id + ':' + idempotencyKey;
  const recorded = await recordUsage(env, { eventId, userId: key.user_id, kind, meta: { idempotencyKey } });
  if (!recorded.recorded) return json({ error: 'duplicate idempotency key', idempotencyKey }, 409);
  const used = await countUsage(env, { userId: key.user_id, kind, since: day });
  if (used > key.daily_quota) return json({ error: 'daily quota exceeded', quota: key.daily_quota }, 429);
  const rec = recommend(tickets[0], tickets[1] || null, ['balanced', 'budget', 'view'].includes(body.priority) ? body.priority : 'balanced');
  return json({ recommendation: rec, recorded: true });
}

async function handleApiExport(env, request, key) {
  const response = await handleExport(env, request);
  return response;
}

export async function apiRoutes(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/plans' && request.method === 'GET') return json(publicPlans());

  if (path === '/api/me' && request.method === 'GET') {
    const headers = new Headers();
    const who = await actor(env, request, headers);
    const entitlements = await listEntitlements(env, who.userId);
    const credits = await getCredits(env, who.userId);
    return json({ userId: who.userId, kind: who.kind, entitlements, credits }, 200, headers);
  }

  if (path === '/api/export' && request.method === 'POST') return handleExport(env, request);
  if (path === '/api/report' && request.method === 'POST') return handleReport(env, request);
  if (path === '/api/leads' && request.method === 'POST') return handleLead(env, request);
  if (path === '/api/outbound/click' && request.method === 'POST') return handleOutboundClick(env, request);

  if (path === '/api/openapi.json' && request.method === 'GET') {
    return json({
      openapi: '3.1.0',
      info: { title: 'SeatReveal API', version: '1.0.0', description: 'Scoped seat-comparison API. Requires an API key created by a signed-in user (POST /studio-access/api-key). Usage is metered and deduplicated; daily quotas apply.' },
      servers: [{ url: url.origin }],
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
      paths: {
        '/api/v1/compare': {
          post: {
            security: [{ bearer: [] }],
            summary: 'Compare up to two tickets (scope: compare)',
            parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }],
            requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { tickets: { type: 'array', items: { type: 'object' } }, priority: { type: 'string', enum: ['balanced', 'budget', 'view'] } } } } } },
            responses: { 200: { description: 'Recommendation' }, 409: { description: 'Duplicate idempotency key' }, 422: { description: 'Validation error' }, 429: { description: 'Quota exceeded' }, 401: { description: 'Invalid API key' } }
          }
        },
        '/api/v1/export': {
          post: {
            security: [{ bearer: [] }],
            summary: 'Premium sanitized export (scope: export). Costs 1 credit or requires the premium_export entitlement.',
            parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }],
            responses: { 200: { description: 'Export content' }, 402: { description: 'Payment required' }, 401: { description: 'Invalid API key' } }
          }
        }
      }
    });
  }

  if (path === '/api/v1/compare' && request.method === 'POST') {
    const key = await authenticateApiKey(env, request.headers.get('authorization')?.replace(/^Bearer\s+/i, ''));
    if (!key) return json({ error: 'invalid or disabled API key' }, 401);
    if (!key.scopes.includes('compare')) return json({ error: 'API key lacks the compare scope' }, 403);
    return handleApiCompare(env, request, key);
  }

  if (path === '/api/v1/export' && request.method === 'POST') {
    const key = await authenticateApiKey(env, request.headers.get('authorization')?.replace(/^Bearer\s+/i, ''));
    if (!key) return json({ error: 'invalid or disabled API key' }, 401);
    if (!key.scopes.includes('export')) return json({ error: 'API key lacks the export scope' }, 403);
    // API exports are billed against the key owner's credits/entitlements.
    return handleApiExport(env, request, key);
  }

  if (path === '/paddle/webhook' && request.method === 'POST') {
    if (!env.PADDLE_WEBHOOK_SECRET) return json({ error: 'Paddle webhook is not configured; integration is inactive.' }, 503);
    const rawBody = await request.text();
    const verified = await verifyWebhookSignature(rawBody, request.headers.get('paddle-signature'), env.PADDLE_WEBHOOK_SECRET);
    if (!verified.ok) return json({ error: 'signature verification failed: ' + verified.error }, 401);
    let event;
    try { event = JSON.parse(rawBody); } catch { return bad('invalid JSON', 400); }
    const result = await handlePaddleEvent(env, event);
    return json({ received: true, ...result });
  }

  return null;
}
