import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, env } from './helpers.mjs';
import { verifyWebhookSignature, handlePaddleEvent, signFixture } from '../worker/paddle.mjs';
import { getCredits, listEntitlements, hasFeature } from '../worker/db.mjs';

const SECRET = 'test-secret-not-a-real-paddle-key';

test('accepts a correctly signed Paddle notification', async () => {
  const body = JSON.stringify({ event_id: 'evt_1', event_type: 'transaction.completed', data: {} });
  const signature = await signFixture(body, SECRET, 1000);
  const verified = await verifyWebhookSignature(body, signature, SECRET, 1000);
  assert.equal(verified.ok, true);
});

test('rejects tampered body, wrong secret, stale timestamp and malformed header', async () => {
  const body = JSON.stringify({ event_id: 'evt_1', event_type: 'transaction.completed', data: {} });
  const signature = await signFixture(body, SECRET, 1000);
  assert.equal((await verifyWebhookSignature(body + ' ', signature, SECRET, 1000)).ok, false);
  assert.equal((await verifyWebhookSignature(body, signature, 'other-secret', 1000)).ok, false);
  assert.equal((await verifyWebhookSignature(body, signature, SECRET, 1000 + 400)).ok, false);
  assert.equal((await verifyWebhookSignature(body, 'h1=abc', SECRET, 1000)).ok, false);
  assert.equal((await verifyWebhookSignature(body, signature, '', 1000)).ok, false);
});

test('transaction.completed for a credit pack credits the ledger once', async () => {
  const db = fakeD1();
  const e = env(db);
  const event = { event_id: 'evt_credits', event_type: 'transaction.completed', data: { id: 'txn_1', custom_data: { plan: 'credits_10', user_id: 'u1' } } };
  const r1 = await handlePaddleEvent(e, event);
  const r2 = await handlePaddleEvent(e, event);
  assert.equal(r1.ok, true);
  assert.equal(r2.duplicate, true);
  assert.equal(await getCredits(e, 'u1'), 10);
});

test('subscription events grant and revoke entitlements; refunds flip status', async () => {
  const db = fakeD1();
  const e = env(db);
  await handlePaddleEvent(e, { event_id: 'evt_sub', event_type: 'subscription.activated', data: { id: 'sub_1', status: 'active', custom_data: { plan: 'monthly', user_id: 'u1' }, current_billing_period: { ends_at: '2027-01-12T00:00:00Z' } } });
  let list = await listEntitlements(e, 'u1');
  assert.equal(hasFeature(list, 'premium_export'), true);
  await handlePaddleEvent(e, { event_id: 'evt_cancel', event_type: 'subscription.cancelled', data: { id: 'sub_1', custom_data: { plan: 'monthly', user_id: 'u1' } } });
  list = await listEntitlements(e, 'u1');
  assert.equal(hasFeature(list, 'premium_export'), false);
  await handlePaddleEvent(e, { event_id: 'evt_life', event_type: 'transaction.completed', data: { id: 'txn_9', custom_data: { plan: 'lifetime', user_id: 'u2' } } });
  await handlePaddleEvent(e, { event_id: 'evt_refund', event_type: 'transaction.refunded', data: { id: 'txn_9', custom_data: { plan: 'lifetime', user_id: 'u2' } } });
  list = await listEntitlements(e, 'u2');
  assert.equal(list[0].status, 'refunded');
  assert.equal(hasFeature(list, 'premium_export'), false);
});
