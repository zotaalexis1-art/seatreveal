import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommend, validateTicket, venueFor, normalize } from '../worker/compare.mjs';

const base = { venue: 'Scotiabank Arena', event: 'Maple Leafs vs Canadiens', date: '2026-12-20', currency: 'CAD', section: '112', price: '120', fees: '15', restriction: 'unknown' };

test('mismatched venue/event/date/currency yields mismatch, no pick', () => {
  const r = recommend(base, { ...base, date: '2026-12-21' });
  assert.equal(r.mismatch, true);
  assert.equal(r.pick, null);
});

test('cheaper ticket wins on budget, clearer disclosure on view, combined when aligned', () => {
  const cheap = { ...base, price: '90', fees: '15', restriction: 'limited' };
  const pricey = { ...base, section: '102', price: '150', fees: '15', restriction: 'clear' };
  assert.equal(recommend(cheap, pricey, 'budget').pick, 0);
  assert.equal(recommend(cheap, pricey, 'view').pick, 1);
  const aligned = recommend({ ...cheap, restriction: 'clear' }, pricey, 'balanced');
  assert.equal(aligned.pick, 0); // cheaper AND clearer
  const conflict = recommend(cheap, pricey, 'balanced');
  assert.equal(conflict.pick, null); // cheaper vs clearer conflict → no auto pick
});

test('line labels name the correct ticket', () => {
  const cheapClear = { ...base, price: '90', fees: '15', restriction: 'clear' };
  const priceyLimited = { ...base, section: '102', price: '150', fees: '15', restriction: 'limited' };
  const r = recommend(cheapClear, priceyLimited, 'balanced');
  assert.equal(r.pick, 0); // A is cheaper and clearer
  assert.ok(r.lines.some(line => line.includes('ticket A costs less')));
  assert.ok(r.lines.some(line => line.includes('ticket A has the more favorable')));
  const r2 = recommend(priceyLimited, cheapClear, 'balanced');
  assert.equal(r2.pick, 1); // B is cheaper and clearer
  assert.ok(r2.lines.some(line => line.includes('ticket B costs less')));
});

test('equal totals and unknown fees are handled without crashing', () => {
  const r = recommend({ ...base, fees: '' }, { ...base, section: '102', fees: '' });
  assert.equal(r.mismatch, false);
  assert.ok(r.lines.some(line => line.includes('unknown')));
});

test('venue aliases normalize to the same venue', () => {
  assert.equal(venueFor('Air Canada Centre'), venueFor('Scotiabank Arena'));
  assert.equal(normalize('Centre  Bell!'), 'centre bell');
});

test('validateTicket requires venue/section and HTTPS evidence URLs', () => {
  assert.ok(validateTicket({}, 0).length >= 2);
  assert.ok(validateTicket({ venue: 'MSG', section: '1', source: 'http://x.example' }, 0).some(e => e.includes('HTTPS')));
  assert.equal(validateTicket({ venue: 'MSG', section: '1', source: 'https://example.com/x' }, 0).length, 0);
});
