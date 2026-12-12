import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeObject, sanitizeComparison, sanitizeUrl, toCsv } from '../worker/sanitize.mjs';

test('strips barcode, QR, order and account fields from exports', () => {
  const dirty = {
    venue: 'Scotiabank Arena', section: '112', row: '5', seat: '14',
    barcode: '0123456789012', qrCode: 'https://example.com/qr/abc', orderNumber: 'ORD-998877',
    account: 'acct-123', customerEmail: 'fan@example.com', name: 'J DOE', price: '120'
  };
  const clean = sanitizeComparison({ tickets: [dirty] });
  const json = JSON.stringify(clean);
  for (const banned of ['barcode', 'qrCode', 'ORD-998877', 'acct-123', 'fan@example.com', 'J DOE', '0123456789012']) {
    assert.ok(!json.includes(banned), 'export must not contain ' + banned);
  }
  assert.equal(clean.tickets[0].section, '112');
  assert.equal(clean.tickets[0].price, '120');
});

test('strips credential query params from outbound URLs', () => {
  assert.equal(sanitizeUrl('https://ticket.example.com/buy?order=123&token=abc'), 'https://ticket.example.com/buy');
  assert.equal(sanitizeUrl('http://insecure.example.com/'), null);
  assert.equal(sanitizeUrl('https://user:pass@example.com/'), 'https://example.com/');
  assert.equal(sanitizeUrl('not a url'), null);
});

test('csv export contains only whitelisted comparison fields', () => {
  const csv = toCsv({ priority: 'balanced', tickets: [{ venue: 'Bell Centre', section: '200', price: '80', fees: '10', currency: 'CAD', barcode: 'XYZ123456789' }] });
  assert.ok(csv.startsWith('ticket,venue,event,date,section,row,seat,price'));
  assert.ok(csv.includes('Bell Centre'));
  assert.ok(!csv.includes('XYZ123456789'));
});

test('sanitizeObject drops sensitive keys at any depth but keeps seat data', () => {
  const clean = sanitizeObject({ a: { orderId: '1', section: '102' }, list: [{ qrcode: 'x', seat: '3' }] });
  assert.equal(clean.a.section, '102');
  assert.equal(clean.a.orderId, undefined);
  assert.equal(clean.list[0].seat, '3');
  assert.equal(clean.list[0].qrcode, undefined);
});
