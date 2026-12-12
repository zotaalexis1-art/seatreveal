const STUDIO_LIMIT = 3;
const STUDIO_CLIENT = '681290934264-kehndl0ftb1jb0m87elmh7i5juas6gmr.apps.googleusercontent.com';
const SESSION = '__Host-studio_google';
const CHALLENGE = '__Host-studio_nonce';
const GUEST = '__Host-studio_guest';
const AGE = '__Host-studio_age';
const GUEST_AGE = 60 * 60 * 24 * 180;
const googleIssuers = new Set(['accounts.google.com', 'https://accounts.google.com']);
const studioEncoder = new TextEncoder();
let googleKeySet = { expires: 0, keys: [] };

function studioCookie(request, name) {
  return (request.headers.get('cookie') || '').split(';').map(pair => pair.trim())
    .find(pair => pair.startsWith(name + '='))?.slice(name.length + 1) || '';
}
function studioSet(headers, name, value, seconds) {
  headers.append('Set-Cookie', name + '=' + value + '; Path=/; Max-Age=' + seconds + '; HttpOnly; Secure; SameSite=Lax');
}
function studioReply(value, status = 200, headers = new Headers()) {
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return Response.json(value, { status, headers });
}
function studioDecode(encoded) {
  return Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0));
}
async function studioKeys(reload = false) {
  if (!reload && Date.now() < googleKeySet.expires) return googleKeySet.keys;
  const response = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!response.ok) throw Error('Google keys unavailable');
  const { keys } = await response.json();
  const lifespan = Number(/max-age=(\d+)/i.exec(response.headers.get('cache-control') || '')?.[1] || 60);
  googleKeySet = { keys, expires: Date.now() + lifespan * 1000 };
  return keys;
}
async function studioVerify(request, token, nonce) {
  if (!token || token.length > 6000) return null;
  try {
    const segments = token.split('.');
    if (segments.length !== 3) return null;
    const [head, body, signature] = segments;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const header = JSON.parse(decoder.decode(studioDecode(head)));
    const claims = JSON.parse(decoder.decode(studioDecode(body)));
    const now = Math.floor(Date.now() / 1000);
    const host = new URL(request.url).host;
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' ||
        !googleIssuers.has(claims.iss) || claims.aud !== STUDIO_CLIENT ||
        (claims.azp && claims.azp !== STUDIO_CLIENT) ||
        typeof claims.sub !== 'string' || !claims.sub || typeof claims.nonce !== 'string' ||
        !claims.nonce.startsWith(host + ':') || (nonce && claims.nonce !== nonce) ||
        !Number.isFinite(claims.exp) || claims.exp <= now ||
        !Number.isFinite(claims.iat) || claims.iat > now + 120) return null;
    let key = (await studioKeys()).find(candidate => candidate.kid === header.kid);
    if (!key && googleKeySet.expires - Date.now() < 5000) {
      key = (await studioKeys(true)).find(candidate => candidate.kid === header.kid);
    }
    if (!key) return null;
    const publicKey = await crypto.subtle.importKey('jwk', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const verified = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, studioDecode(signature), studioEncoder.encode(head + '.' + body));
    return verified ? claims : null;
  } catch {
    return null;
  }
}
async function studioIdentity(request) {
  const claims = await studioVerify(request, studioCookie(request, SESSION));
  return claims ? { userId: 'google:' + claims.sub, sub: claims.sub } : null;
}
function studioGuest(request, headers) {
  const current = studioCookie(request, GUEST);
  if (/^[0-9a-f-]{36}$/.test(current)) return current;
  const id = crypto.randomUUID();
  studioSet(headers, GUEST, id, GUEST_AGE);
  return id;
}
function studioAgeRestricted(request) {
  return studioCookie(request, AGE) === 'restricted';
}
// Stable app-side identity: signed-in Google user when present, else the guest cookie id.
async function studioActor(request, env, headers) {
  const identity = await studioIdentity(request);
  if (identity) return { kind: 'user', userId: identity.userId };
  return { kind: 'guest', userId: 'guest:' + studioGuest(request, headers) };
}

async function studioAuth(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith('/studio-access/')) return null;
  const headers = new Headers();
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return studioReply({ error: 'Open the app and try again.' }, 403);
  if (path === '/studio-access/status' && request.method === 'GET') {
    const google = await studioIdentity(request);
    if (google) return studioReply({ signedIn: true, google: true, userId: 'google:' + google.sub }, 200, headers);
    const guest = studioGuest(request, headers);
    const previousNonce = studioCookie(request, CHALLENGE);
    const nonce = previousNonce.startsWith(url.host + ':') ? previousNonce : url.host + ':' + crypto.randomUUID();
    if (nonce !== previousNonce) studioSet(headers, CHALLENGE, nonce, 600);
    const row = await env.DB.prepare('SELECT uses FROM seatreveal_studio_guest_uses WHERE guest_id = ?').bind(guest).first();
    return studioReply({
      signedIn: false,
      remaining: Math.max(0, STUDIO_LIMIT - (row?.uses || 0)),
      ageRestricted: studioAgeRestricted(request),
      nonce,
      clientId: STUDIO_CLIENT
    }, 200, headers);
  }
  if (path === '/studio-access/age' && request.method === 'POST') {
    const raw = await request.text();
    let ageGroup;
    try { ({ ageGroup } = JSON.parse(raw)); } catch { ageGroup = undefined; }
    if (ageGroup !== '14-plus') {
      studioSet(headers, AGE, 'restricted', GUEST_AGE);
      return studioReply({ error: 'Google sign-in is unavailable for your age.' }, 403, headers);
    }
    studioSet(headers, AGE, '14plus', GUEST_AGE);
    const nonce = url.host + ':age-v1:' + crypto.randomUUID();
    studioSet(headers, CHALLENGE, nonce, 600);
    return studioReply({ nonce, clientId: STUDIO_CLIENT }, 200, headers);
  }
  if (path === '/studio-access/sign-in' && request.method === 'POST') {
    const nonce = studioCookie(request, CHALLENGE);
    const raw = await request.text();
    if (!nonce || raw.length > 6500) return studioReply({ error: 'Refresh the page and try again.' }, 400);
    let token;
    try { ({ credential: token } = JSON.parse(raw)); } catch { return studioReply({ error: 'Invalid sign-in response.' }, 400); }
    if (typeof token !== 'string') return studioReply({ error: 'Invalid sign-in response.' }, 400);
    const claims = await studioVerify(request, token, nonce);
    if (!claims) return studioReply({ error: 'Google sign-in could not be verified. Refresh the page and try again.' }, 401);
    studioSet(headers, CHALLENGE, '', 0);
    studioSet(headers, SESSION, token, Math.min(3600, claims.exp - Math.floor(Date.now() / 1000)));
    return studioReply({ signedIn: true, google: true }, 200, headers);
  }
  if (path === '/studio-access/sign-out' && request.method === 'POST') {
    studioSet(headers, SESSION, '', 0);
    return studioReply({ signedIn: false }, 200, headers);
  }
  if (path === '/studio-access/use' && request.method === 'POST') {
    if (await studioIdentity(request)) return studioReply({ signedIn: true });
    const guest = studioCookie(request, GUEST);
    if (!/^[0-9a-f-]{36}$/.test(guest)) return studioReply({ error: 'Refresh the page to start a guest session.' }, 409);
    // One atomic write ensures simultaneous tabs cannot spend the same use.
    const result = await env.DB.prepare('INSERT INTO seatreveal_studio_guest_uses (guest_id, uses) VALUES (?, 1) ON CONFLICT(guest_id) DO UPDATE SET uses = uses + 1 WHERE uses < ? RETURNING uses')
      .bind(guest, STUDIO_LIMIT).first();
    return result ? studioReply({ remaining: STUDIO_LIMIT - result.uses }) : studioReply({ remaining: 0, error: 'Sign in with Google to keep going.' }, 429);
  }
  if (path === '/studio-access/api-key' && request.method === 'POST') {
    const identity = await studioIdentity(request);
    if (!identity) return studioReply({ error: 'Sign in with Google to create an API key.' }, 401);
    const raw = await request.text();
    let body;
    try { body = JSON.parse(raw); } catch { return studioReply({ error: 'Invalid request.' }, 400); }
    const name = String(body.name || '').slice(0, 80);
    const scopes = Array.isArray(body.scopes) ? body.scopes.filter(s => ['compare', 'export'].includes(s)) : [];
    if (!name || !scopes.length) return studioReply({ error: 'Name and at least one scope (compare, export) are required.' }, 400);
    const rawKey = 'sr_' + crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
    const keyHash = await crypto.subtle.digest('SHA-256', studioEncoder.encode(rawKey)).then(buffer => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join(''));
    await env.DB.prepare('INSERT INTO api_keys (key_hash, name, user_id, scopes) VALUES (?, ?, ?, ?)')
      .bind(keyHash, name, 'google:' + identity.sub, scopes.join(',')).run();
    return studioReply({ key: rawKey, name, scopes, note: 'Store this key now; it is only shown once.' }, 201, headers);
  }
  return studioReply({ error: 'Page not found.' }, 404);
}
