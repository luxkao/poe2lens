/**
 * Cloudflare Worker / Pages Function: GET or POST /api/market-validate
 *
 * On-demand Path of Exile 2 Market Validation proxy with 15-minute Cloudflare Edge Cache.
 * Strictly Path of Exile 2 ONLY (/api/trade2/search/poe2/).
 *
 * Supports:
 *  - GET query params: league, base, rarity, minIlvl, divineRate, chaosRate
 *  - POST JSON body: { league, base, rarity, minIlvl, divineRate, chaosRate, filterSpec }
 *    where filterSpec can include minEs, minArmour, minEvasion, minPdps, and statGroups
 */

interface CfContext {
  request: Request;
  env?: Record<string, string | undefined>;
}

interface StatFilterInput {
  id: string;
  min?: number;
}

interface StatGroupInput {
  type: 'and' | 'count';
  min?: number;
  filters: StatFilterInput[];
}

interface FilterSpecInput {
  rarity?: 'normal' | 'magic' | 'rare';
  minIlvl?: number;
  minEs?: number;
  minArmour?: number;
  minEvasion?: number;
  minPdps?: number;
  statGroups?: StatGroupInput[];
}

const USER_AGENT = 'PoE2-Console-Companion/1.0 (cloudflare-worker-proxy)';
const CACHE_TTL_SECONDS = 900; // 15 minutes

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control':
        status === 200 ? `public, max-age=300, s-maxage=${CACHE_TTL_SECONDS}` : 'no-store',
      ...extraHeaders,
    },
  });
}

function toExalted(
  amount: number,
  currency: string,
  divineRate: number,
  chaosRate: number
): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const c = currency.toLowerCase();
  if (c === 'exalted' || c === 'exalt') return amount;
  if (c === 'divine') return amount * divineRate;
  if (c === 'chaos') return amount * chaosRate;
  if (c === 'alch' || c === 'alchemy') return amount * 1.5;
  if (c === 'regal') return amount * 1.2;
  return null;
}

function medianOf(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Number(val.toFixed(2));
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 24);
}

export async function handleMarketValidateRequest(context: CfContext): Promise<Response> {
  const url = new URL(context.request.url);
  let league = (url.searchParams.get('league') ?? '').trim();
  let base = (url.searchParams.get('base') ?? '').trim();
  let rarity: 'magic' | 'rare' = url.searchParams.get('rarity') === 'magic' ? 'magic' : 'rare';
  let minIlvlRaw = Number(url.searchParams.get('minIlvl') ?? '0');
  let divineRateRaw = Number(url.searchParams.get('divineRate') ?? '300');
  let chaosRateRaw = Number(url.searchParams.get('chaosRate') ?? '15');
  let filterSpec: FilterSpecInput | undefined;

  if (context.request.method === 'POST') {
    try {
      const body = (await context.request.json()) as {
        league?: string;
        base?: string;
        rarity?: string;
        minIlvl?: number;
        divineRate?: number;
        chaosRate?: number;
        filterSpec?: FilterSpecInput;
      };
      if (typeof body.league === 'string') league = body.league.trim();
      if (typeof body.base === 'string') base = body.base.trim();
      if (body.rarity === 'magic' || body.rarity === 'rare') rarity = body.rarity;
      if (typeof body.minIlvl === 'number') minIlvlRaw = body.minIlvl;
      if (typeof body.divineRate === 'number') divineRateRaw = body.divineRate;
      if (typeof body.chaosRate === 'number') chaosRateRaw = body.chaosRate;
      if (body.filterSpec && typeof body.filterSpec === 'object') {
        filterSpec = body.filterSpec;
        if (filterSpec.rarity === 'magic' || filterSpec.rarity === 'rare') {
          rarity = filterSpec.rarity;
        }
        if (typeof filterSpec.minIlvl === 'number') {
          minIlvlRaw = filterSpec.minIlvl;
        }
      }
    } catch {
      return jsonResponse({ available: false, reason: 'invalid_json_body' }, 400);
    }
  }

  const minIlvl =
    Number.isFinite(minIlvlRaw) && minIlvlRaw > 0 ? Math.min(100, Math.floor(minIlvlRaw)) : 0;
  const divineRate =
    Number.isFinite(divineRateRaw) && divineRateRaw > 0 ? divineRateRaw : 300;
  const chaosRate =
    Number.isFinite(chaosRateRaw) && chaosRateRaw > 0 ? chaosRateRaw : 15;

  if (!league || !base) {
    return jsonResponse({ available: false, reason: 'missing_params' }, 400);
  }

  // Build exact GGG Trade 2 query
  const filters: Record<string, unknown> = {
    type_filters: {
      filters: {
        rarity: { option: rarity },
      },
    },
  };

  if (minIlvl > 0) {
    filters.misc_filters = {
      filters: {
        ilvl: { min: minIlvl },
      },
    };
  }

  const equipFilters: Record<string, { min: number }> = {};
  if (typeof filterSpec?.minEs === 'number' && filterSpec.minEs > 0) {
    equipFilters.es = { min: filterSpec.minEs };
  }
  if (typeof filterSpec?.minArmour === 'number' && filterSpec.minArmour > 0) {
    equipFilters.ar = { min: filterSpec.minArmour };
  }
  if (typeof filterSpec?.minEvasion === 'number' && filterSpec.minEvasion > 0) {
    equipFilters.ev = { min: filterSpec.minEvasion };
  }
  if (typeof filterSpec?.minPdps === 'number' && filterSpec.minPdps > 0) {
    equipFilters.pdps = { min: filterSpec.minPdps };
  }
  if (Object.keys(equipFilters).length > 0) {
    filters.equipment_filters = { filters: equipFilters };
  }

  const stats =
    Array.isArray(filterSpec?.statGroups) && filterSpec.statGroups.length > 0
      ? filterSpec.statGroups.slice(0, 4).map((g) => ({
          type: g.type === 'count' ? 'count' : 'and',
          ...(g.type === 'count' && typeof g.min === 'number'
            ? { value: { min: Math.max(1, Math.floor(g.min)) } }
            : {}),
          filters: (g.filters ?? []).slice(0, 8).map((f) => ({
            id: String(f.id),
            ...(typeof f.min === 'number' ? { value: { min: f.min } } : {}),
          })),
        }))
      : undefined;

  const queryBody = {
    query: {
      status: { option: 'online' },
      type: base,
      filters,
      ...(stats ? { stats } : {}),
    },
    sort: { price: 'asc' },
  };

  // Canonical Edge Cache key (works identically for GET and POST!)
  const cacheSig = await sha256Hex(
    JSON.stringify({ league, queryBody, d: Math.round(divineRate), c: Math.round(chaosRate) })
  );
  const cacheKey = new Request(`${url.origin}/api/market-validate?sig=${cacheSig}`, {
    method: 'GET',
  });
  const cacheStorage = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  if (cacheStorage) {
    const cached = await cacheStorage.match(cacheKey);
    if (cached) {
      const payload = await cached.json();
      return jsonResponse({ ...(payload as Record<string, unknown>), cached: true });
    }
  }

  const checkedAt = new Date().toISOString();
  const encodedLeague = encodeURIComponent(league);
  const searchUrl = `https://www.pathofexile.com/api/trade2/search/poe2/${encodedLeague}`;

  try {
    const searchRes = await fetch(searchUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(queryBody),
    });

    if (searchRes.status === 403 || searchRes.status === 429) {
      return jsonResponse({
        available: false,
        reason: searchRes.status === 429 ? 'ggg_rate_limited' : 'ggg_cloudflare_blocked',
        league,
        baseItemEn: base,
        rarity,
        minIlvl,
        lowestListingExalted: null,
        medianExalted: null,
        conservativeSellExalted: null,
        listingCount: 0,
        liquidity: 'low',
        checkedAt,
      });
    }

    if (!searchRes.ok) {
      return jsonResponse({
        available: false,
        reason: `trade_http_${searchRes.status}`,
        league,
        baseItemEn: base,
        rarity,
        minIlvl,
        lowestListingExalted: null,
        medianExalted: null,
        conservativeSellExalted: null,
        listingCount: 0,
        liquidity: 'low',
        checkedAt,
      });
    }

    const searchData = (await searchRes.json()) as {
      id?: string;
      result?: string[];
      total?: number;
    };

    const totalCount = typeof searchData.total === 'number' ? searchData.total : 0;
    const ids = (searchData.result ?? []).slice(0, 10);
    const tradeSearchUrl = searchData.id
      ? `https://www.pathofexile.com/trade2/search/poe2/${encodedLeague}/${searchData.id}`
      : undefined;

    if (!searchData.id || ids.length === 0) {
      const emptyPayload = {
        available: true,
        league,
        baseItemEn: base,
        rarity,
        minIlvl,
        lowestListingExalted: null,
        medianExalted: null,
        conservativeSellExalted: null,
        listingCount: totalCount,
        liquidity: 'low',
        tradeSearchUrl,
        checkedAt,
      };
      const res = jsonResponse(emptyPayload);
      if (cacheStorage) await cacheStorage.put(cacheKey, res.clone());
      return res;
    }

    const fetchUrl = `https://www.pathofexile.com/api/trade2/fetch/${ids.join(',')}?query=${encodeURIComponent(
      searchData.id
    )}&realm=poe2`;
    const fetchRes = await fetch(fetchUrl, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });

    if (!fetchRes.ok) {
      return jsonResponse({
        available: false,
        reason: `fetch_http_${fetchRes.status}`,
        league,
        baseItemEn: base,
        rarity,
        minIlvl,
        lowestListingExalted: null,
        medianExalted: null,
        conservativeSellExalted: null,
        listingCount: totalCount,
        liquidity: totalCount >= 30 ? 'high' : totalCount >= 10 ? 'medium' : 'low',
        tradeSearchUrl,
        checkedAt,
      });
    }

    const fetchData = (await fetchRes.json()) as {
      result?: Array<{ listing?: { price?: { amount?: number; currency?: string } } }>;
    };

    const pricesEx: number[] = [];
    for (const item of fetchData.result ?? []) {
      const p = item.listing?.price;
      if (p && typeof p.amount === 'number' && typeof p.currency === 'string') {
        const converted = toExalted(p.amount, p.currency, divineRate, chaosRate);
        if (converted !== null) pricesEx.push(converted);
      }
    }
    pricesEx.sort((a, b) => a - b);

    const lowestListingExalted = pricesEx.length > 0 ? Number(pricesEx[0].toFixed(2)) : null;
    // Anti-price-fixer slice: discard first 4 cheapest listings when >= 6 results exist
    const antiFixSlice =
      pricesEx.length >= 6
        ? pricesEx.slice(4, 10)
        : pricesEx.slice(Math.min(1, Math.max(0, pricesEx.length - 1)));
    const medianExalted = medianOf(antiFixSlice);
    const conservativeSellExalted =
      medianExalted !== null ? Number((medianExalted * 0.9).toFixed(2)) : lowestListingExalted;
    const liquidity = totalCount >= 30 ? 'high' : totalCount >= 10 ? 'medium' : 'low';

    const payload = {
      available: true,
      league,
      baseItemEn: base,
      rarity,
      minIlvl,
      lowestListingExalted,
      medianExalted,
      conservativeSellExalted,
      listingCount: totalCount,
      liquidity,
      tradeSearchUrl,
      checkedAt,
    };

    const res = jsonResponse(payload);
    if (cacheStorage) {
      await cacheStorage.put(cacheKey, res.clone());
    }
    return res;
  } catch (err) {
    return jsonResponse({
      available: false,
      reason: err instanceof Error ? err.message : 'network_error',
      league,
      baseItemEn: base,
      rarity,
      minIlvl,
      lowestListingExalted: null,
      medianExalted: null,
      conservativeSellExalted: null,
      listingCount: 0,
      liquidity: 'low',
      checkedAt,
    });
  }
}

export async function onRequestGet(context: CfContext): Promise<Response> {
  return handleMarketValidateRequest(context);
}

export async function onRequestPost(context: CfContext): Promise<Response> {
  return handleMarketValidateRequest(context);
}
