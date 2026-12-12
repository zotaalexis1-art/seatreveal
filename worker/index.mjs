import { apiRoutes } from './api.mjs';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/studio-access/')) {
      try { return await studioAuth(request, env); }
      catch { return studioReply({ error: 'Sign-in or guest access is temporarily unavailable.' }, 503); }
    }
    if (url.pathname.startsWith('/api/') || url.pathname === '/paddle/webhook') {
      try {
        const response = await apiRoutes(request, env);
        if (response) return response;
      } catch (error) {
        return studioReply({ error: 'Request could not be processed.' }, 500);
      }
      return studioReply({ error: 'Page not found.' }, 404);
    }
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const asset = Object.hasOwn(studioAssets, url.pathname) && studioAssets[url.pathname];
    if (!asset) return new Response('Not found', { status: 404 });
    const [type, bytes] = asset;
    return new Response(request.method === 'HEAD' ? null : studioDecode(bytes), { headers: {
      'Content-Type': type, 'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups'
    } });
  }
};
