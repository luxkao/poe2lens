/**
 * Cloudflare Worker / Pages Function: GET /api/economy
 *
 * Edge-cached live proxy for PoE 2 Scout (https://api.poe2scout.com/poe2/)
 * with 10-minute Cloudflare Edge Cache, Origin-allowlist CORS, normalized cache keys,
 * upstream timeout, and no-store on failures.
 * Strictly Path of Exile 2 ONLY.
 */

import { buildCorsHeaders, handleCorsPreflight, isAllowedOrigin } from './cors';

interface CfContext {
  request: Request;
}

const ALLOWED_CATEGORIES = new Set(['currency', 'ritual', 'essences', 'runes', 'uncutgems']);
const CACHE_TTL_SECONDS = 600; // 10 minutes
const UPSTREAM_TIMEOUT_MS = 9000;

export async function onRequestOptions(context: CfContext): Promise<Response> {
  return handleCorsPreflight(context.request);
}

export async function onRequestGet(context: CfContext): Promise<Response> {
  const origin = context.request.headers.get('Origin');
  if (!isAllowedOrigin(origin)) {
    return new Response(JSON.stringify({ ok: false, error: 'origin_not_allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const corsHeaders = buildCorsHeaders(origin);
  const url = new URL(context.request.url);
  const league = (url.searchParams.get('league') ?? 'Conquerors of Wraeclast').trim().slice(0, 64);
  const rawCategory = (url.searchParams.get('category') ?? 'currency').trim().toLowerCase();
  const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : 'currency';

  // Canonicalized cache key prevents cache-busting via extraneous query parameters
  const cacheStorage = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  const cacheKey = new Request(
    `${url.origin}/api/economy?league=${encodeURIComponent(league)}&category=${category}`,
    { method: 'GET' }
  );
  if (cacheStorage) {
    const cached = await cacheStorage.match(cacheKey);
    if (cached) {
      const cachedBody = await cached.text();
      return new Response(cachedBody, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...corsHeaders,
          'Cache-Control': `public, max-age=180, s-maxage=${CACHE_TTL_SECONDS}`,
        },
      });
    }
  }

  const upstream = `https://api.poe2scout.com/poe2/Leagues/${encodeURIComponent(
    league
  )}/Currencies/ByCategory?category=${encodeURIComponent(category)}&page=1&perPage=200`;

  try {
    const res = await fetch(upstream, {
      headers: {
        'User-Agent': 'PoE2-Console-Companion/1.0 (cloudflare-worker-proxy)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) {
      return new Response(JSON.stringify({ ok: false, status: res.status }), {
        status: 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...corsHeaders,
          'Cache-Control': 'no-store',
        },
      });
    }
    const data = await res.json();
    const out = new Response(
      JSON.stringify({ ok: true, league, category, updatedAt: new Date().toISOString(), data }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...corsHeaders,
          'Cache-Control': `public, max-age=180, s-maxage=${CACHE_TTL_SECONDS}`,
        },
      }
    );
    if (cacheStorage) await cacheStorage.put(cacheKey, out.clone());
    return out;
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'upstream_fetch_failed' }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...corsHeaders,
        'Cache-Control': 'no-store',
      },
    });
  }
}
