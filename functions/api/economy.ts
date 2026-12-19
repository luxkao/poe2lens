/**
 * Cloudflare Pages Function: GET /api/economy
 *
 * Edge-cached live proxy for PoE 2 Scout (https://api.poe2scout.com/poe2/)
 * with 10-minute Cloudflare Edge Cache and CORS enabled.
 * Strictly Path of Exile 2 ONLY.
 *
 * Query params:
 *   - league: PoE 2 league name (e.g. "Conquerors of Wraeclast")
 *   - category: "currency" | "ritual" | "essences" | "runes" | "uncutgems" (default "currency")
 */

interface CfContext {
  request: Request;
}

const ALLOWED_CATEGORIES = new Set(['currency', 'ritual', 'essences', 'runes', 'uncutgems']);
const CACHE_TTL_SECONDS = 600; // 10 minutes

export async function onRequestGet(context: CfContext): Promise<Response> {
  const url = new URL(context.request.url);
  const league = (url.searchParams.get('league') ?? 'Conquerors of Wraeclast').trim();
  const rawCategory = (url.searchParams.get('category') ?? 'currency').trim().toLowerCase();
  const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : 'currency';

  const cacheStorage = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  if (cacheStorage) {
    const cached = await cacheStorage.match(cacheKey);
    if (cached) return cached;
  }

  const upstream = `https://api.poe2scout.com/poe2/Leagues/${encodeURIComponent(
    league
  )}/Currencies/ByCategory?category=${encodeURIComponent(category)}&page=1&perPage=100`;

  try {
    const res = await fetch(upstream, {
      headers: {
        'User-Agent': 'PoE2-Console-Companion/1.0 (cloudflare-pages-proxy)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      return new Response(JSON.stringify({ ok: false, status: res.status }), {
        status: 502,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }
    const data = await res.json();
    const out = new Response(
      JSON.stringify({ ok: true, league, category, updatedAt: new Date().toISOString(), data }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': `public, max-age=180, s-maxage=${CACHE_TTL_SECONDS}`,
        },
      }
    );
    if (cacheStorage) await cacheStorage.put(cacheKey, out.clone());
    return out;
  } catch (err) {
    return new Response(
      JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'fetch_failed' }),
      {
        status: 502,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      }
    );
  }
}
