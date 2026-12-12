// Defense-in-depth sanitizer for anything that leaves the app (exports, reports,
// API responses, affiliate URLs, analytics). Barcodes, QR codes, order numbers and
// account details must never appear in exports, outbound URLs or analytics.
const SENSITIVE_KEY = /barcode|qr|qrcode|order|serial|account|password|token|secret|email|phone|card|cvv|name|address|ip\b/i;
const SENSITIVE_VALUE = /^[A-Z0-9]{8,}$/; // looks like a barcode/serial/order token

export function sanitizeValue(value, key = '') {
  if (SENSITIVE_KEY.test(key)) return undefined;
  if (value === null || value === undefined) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (SENSITIVE_KEY.test(key) || SENSITIVE_VALUE.test(value.trim())) return undefined;
    return value.slice(0, 500);
  }
  if (Array.isArray(value)) {
    return value.map(item => sanitizeValue(item, key)).filter(item => item !== undefined);
  }
  if (typeof value === 'object') return sanitizeObject(value);
  return undefined;
}

export function sanitizeObject(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [key, value] of Object.entries(input)) {
    const clean = sanitizeValue(value, key);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

// Whitelist of fields that are safe to export for a seat comparison.
const EXPORT_FIELDS = ['venue', 'event', 'date', 'section', 'row', 'seat', 'price', 'fees', 'currency', 'restriction', 'angle', 'source', 'chart', 'photo', 'exact'];

export function sanitizeComparison(comparison) {
  const clean = sanitizeObject(comparison);
  const tickets = Array.isArray(clean.tickets) ? clean.tickets.map(ticket => sanitizeObject(ticket)) : [];
  const out = {};
  for (const key of EXPORT_FIELDS) {
    if (clean[key] !== undefined) out[key] = clean[key];
  }
  out.tickets = tickets.map(ticket => {
    const t = {};
    for (const key of EXPORT_FIELDS) if (ticket[key] !== undefined) t[key] = ticket[key];
    return t;
  });
  if (clean.priority) out.priority = String(clean.priority).slice(0, 20);
  return out;
}

export function sanitizeUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    // Strip any credential-like or tracking query params that could carry private data.
    parsed.username = '';
    parsed.password = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_KEY.test(key)) parsed.searchParams.delete(key);
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function toCsv(comparison) {
  const clean = sanitizeComparison(comparison);
  const header = ['ticket', 'venue', 'event', 'date', 'section', 'row', 'seat', 'price', 'fees', 'currency', 'restriction', 'angle', 'source', 'chart', 'photo'];
  const escape = value => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const rows = [header.join(',')];
  (clean.tickets || []).forEach((ticket, index) => {
    rows.push(['Ticket ' + (index ? 'B' : 'A'), ticket.venue, ticket.event, ticket.date, ticket.section, ticket.row, ticket.seat, ticket.price, ticket.fees, ticket.currency, ticket.restriction, ticket.angle, ticket.source, ticket.chart, ticket.photo].map(escape).join(','));
  });
  if (clean.priority) rows.push(['priority', clean.priority].map(escape).join(','));
  return rows.join('\r\n') + '\r\n';
}
