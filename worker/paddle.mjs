// App-side Paddle adapter. Paddle stays MANUAL: this worker never creates
// products, prices, keys or checkout sessions. It only verifies signed webhook
// events and records entitlements. Without PADDLE_WEBHOOK_SECRET configured the
// webhook route is inactive (503), so no integration is live by default.
//
// Paddle signs notifications with the header `Paddle-Signature: ts=<unix>;h1=<hex>`
// where h1 = HMAC-SHA256(secret, `${ts}:${rawBody}`).
import { grantEntitlement, setEntitlementStatus, moveCredits } from './db.mjs';
import { planById } from './plans.mjs';

const paddleEncoder = new TextEncoder();

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', paddleEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, paddleEncoder.encode(message));
  return [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyWebhookSignature(rawBody, signatureHeader, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret || !signatureHeader) return { ok: false, error: 'not_configured' };
  const parts = Object.fromEntries(String(signatureHeader).split(';').map(pair => pair.split('=').map(value => value.trim())).filter(pair => pair.length === 2 && pair[0]));
  const ts = Number(parts.ts), expected = parts.h1;
  if (!Number.isFinite(ts) || !expected) return { ok: false, error: 'malformed_signature' };
  if (Math.abs(nowSeconds - ts) > 300) return { ok: false, error: 'stale_timestamp' };
  const actual = await hmacHex(secret, `${ts}:${rawBody}`);
  if (!timingSafeEqual(actual, expected)) return { ok: false, error: 'bad_signature' };
  return { ok: true, ts };
}

// Maps a verified Paddle event onto local state. Every event is recorded exactly
// once (event_id primary key) so duplicate deliveries are safe.
export async function handlePaddleEvent(env, event) {
  const eventId = String(event?.event_id || '');
  const type = String(event?.event_type || '');
  if (!eventId || !type) return { ok: false, error: 'invalid_event' };
  const existing = await env.DB.prepare('SELECT event_id FROM paddle_events WHERE event_id = ?').bind(eventId).first();
  if (existing) return { ok: true, duplicate: true };
  await env.DB.prepare('INSERT INTO paddle_events (event_id, type, payload) VALUES (?, ?, ?)')
    .bind(eventId, type, JSON.stringify(event)).run();

  const data = event.data || {};
  const custom = data.custom_data || {};
  const plan = planById(custom.plan || data.plan || '');
  const userId = String(custom.user_id || '');
  if (!userId) return { ok: true, ignored: 'no_user' };

  if (type === 'transaction.completed' && plan) {
    if (plan.credits) {
      await moveCredits(env, { userId, delta: plan.credits, reason: 'paddle:' + type, idempotencyKey: 'paddle:' + eventId });
    } else {
      const endsAt = plan.interval === 'month' ? addInterval(new Date(), 31) : plan.interval === 'year' ? addInterval(new Date(), 366) : null;
      await grantEntitlement(env, { userId, plan: plan.id, source: 'paddle', externalId: data.id || null, idempotencyKey: 'paddle:' + eventId, endsAt });
    }
  } else if (type === 'subscription.created' || type === 'subscription.updated' || type === 'subscription.activated') {
    if (plan && data.status === 'active') {
      const endsAt = data.current_billing_period?.ends_at || addInterval(new Date(), plan.interval === 'year' ? 366 : 31);
      await grantEntitlement(env, { userId, plan: plan.id, source: 'paddle', externalId: data.id || null, idempotencyKey: 'paddle:' + eventId, endsAt });
    }
  } else if (type === 'subscription.cancelled' || type === 'subscription.past_due') {
    if (plan) await setEntitlementStatus(env, { userId, plan: plan.id, status: 'cancelled' });
  } else if (type === 'transaction.refunded' || type === 'transaction.payment_failed') {
    if (plan) {
      if (plan.credits) {
        await moveCredits(env, { userId, delta: -plan.credits, reason: 'paddle:' + type, idempotencyKey: 'paddle:' + eventId });
      } else {
        await setEntitlementStatus(env, { userId, plan: plan.id, status: 'refunded' });
      }
    }
  }
  return { ok: true, type };
}

function addInterval(date, days) {
  return new Date(date.getTime() + days * 86400000).toISOString();
}

// Local test fixture helper: builds a correctly signed notification body so the
// adapter can be verified without any real Paddle account or key.
export async function signFixture(rawBody, secret, ts = Math.floor(Date.now() / 1000)) {
  return `ts=${ts};h1=${await hmacHex(secret, `${ts}:${rawBody}`)}`;
}
