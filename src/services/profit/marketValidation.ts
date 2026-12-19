import type {
  MarketValidationSnapshot,
  TradeQueryFilterSpec,
} from '../../features/profit/types';
import { normalizePoE2TradeLeagueName } from '../crafting/essenceRules';

const DEFAULT_REMOTE_API_ORIGIN = 'https://poe2lens.luxkao.workers.dev';
const memoryCache = new Map<string, { expiresAt: number; data: MarketValidationSnapshot }>();
const CLIENT_CACHE_MS = 5 * 60 * 1000;

/**
 * Resolves the API origin for dynamic PoE 2 endpoints (/api/market-validate, /api/economy).
 * - On Cloudflare Workers/Pages (*.workers.dev / *.pages.dev), uses same-origin `/api`.
 * - On GitHub Pages (luxkao.github.io) or local Vite dev, calls our Cloudflare Worker backend
 *   (`https://poe2lens.luxkao.workers.dev`) directly over CORS.
 */
export function resolveApiOrigin(): string {
  const configured = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
  if (configured) return configured.replace(/\/+$/, '');

  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host.endsWith('.workers.dev') || host.endsWith('.pages.dev')) {
      return window.location.origin;
    }
  }
  return DEFAULT_REMOTE_API_ORIGIN;
}

export async function fetchMarketValidation(params: {
  league: string;
  baseItemEn: string;
  rarity: 'normal' | 'magic' | 'rare';
  minIlvl: number;
  filterSpec?: TradeQueryFilterSpec;
  signal?: AbortSignal;
}): Promise<MarketValidationSnapshot> {
  const normalizedLeague = normalizePoE2TradeLeagueName(params.league);
  const cacheKey = JSON.stringify({
    league: normalizedLeague,
    base: params.baseItemEn,
    rarity: params.rarity,
    minIlvl: params.minIlvl,
    filterSpec: params.filterSpec ?? null,
  });

  const hit = memoryCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.data;
  }

  const endpoint = `${resolveApiOrigin()}/api/market-validate`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      signal: params.signal,
      body: JSON.stringify({
        league: normalizedLeague,
        base: params.baseItemEn,
        rarity: params.rarity,
        minIlvl: params.minIlvl,
        ...(params.filterSpec ? { filterSpec: params.filterSpec } : {}),
      }),
    });

    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.includes('application/json')) {
      return {
        available: false,
        reason: res.status === 404 ? 'proxy_not_found' : `http_${res.status}`,
        league: normalizedLeague,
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
  } catch (err) {
    const isAborted = err instanceof DOMException && err.name === 'AbortError';
    return {
      available: false,
      reason: isAborted ? 'aborted' : 'network_unavailable',
      league: normalizedLeague,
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
