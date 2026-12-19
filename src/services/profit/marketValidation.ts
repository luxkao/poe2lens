import type { MarketValidationSnapshot } from '../../features/profit/types';

const memoryCache = new Map<string, { expiresAt: number; data: MarketValidationSnapshot }>();
const CLIENT_CACHE_MS = 5 * 60 * 1000;

export async function fetchMarketValidation(params: {
  league: string;
  baseItemEn: string;
  rarity: 'magic' | 'rare';
  minIlvl: number;
  divineRate: number;
  chaosRate: number;
}): Promise<MarketValidationSnapshot> {
  const cacheKey = `${params.league}|${params.baseItemEn}|${params.rarity}|${params.minIlvl}`;
  const hit = memoryCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.data;
  }

  const qs = new URLSearchParams({
    league: params.league,
    base: params.baseItemEn,
    rarity: params.rarity,
    minIlvl: String(params.minIlvl),
    divineRate: String(Math.round(params.divineRate)),
    chaosRate: String(Number(params.chaosRate.toFixed(2))),
  });

  const baseUrl = import.meta.env.BASE_URL || './';
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/api/market-validate?${qs.toString()}`;

  try {
    const res = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
    });

    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.includes('application/json')) {
      return {
        available: false,
        reason: res.status === 404 ? 'static_host_no_proxy' : `http_${res.status}`,
        league: params.league,
        baseItemEn: params.baseItemEn,
        rarity: params.rarity,
        minIlvl: params.minIlvl,
        lowestListingExalted: null,
        medianExalted: null,
        conservativeSellExalted: null,
        listingCount: 0,
        liquidity: 'low',
        checkedAt: new Date().toISOString(),
      };
    }

    const data = (await res.json()) as MarketValidationSnapshot;
    if (data.available) {
      memoryCache.set(cacheKey, { expiresAt: Date.now() + CLIENT_CACHE_MS, data });
    }
    return data;
  } catch {
    return {
      available: false,
      reason: 'static_host_no_proxy',
      league: params.league,
      baseItemEn: params.baseItemEn,
      rarity: params.rarity,
      minIlvl: params.minIlvl,
      lowestListingExalted: null,
      medianExalted: null,
      conservativeSellExalted: null,
      listingCount: 0,
      liquidity: 'low',
      checkedAt: new Date().toISOString(),
    };
  }
}
