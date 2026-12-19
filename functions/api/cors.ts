/**
 * Shared Origin-allowlist CORS helper for Cloudflare Worker / Pages API routes.
 * Prevents random third-party websites from abusing this Worker as an open GGG proxy.
 */

const ALLOWED_EXACT_ORIGINS = new Set([
  'https://luxkao.github.io',
  'https://poe2lens.luxkao.workers.dev',
]);

export function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return true; // Non-browser / direct CLI / same-origin without Origin header
  if (ALLOWED_EXACT_ORIGINS.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') return true;
    // Allow preview deployments strictly under this repo's worker/pages namespace
    if (
      parsed.protocol === 'https:' &&
      (host.endsWith('.poe2lens.pages.dev') ||
        host === 'poe2lens.pages.dev' ||
        (host.endsWith('.luxkao.workers.dev') && host.includes('poe2lens')))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildCorsHeaders(origin: string | null): Record<string, string> {
  const allowOrigin =
    origin && isAllowedOrigin(origin) ? origin : 'https://luxkao.github.io';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export function handleCorsPreflight(request: Request): Response {
  const origin = request.headers.get('Origin');
  if (!isAllowedOrigin(origin)) {
    return new Response(JSON.stringify({ available: false, reason: 'origin_not_allowed' }), {
      status: 403,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Vary: 'Origin',
      },
    });
  }
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(origin),
  });
}
