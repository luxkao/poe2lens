/**
 * Cloudflare Worker / Pages Function: GET or POST /api/market-validate
 *
 * Hardened on-demand Path of Exile 2 Market Validation proxy:
 * - Strictly Path of Exile 2 ONLY (/api/trade2/search/poe2/)
 * - Origin-allowlist CORS (never an open wildcard proxy)
 * - Correct PoE 2 Trade 2 schema: type_filters.ilvl, misc_filters.corrupted=false & mirrored=false,
 *   trade_filters.collapse=true, Instant Buyout ('securable') with fallback to 'available'
 * - Server-side live FX rates from poe2scout (10-min cached) so client cannot poison cache keys
 *   or skew Divine/Chaos conversions
 * - NEVER caches error responses (Cache-Control: no-store whenever available !== true)
 * - Deduplicates listings by seller account + computes median listing age (hours) for real liquidity
 */

import { buildCorsHeaders, handleCorsPreflight, isAllowedOrigin } from './cors';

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

interface RawListingRecord {
  amount: number;
  currency: string;
  account: string | null;
  indexed: string | null;
}

interface CachedRawTradeResult {
  league: string;
  baseItemEn: string;
  rarity: 'normal' | 'magic' | 'rare';
  minIlvl: number;
  totalCount: number;
  tradeSearchUrl?: string;
  statusUsed: 'securable' | 'available';
  checkedAt: string;
  listings: RawListingRecord[];
}

interface LiveFxRates {
  divineRate: number;
  chaosRate: number;
  fxSource: 'poe2scout_live' | 'fallback';
}

const USER_AGENT = 'PoE2-Console-Companion/1.0 (cloudflare-worker-proxy)';
const TRADE_CACHE_TTL_SECONDS = 1800; // 30 minutes (protects shared Worker IP against GGG fetch bursts)
const FX_CACHE_TTL_SECONDS = 600; // 10 minutes
const UPSTREAM_TIMEOUT_MS = 9000;

function normalizePoE2TradeLeagueName(leagueName: string): string {
  const trimmed = (leagueName || 'Standard').trim();
  if (/^HC\s+/i.test(trimmed)) return trimmed.replace(/^HC\s+/i, 'Hardcore ');
  if (/^HC$/i.test(trimmed)) return 'Hardcore';
  return trimmed;
}

function jsonResponse(
  body: unknown,
  origin: string | null,
  status = 200,
  cacheable = false
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildCorsHeaders(origin),
      'Cache-Control':
        cacheable && status === 200
          ? `public, max-age=300, s-maxage=${TRADE_CACHE_TTL_SECONDS}`
          : 'no-store',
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

/**
 * Fetches live Divine & Chaos rates (in Exalted Orbs) from poe2scout, cached at Cloudflare Edge for 10 min.
 */
async function resolveServerLiveFxRates(
  originUrl: string,
  leagueName: string,
  cacheStorage?: Cache
): Promise<LiveFxRates> {
  const scoutLeague = leagueName.replace(/^Hardcore\s+/i, 'HC ');
  const fxCacheKey = new Request(
    `${originUrl}/api/_internal-fx?league=${encodeURIComponent(scoutLeague)}`,
    { method: 'GET' }
  );

  if (cacheStorage) {
    const hit = await cacheStorage.match(fxCacheKey);
    if (hit) {
      try {
        const parsed = (await hit.json()) as LiveFxRates & { fetchedAt?: string };
        const ageMs = parsed.fetchedAt ? Date.now() - Date.parse(parsed.fetchedAt) : Infinity;
        if (ageMs < FX_CACHE_TTL_SECONDS * 1000 && parsed.divineRate > 0 && parsed.chaosRate > 0) {
          return {
            divineRate: parsed.divineRate,
            chaosRate: parsed.chaosRate,
            fxSource: parsed.fxSource,
          };
        }
      } catch {
        // ignore corrupt cache entry
      }
    }
  }

  try {
    const upstream = `https://api.poe2scout.com/poe2/Leagues/${encodeURIComponent(
      scoutLeague
    )}/Currencies/ByCategory?category=currency&page=1&perPage=100`;
    const res = await fetch(upstream, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        Items?: Array<{ Text?: string; CurrentPrice?: number }>;
      };
      const items = json.Items ?? [];
      const divineItem = items.find((i) => i.Text?.toLowerCase() === 'divine orb');
      const chaosItem = items.find((i) => i.Text?.toLowerCase() === 'chaos orb');
      const divineRate =
        typeof divineItem?.CurrentPrice === 'number' && divineItem.CurrentPrice > 10
          ? divineItem.CurrentPrice
          : 300;
      const chaosRate =
        typeof chaosItem?.CurrentPrice === 'number' && chaosItem.CurrentPrice > 0.5
          ? chaosItem.CurrentPrice
          : 15;
      const liveFx: LiveFxRates = { divineRate, chaosRate, fxSource: 'poe2scout_live' };
      if (cacheStorage) {
        const toCache = new Response(
          JSON.stringify({ ...liveFx, fetchedAt: new Date().toISOString() }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': `public, max-age=${FX_CACHE_TTL_SECONDS}, s-maxage=${FX_CACHE_TTL_SECONDS}`,
            },
          }
        );
        await cacheStorage.put(fxCacheKey, toCache);
      }
      return liveFx;
    }
  } catch {
    // Fall back safely
  }

  return { divineRate: 300, chaosRate: 15, fxSource: 'fallback' };
}

function buildTrade2SearchQuery(params: {
  base: string;
  rarity: 'normal' | 'magic' | 'rare';
  minIlvl: number;
  filterSpec?: FilterSpecInput;
  statusOption: 'securable' | 'available';
}): Record<string, unknown> {
  const { base, rarity, minIlvl, filterSpec, statusOption } = params;

  const typeFilters: Record<string, unknown> = {
    rarity: { option: rarity },
  };
  // PoE 2 Trade 2 puts ilvl under type_filters.filters (NOT misc_filters!)
  if (minIlvl > 0) {
    typeFilters.ilvl = { min: minIlvl };
  }

  const filters: Record<string, unknown> = {
    type_filters: { filters: typeFilters },
    // Exclude corrupted & mirrored listings so Magic bases are craftable & Rare comps are clean
    misc_filters: {
      filters: {
        corrupted: { option: 'false' },
        mirrored: { option: 'false' },
      },
    },
    // Collapse duplicate listings per seller account (anti-price-fixer)
    trade_filters: {
      filters: {
        collapse: { option: 'true' },
      },
    },
  };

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

  return {
    query: {
      status: { option: statusOption },
      type: base,
      filters,
      ...(stats ? { stats } : {}),
    },
    sort: { price: 'asc' },
  };
}

function summarizeMarketSnapshot(
  raw: CachedRawTradeResult,
  fx: LiveFxRates,
  cached: boolean
): Record<string, unknown> {
  const pricesEx: number[] = [];
  const agesHours: number[] = [];
  const uniqueAccounts = new Set<string>();
  const nowMs = Date.now();

  for (const l of raw.listings) {
    const acctKey = l.account ? l.account.toLowerCase() : null;
    if (acctKey) {
      if (uniqueAccounts.has(acctKey)) continue;
      uniqueAccounts.add(acctKey);
    }
    const converted = toExalted(l.amount, l.currency, fx.divineRate, fx.chaosRate);
    if (converted !== null) {
      pricesEx.push(converted);
    }
    if (l.indexed) {
      const ts = Date.parse(l.indexed);
      if (Number.isFinite(ts) && ts <= nowMs) {
        agesHours.push((nowMs - ts) / 3_600_000);
      }
    }
  }

  pricesEx.sort((a, b) => a - b);
  agesHours.sort((a, b) => a - b);

  const lowestListingExalted = pricesEx.length > 0 ? Number(pricesEx[0].toFixed(2)) : null;
  // Anti-price-fixer slice: discard cheapest 4 when >= 8 unique listings exist, else discard cheapest 2 when >= 5
  const antiFixSlice =
    pricesEx.length >= 8
      ? pricesEx.slice(4, Math.min(14, pricesEx.length))
      : pricesEx.length >= 5
      ? pricesEx.slice(2, pricesEx.length)
      : pricesEx.slice(Math.min(1, Math.max(0, pricesEx.length - 1)));

  const medianExalted = medianOf(antiFixSlice);
  const conservativeSellExalted =
    medianExalted !== null ? Number((medianExalted * 0.9).toFixed(2)) : lowestListingExalted;
  const medianListingAgeHours = medianOf(agesHours);
  const uniqueSellerCount = uniqueAccounts.size || pricesEx.length;

  // Liquidity combines market depth, unique seller count, AND listing freshness (stale 14-day listings != high liquidity!)
  let liquidity: 'high' | 'medium' | 'low' = 'low';
  if (
    raw.totalCount >= 25 &&
    uniqueSellerCount >= 6 &&
    (medianListingAgeHours === null || medianListingAgeHours <= 72)
  ) {
    liquidity = 'high';
  } else if (
    raw.totalCount >= 8 &&
    uniqueSellerCount >= 4 &&
    (medianListingAgeHours === null || medianListingAgeHours <= 168)
  ) {
    liquidity = 'medium';
  }

  return {
    available: true,
    league: raw.league,
    baseItemEn: raw.baseItemEn,
    rarity: raw.rarity,
    minIlvl: raw.minIlvl,
    lowestListingExalted,
    medianExalted,
    conservativeSellExalted,
    listingCount: raw.totalCount,
    uniqueSellerCount,
    medianListingAgeHours,
    statusUsed: raw.statusUsed,
    fxSource: fx.fxSource,
    liquidity,
    tradeSearchUrl: raw.tradeSearchUrl,
    checkedAt: raw.checkedAt,
    cached,
  };
}

export async function handleMarketValidateRequest(context: CfContext): Promise<Response> {
  const origin = context.request.headers.get('Origin');
  if (!isAllowedOrigin(origin)) {
    return new Response(JSON.stringify({ available: false, reason: 'origin_not_allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const url = new URL(context.request.url);
  let league = (url.searchParams.get('league') ?? '').trim();
  let base = (url.searchParams.get('base') ?? '').trim();
  const qpRarity = url.searchParams.get('rarity');
  let rarity: 'normal' | 'magic' | 'rare' =
    qpRarity === 'normal' || qpRarity === 'magic' ? qpRarity : 'rare';
  let minIlvlRaw = Number(url.searchParams.get('minIlvl') ?? '0');
  let filterSpec: FilterSpecInput | undefined;

  if (context.request.method === 'POST') {
    try {
      const body = (await context.request.json()) as {
        league?: string;
        base?: string;
        rarity?: string;
        minIlvl?: number;
        filterSpec?: FilterSpecInput;
      };
      if (typeof body.league === 'string') league = body.league.trim();
      if (typeof body.base === 'string') base = body.base.trim();
      if (body.rarity === 'normal' || body.rarity === 'magic' || body.rarity === 'rare') {
        rarity = body.rarity;
      }
      if (typeof body.minIlvl === 'number') minIlvlRaw = body.minIlvl;
      if (body.filterSpec && typeof body.filterSpec === 'object') {
        filterSpec = body.filterSpec;
        if (
          filterSpec.rarity === 'normal' ||
          filterSpec.rarity === 'magic' ||
          filterSpec.rarity === 'rare'
        ) {
          rarity = filterSpec.rarity;
        }
        if (typeof filterSpec.minIlvl === 'number') {
          minIlvlRaw = filterSpec.minIlvl;
        }
      }
    } catch {
      return jsonResponse({ available: false, reason: 'invalid_json_body' }, origin, 400, false);
    }
  }

  const minIlvl =
    Number.isFinite(minIlvlRaw) && minIlvlRaw > 0 ? Math.min(100, Math.floor(minIlvlRaw)) : 0;

  if (!league || !base || base.length > 80 || league.length > 64) {
    return jsonResponse({ available: false, reason: 'missing_or_invalid_params' }, origin, 400, false);
  }

  const tradeLeague = normalizePoE2TradeLeagueName(league);
  const primaryQueryBody = buildTrade2SearchQuery({
    base,
    rarity,
    minIlvl,
    filterSpec,
    statusOption: 'securable',
  });

  // Cache key depends ONLY on normalized tradeLeague + queryBody (immune to client FX cache-busting!)
  const cacheSig = await sha256Hex(JSON.stringify({ v: 2, tradeLeague, primaryQueryBody }));
  const cacheKey = new Request(`${url.origin}/api/market-validate?sig=${cacheSig}`, {
    method: 'GET',
  });
  const cacheStorage = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;

  const fxPromise = resolveServerLiveFxRates(url.origin, tradeLeague, cacheStorage);

  if (cacheStorage) {
    const cached = await cacheStorage.match(cacheKey);
    if (cached) {
      try {
        const rawCached = (await cached.json()) as CachedRawTradeResult;
        const ageMs = rawCached.checkedAt ? Date.now() - Date.parse(rawCached.checkedAt) : Infinity;
        if (ageMs < TRADE_CACHE_TTL_SECONDS * 1000) {
          const fx = await fxPromise;
          return jsonResponse(summarizeMarketSnapshot(rawCached, fx, true), origin, 200, true);
        }
      } catch {
        // stale or malformed cache entry
      }
    }
  }

  const checkedAt = new Date().toISOString();
  const encodedLeague = encodeURIComponent(tradeLeague);
  const searchUrl = `https://www.pathofexile.com/api/trade2/search/poe2/${encodedLeague}`;

  const runSearch = async (statusOption: 'securable' | 'available') => {
    const qBody =
      statusOption === 'securable'
        ? primaryQueryBody
        : buildTrade2SearchQuery({ base, rarity, minIlvl, filterSpec, statusOption });
    return fetch(searchUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(qBody),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  };

  try {
    let statusUsed: 'securable' | 'available' = 'securable';
    let searchRes = await runSearch('securable');

    if (searchRes.status === 403 || searchRes.status === 429) {
      const retryAfterRaw = Number(searchRes.headers.get('retry-after') ?? '0');
      const retryAfterSeconds =
        Number.isFinite(retryAfterRaw) && retryAfterRaw > 0 ? Math.ceil(retryAfterRaw) : undefined;
      return jsonResponse(
        {
          available: false,
          reason: searchRes.status === 429 ? 'ggg_rate_limited' : 'ggg_cloudflare_blocked',
          ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
          league: tradeLeague,
          baseItemEn: base,
          rarity,
          minIlvl,
          lowestListingExalted: null,
          medianExalted: null,
          conservativeSellExalted: null,
          listingCount: 0,
          liquidity: 'low',
          checkedAt,
        },
        origin,
        200,
        false // NEVER cache rate-limit / block errors!
      );
    }

    if (!searchRes.ok) {
      return jsonResponse(
        {
          available: false,
          reason: `trade_http_${searchRes.status}`,
          league: tradeLeague,
          baseItemEn: base,
          rarity,
          minIlvl,
          lowestListingExalted: null,
          medianExalted: null,
          conservativeSellExalted: null,
          listingCount: 0,
          liquidity: 'low',
          checkedAt,
        },
        origin,
        200,
        false
      );
    }

    let searchData = (await searchRes.json()) as {
      id?: string;
      result?: string[];
      total?: number;
    };

    // Only fall back to 'available' if Instant Buyout ('securable') returned 0 listings (saves 50% GGG search quota!)
    if ((searchData.result?.length ?? 0) === 0) {
      statusUsed = 'available';
      const fallbackRes = await runSearch('available');
      if (fallbackRes.ok) {
        const fbData = (await fallbackRes.json()) as {
          id?: string;
          result?: string[];
          total?: number;
        };
        if ((fbData.result?.length ?? 0) > 0) {
          searchData = fbData;
        } else {
          statusUsed = 'securable';
        }
      } else {
        statusUsed = 'securable';
      }
    }

    const totalCount = typeof searchData.total === 'number' ? searchData.total : 0;
    // With trade_filters.collapse=true, 10 results are already 10 unique sellers (uses only 1 fetch call!)
    const allIds = (searchData.result ?? []).slice(0, 10);
    const tradeSearchUrl = searchData.id
      ? `https://www.pathofexile.com/trade2/search/poe2/${encodedLeague}/${searchData.id}`
      : undefined;

    const fx = await fxPromise;

    if (!searchData.id || allIds.length === 0) {
      const emptyRaw: CachedRawTradeResult = {
        league: tradeLeague,
        baseItemEn: base,
        rarity,
        minIlvl,
        totalCount,
        tradeSearchUrl,
        statusUsed,
        checkedAt,
        listings: [],
      };
      if (cacheStorage) {
        await cacheStorage.put(
          cacheKey,
          new Response(JSON.stringify(emptyRaw), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': `public, max-age=300, s-maxage=${TRADE_CACHE_TTL_SECONDS}`,
            },
          })
        );
      }
      return jsonResponse(summarizeMarketSnapshot(emptyRaw, fx, false), origin, 200, true);
    }

    // Fetch up to 20 listings (chunks of 10 per GGG Trade 2 fetch limit)
    const chunks = [allIds.slice(0, 10), ...(allIds.length > 10 ? [allIds.slice(10, 20)] : [])];
    const listings: RawListingRecord[] = [];

    for (let c = 0; c < chunks.length; c++) {
      const chunkIds = chunks[c];
      const fetchUrl = `https://www.pathofexile.com/api/trade2/fetch/${chunkIds.join(
        ','
      )}?query=${encodeURIComponent(searchData.id)}&realm=poe2`;
      let fetchRes = await fetch(fetchUrl, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });

      // GGG's short /fetch bucket is 12:4:10 on shared Cloudflare egress IPs.
      // If we get a transient 429 with Retry-After <= 4s (or absent), pause briefly and retry once!
      if (fetchRes.status === 429 && c === 0) {
        const retryHdr = Number(fetchRes.headers.get('retry-after') ?? '0');
        if (!Number.isFinite(retryHdr) || retryHdr <= 4) {
          const pauseMs =
            Number.isFinite(retryHdr) && retryHdr > 0
              ? Math.min(4200, Math.ceil(retryHdr * 1000) + 250)
              : 1600;
          await new Promise((r) => setTimeout(r, pauseMs));
          fetchRes = await fetch(fetchUrl, {
            headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          });
        }
      }

      if (!fetchRes.ok) {
        if (c === 0) {
          const retryAfterRaw = Number(fetchRes.headers.get('retry-after') ?? '0');
          const retryAfterSeconds =
            Number.isFinite(retryAfterRaw) && retryAfterRaw > 0
              ? Math.ceil(retryAfterRaw)
              : undefined;
          return jsonResponse(
            {
              available: false,
              reason: fetchRes.status === 429 ? 'ggg_rate_limited' : `fetch_http_${fetchRes.status}`,
              ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
              league: tradeLeague,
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
            },
            origin,
            200,
            false
          );
        }
        break; // Keep first 10 listings if second chunk hits rate limit
      }

      const fetchData = (await fetchRes.json()) as {
        result?: Array<{
          listing?: {
            indexed?: string;
            account?: { name?: string };
            price?: { amount?: number; currency?: string };
          };
        }>;
      };

      for (const item of fetchData.result ?? []) {
        const p = item.listing?.price;
        if (p && typeof p.amount === 'number' && typeof p.currency === 'string') {
          listings.push({
            amount: p.amount,
            currency: p.currency,
            account: item.listing?.account?.name ?? null,
            indexed: item.listing?.indexed ?? null,
          });
        }
      }
    }

    const rawResult: CachedRawTradeResult = {
      league: tradeLeague,
      baseItemEn: base,
      rarity,
      minIlvl,
      totalCount,
      tradeSearchUrl,
      statusUsed,
      checkedAt,
      listings,
    };

    if (cacheStorage) {
      await cacheStorage.put(
        cacheKey,
        new Response(JSON.stringify(rawResult), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': `public, max-age=300, s-maxage=${TRADE_CACHE_TTL_SECONDS}`,
          },
        })
      );
    }

    return jsonResponse(summarizeMarketSnapshot(rawResult, fx, false), origin, 200, true);
  } catch {
    return jsonResponse(
      {
        available: false,
        reason: 'upstream_timeout_or_network_error',
        league: tradeLeague,
        baseItemEn: base,
        rarity,
        minIlvl,
        lowestListingExalted: null,
        medianExalted: null,
        conservativeSellExalted: null,
        listingCount: 0,
        liquidity: 'low',
        checkedAt,
      },
      origin,
      200,
      false // NEVER cache network failures!
    );
  }
}

export async function onRequestOptions(context: CfContext): Promise<Response> {
  return handleCorsPreflight(context.request);
}

export async function onRequestGet(context: CfContext): Promise<Response> {
  return handleMarketValidateRequest(context);
}

export async function onRequestPost(context: CfContext): Promise<Response> {
  return handleMarketValidateRequest(context);
}
