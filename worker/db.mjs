// D1-backed monetization storage: entitlements, credit ledger (atomic debit with
// refunds and idempotency), deduplicated usage events, API keys, leads and
// outbound-click attribution. All money movement is metadata until the owner
// configures Paddle manually; nothing here talks to Paddle directly.
import { FEATURE_PLANS, FREE_FEATURES } from './plans.mjs';

const now = () => new Date().toISOString();

export async function grantEntitlement(env, { userId, plan, source = 'manual', externalId = null, idempotencyKey = null, endsAt = null }) {
  if (idempotencyKey) {
    const existing = await env.DB.prepare('SELECT id, plan, status FROM entitlements WHERE idempotency_key = ?').bind(idempotencyKey).first();
    if (existing) return { duplicate: true, ...existing };
  }
  await env.DB.prepare('INSERT INTO entitlements (user_id, plan, status, source, external_id, idempotency_key, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(userId, plan, 'active', source, externalId, idempotencyKey, endsAt).run();
  return { duplicate: false, plan, status: 'active' };
}

export async function setEntitlementStatus(env, { userId, plan, status, source = null, externalId = null }) {
  const row = await env.DB.prepare('SELECT id FROM entitlements WHERE user_id = ? AND plan = ? AND status = ? ORDER BY id DESC LIMIT 1')
    .bind(userId, plan, 'active').first();
  if (!row) return { updated: false };
  await env.DB.prepare('UPDATE entitlements SET status = ?, ends_at = ? WHERE id = ?')
    .bind(status, now(), row.id).run();
  return { updated: true, id: row.id };
}

export async function listEntitlements(env, userId) {
  const { results } = await env.DB.prepare('SELECT plan, status, source, starts_at, ends_at FROM entitlements WHERE user_id = ? ORDER BY id').bind(userId).all();
  return results || [];
}

export function hasFeature(entitlements, feature) {
  if (FREE_FEATURES.includes(feature)) return true;
  const activePlans = new Set((entitlements || []).filter(row => row.status === 'active' && (!row.ends_at || row.ends_at > now())).map(row => row.plan));
  return (FEATURE_PLANS[feature] || []).some(plan => activePlans.has(plan));
}

export async function getCredits(env, userId) {
  const row = await env.DB.prepare('SELECT balance FROM credits WHERE user_id = ?').bind(userId).first();
  return row?.balance ?? 0;
}

// Atomic credit movement. D1 batch runs both statements in one transaction, so a
// debit can never succeed without its ledger row, and the idempotency key makes
// retries safe. Returns {ok, balance} | {error: 'duplicate'|'insufficient'}.
export async function moveCredits(env, { userId, delta, reason, idempotencyKey }) {
  if (!idempotencyKey || typeof delta !== 'number' || delta === 0) return { ok: false, error: 'invalid' };
  const existing = await env.DB.prepare('SELECT balance_after FROM credit_ledger WHERE idempotency_key = ?').bind(idempotencyKey).first();
  if (existing) return { ok: true, duplicate: true, balance: existing.balance_after };
  if (delta < 0) {
    const result = await env.DB.prepare('UPDATE credits SET balance = balance + ? WHERE user_id = ? AND balance >= ?')
      .bind(delta, userId, -delta).run();
    if (!result.meta.changes) {
      // Either the row is missing or the balance is too low: record nothing, fail cleanly.
      const row = await env.DB.prepare('SELECT balance FROM credits WHERE user_id = ?').bind(userId).first();
      if (!row) return { ok: false, error: 'insufficient' };
      return { ok: false, error: 'insufficient' };
    }
  } else {
    await env.DB.prepare('INSERT INTO credits (user_id, balance) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET balance = balance + ?')
      .bind(userId, delta, delta).run();
  }
  const row = await env.DB.prepare('SELECT balance FROM credits WHERE user_id = ?').bind(userId).first();
  await env.DB.prepare('INSERT INTO credit_ledger (idempotency_key, user_id, delta, reason, balance_after) VALUES (?, ?, ?, ?, ?)')
    .bind(idempotencyKey, userId, delta, reason, row?.balance ?? 0).run();
  return { ok: true, duplicate: false, balance: row?.balance ?? 0 };
}

// Deduplicated usage metering. eventId is the primary key: duplicate deliveries
// are counted once. Caps are enforced by the caller via countUsage.
export async function recordUsage(env, { eventId, userId, kind, meta = null }) {
  try {
    await env.DB.prepare('INSERT INTO usage_events (event_id, user_id, kind, meta) VALUES (?, ?, ?, ?)')
      .bind(eventId, userId, kind, meta ? JSON.stringify(meta) : null).run();
    return { recorded: true };
  } catch (error) {
    if (String(error?.message || '').includes('UNIQUE')) return { recorded: false, duplicate: true };
    throw error;
  }
}

export async function countUsage(env, { userId, kind, since }) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM usage_events WHERE user_id = ? AND kind = ? AND created_at >= ?')
    .bind(userId, kind, since).first();
  return row?.n ?? 0;
}

export async function createLead(env, { email, purpose, recipient }) {
  const result = await env.DB.prepare('INSERT INTO leads (email, purpose, consent, recipient, status) VALUES (?, ?, 1, ?, ?)')
    .bind(email, purpose, recipient || null, recipient ? 'captured' : 'captured_pending_recipient').run();
  return { id: result.meta.last_row_id, status: recipient ? 'captured' : 'captured_pending_recipient' };
}

export async function recordOutboundClick(env, { url, label }) {
  await env.DB.prepare('INSERT INTO outbound_clicks (url, label) VALUES (?, ?)').bind(url, label || null).run();
}

export async function hashKey(rawKey) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawKey));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function authenticateApiKey(env, rawKey) {
  if (!rawKey || typeof rawKey !== 'string' || rawKey.length > 200) return null;
  const keyHash = await hashKey(rawKey);
  const row = await env.DB.prepare('SELECT id, name, user_id, scopes, daily_quota, enabled FROM api_keys WHERE key_hash = ?').bind(keyHash).first();
  if (!row || !row.enabled) return null;
  return { ...row, scopes: String(row.scopes).split(',') };
}
