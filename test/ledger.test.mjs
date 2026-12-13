import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, env } from './helpers.mjs';
import { moveCredits, getCredits, recordUsage, countUsage, grantEntitlement, listEntitlements, setEntitlementStatus, hasFeature, createLead } from '../worker/db.mjs';
import { apiRoutes } from '../worker/api.mjs';

test('each account can retry credit movements independently without changing its balance twice', async () => {
  const fixture = env(fakeD1());
  for (const userId of ['account-a', 'account-b']) {
    const grant = await moveCredits(fixture, { userId, delta: 2, reason: 'fixture', idempotencyKey: 'grant' });
    assert.equal(grant.balance, 2);
    const request = { userId, delta: -1, reason: 'report', idempotencyKey: 'export' };
    const results = await Promise.all([moveCredits(fixture, request), moveCredits(fixture, request)]);
    assert.deepEqual(results.map(result => result.duplicate).sort(), [false, true]);
    assert.equal(await getCredits(fixture, userId), 1);
  }
});

test('a report replay remains private to its original browser identity', async () => {
  const fixture = env(fakeD1());
  const guest = crypto.randomUUID();
  await moveCredits(fixture, { userId: 'guest:' + guest, delta: 1, reason: 'fixture', idempotencyKey: 'credit' });
  const request = id => new Request('https://fixture.example/api/report', {
    method: 'POST',
    headers: { Cookie: '__Host-studio_guest=' + id, 'Idempotency-Key': 'saved-report' },
    body: JSON.stringify({ tickets: [{ venue: 'Fixture Hall', section: '101' }, { venue: 'Fixture Hall', section: '102' }] }),
  });
  const report = await apiRoutes(request(guest), fixture);
  assert.equal(report.status, 201);
  const replay = await apiRoutes(request(guest), fixture);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).content, (await report.json()).content);
  assert.equal(await getCredits(fixture, 'guest:' + guest), 0);
  assert.equal((await apiRoutes(request(crypto.randomUUID()), fixture)).status, 402);
});

test('credit grant then atomic debit', async () => {
  const db = fakeD1();
  const e = env(db);
  let r = await moveCredits(e, { userId: 'u1', delta: 10, reason: 'purchase', idempotencyKey: 'k1' });
  assert.equal(r.ok, true);
  assert.equal(await getCredits(e, 'u1'), 10);
  r = await moveCredits(e, { userId: 'u1', delta: -3, reason: 'export', idempotencyKey: 'k2' });
  assert.equal(r.ok, true);
  assert.equal(r.balance, 7);
  assert.equal(await getCredits(e, 'u1'), 7);
});

test('debit is rejected when balance is insufficient and ledger stays empty', async () => {
  const db = fakeD1();
  const e = env(db);
  await moveCredits(e, { userId: 'u1', delta: 2, reason: 'purchase', idempotencyKey: 'k1' });
  const r = await moveCredits(e, { userId: 'u1', delta: -5, reason: 'export', idempotencyKey: 'k2' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'insufficient');
  assert.equal(await getCredits(e, 'u1'), 2);
  const { results } = await db.prepare('SELECT COUNT(*) AS n FROM credit_ledger').bind().all();
  assert.equal(results[0].n, 1);
});

test('debit on unknown user fails as insufficient (no negative balances)', async () => {
  const db = fakeD1();
  const e = env(db);
  const r = await moveCredits(e, { userId: 'ghost', delta: -1, reason: 'export', idempotencyKey: 'k9' });
  assert.equal(r.ok, false);
  assert.equal(await getCredits(e, 'ghost'), 0);
});

test('idempotent retry returns the original balance without double-charging', async () => {
  const db = fakeD1();
  const e = env(db);
  await moveCredits(e, { userId: 'u1', delta: 5, reason: 'purchase', idempotencyKey: 'k1' });
  const first = await moveCredits(e, { userId: 'u1', delta: -2, reason: 'export', idempotencyKey: 'k2' });
  const retry = await moveCredits(e, { userId: 'u1', delta: -2, reason: 'export', idempotencyKey: 'k2' });
  assert.equal(first.ok, true);
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.balance, 3);
  assert.equal(await getCredits(e, 'u1'), 3);
});

test('refund credits back via positive delta with its own idempotency key', async () => {
  const db = fakeD1();
  const e = env(db);
  await moveCredits(e, { userId: 'u1', delta: 5, reason: 'purchase', idempotencyKey: 'k1' });
  await moveCredits(e, { userId: 'u1', delta: -5, reason: 'report', idempotencyKey: 'k2' });
  const refund = await moveCredits(e, { userId: 'u1', delta: 5, reason: 'refund', idempotencyKey: 'k3' });
  assert.equal(refund.ok, true);
  assert.equal(await getCredits(e, 'u1'), 5);
});

test('usage events are deduplicated by event id and counted for caps', async () => {
  const db = fakeD1();
  const e = env(db);
  const a = await recordUsage(e, { eventId: 'e1', userId: 'u1', kind: 'export' });
  const b = await recordUsage(e, { eventId: 'e1', userId: 'u1', kind: 'export' });
  assert.equal(a.recorded, true);
  assert.equal(b.recorded, false);
  assert.equal(b.duplicate, true);
  assert.equal(await countUsage(e, { userId: 'u1', kind: 'export', since: '2000-01-01' }), 1);
});

test('entitlements grant once per idempotency key and drive feature checks', async () => {
  const db = fakeD1();
  const e = env(db);
  const g1 = await grantEntitlement(e, { userId: 'u1', plan: 'lifetime', source: 'test', idempotencyKey: 'p1' });
  const g2 = await grantEntitlement(e, { userId: 'u1', plan: 'lifetime', source: 'test', idempotencyKey: 'p1' });
  assert.equal(g1.duplicate, false);
  assert.equal(g2.duplicate, true);
  let list = await listEntitlements(e, 'u1');
  assert.equal(hasFeature(list, 'premium_export'), true);
  assert.equal(hasFeature(list, 'seat_lookup'), true); // free feature always allowed
  await setEntitlementStatus(e, { userId: 'u1', plan: 'lifetime', status: 'refunded' });
  list = await listEntitlements(e, 'u1');
  assert.equal(hasFeature(list, 'premium_export'), false);
});

test('leads require explicit consent and store the configured recipient only', async () => {
  const db = fakeD1();
  const e = env(db);
  const lead = await createLead(e, { email: 'fan@example.com', purpose: 'seat alerts', recipient: null });
  assert.equal(lead.status, 'captured_pending_recipient');
  const row = await db.prepare('SELECT email, consent, recipient FROM leads').bind().first();
  assert.equal(row.consent, 1);
  assert.equal(row.recipient, null);
});
