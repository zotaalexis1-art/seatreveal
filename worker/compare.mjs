// Server-side seat comparison. Mirrors the client-side rules in dist/index.html
// so API consumers get the same recommendation logic.
const VENUES = [
  { names: ['Bell Centre', 'Centre Bell'], map: 'https://centrebell.ca/en/venue-maps' },
  { names: ['Scotiabank Arena', 'Air Canada Centre'], map: 'https://www.scotiabankarena.com/events-and-tickets/seating' },
  { names: ['Madison Square Garden'], map: 'https://www.msg.com/madison-square-garden/seating' }
];

export function normalize(value) {
  return String(value ?? '').trim().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
export function venueFor(name) {
  const wanted = normalize(name);
  return VENUES.find(venue => venue.names.some(candidate => normalize(candidate) === wanted)) || null;
}

const amount = value => value !== '' && value != null && Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value) * 100) : null;
const total = ticket => amount(ticket.price) === null || amount(ticket.fees) === null ? null : amount(ticket.price) + amount(ticket.fees);

export function validateTicket(ticket, index) {
  const errors = [];
  if (!ticket || typeof ticket !== 'object') return ['tickets[' + index + '] must be an object'];
  if (!String(ticket.venue || '').trim()) errors.push('tickets[' + index + '].venue is required');
  if (!String(ticket.section || '').trim()) errors.push('tickets[' + index + '].section is required');
  for (const key of ['source', 'chart', 'photo']) {
    if (ticket[key]) {
      try {
        const parsed = new URL(String(ticket[key]));
        if (parsed.protocol !== 'https:') errors.push('tickets[' + index + '].' + key + ' must be an HTTPS URL');
      } catch {
        errors.push('tickets[' + index + '].' + key + ' must be a valid URL');
      }
    }
  }
  return errors;
}

// Returns {pick, lines, mismatch} — pick is 0/1 or null, same semantics as the client.
export function recommend(a, b, priority = 'balanced') {
  if (!b) return { pick: null, lines: [], mismatch: false };
  const venueA = venueFor(a.venue), venueB = venueFor(b.venue);
  const mismatch = (!(venueA && venueA === venueB) && normalize(a.venue) !== normalize(b.venue)) ||
    !normalize(a.event) || normalize(a.event) !== normalize(b.event) ||
    a.date !== b.date || !a.currency || a.currency === 'OTHER' || a.currency !== b.currency;
  if (mismatch) return { pick: null, lines: ['mismatch'], mismatch: true };
  const x = total(a), y = total(b);
  const known = x !== null && y !== null;
  const cheaper = known && x !== y ? Number(y < x) : null;
  const clearer = a.restriction === 'clear' && b.restriction === 'limited' ? 0 : b.restriction === 'clear' && a.restriction === 'limited' ? 1 : null;
  const lines = [];
  if (known) lines.push(cheaper === null ? 'equal' : 'ticket ' + (cheaper === 0 ? 'A' : 'B') + ' costs less; difference ' + Math.abs(x - y) / 100 + ' ' + a.currency);
  else lines.push('totals unknown until both fees are entered');
  lines.push(clearer === null ? 'no winner on view evidence' : 'ticket ' + (clearer === 0 ? 'A' : 'B') + ' has the more favorable disclosure');
  const conflict = cheaper !== null && clearer !== null && cheaper !== clearer;
  if (conflict) lines.push('mixed: one is cheaper, the other has the better view disclosure');
  const pick = priority === 'budget' ? cheaper : priority === 'view' ? clearer : known && !conflict ? (clearer ?? cheaper) : null;
  return { pick, lines, mismatch: false };
}
