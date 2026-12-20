/**
 * PoE 2 Multi-Route Profit Crafting Live Price Sync Script (GitHub Actions — every 2 hours)
 *
 * Strictly Path of Exile 2 ONLY (/api/trade2/search/poe2/ with Instant Buyout `securable`,
 * `type_filters.ilvl`, `corrupted: false`, `mirrored: false`, `collapse: true`).
 *
 * Rate-Limit Architecture:
 * - Reads GGG's exact `X-Rate-Limit-Ip` and `X-Rate-Limit-Ip-State` headers (5:10, 15:60, 30:300)
 *   and dynamically paces requests BEFORE hitting any bucket ceiling (zero 429 bans!).
 * - Tries direct GGG Trade 2 API first (clean dedicated runner IP + full rate-limit headers),
 *   and automatically falls back to our Cloudflare Worker proxy (`poe2lens.luxkao.workers.dev`)
 *   only if direct access receives HTTP 403 (Cloudflare challenge).
 * - Deduplicates identical base queries across blueprints in-memory and writes progress cleanly.
 * - Fault-tolerant: preserves previously valid prices on any temporary network/rate-limit failure.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CraftRouteKind,
  LeagueProfitPricesDataset,
  LiquidityTier,
  MarketValidationSnapshot,
  ProfitBlueprint,
  ProfitPriceEntry,
  TradeQueryFilterSpec,
} from '../../src/features/profit/types';
import { normalizePoE2TradeLeagueName } from '../../src/services/crafting/essenceRules';
import { buildPoE2Trade2QueryPayload } from '../../src/services/trade/tradeUrl';
import type { LeagueEconomyData, MetaData } from '../../src/types/poe2';
import { BLUEPRINT_SEEDS } from './sync-meta-blueprints';

const DATA_DIR = path.resolve(process.cwd(), 'public/data');
const BLUEPRINTS_PATH = path.join(DATA_DIR, 'profit-blueprints.json');
const META_PATH = path.join(DATA_DIR, 'meta.json');
const PROFIT_PRICES_DIR = path.join(DATA_DIR, 'profit-prices');
const WORKER_API_BASE = (
  process.env.POE2_MARKET_PROXY_URL ?? 'https://poe2lens.luxkao.workers.dev'
).replace(/\/+$/, '');
const USER_AGENT =
  process.env.POE2_USER_AGENT ?? 'PoE2-Console-Companion/1.0 (github-actions-sync)';

// GGG Trade 2 IP policy is 5:10, 15:60, 30:300 -> 10.5s spacing guarantees <=28 hits/300s (ZERO 429 bans!)
const MIN_SPACING_MS = Number(process.env.POE2_SYNC_DELAY_MS ?? '10500');
const MAX_LIVE_QUERIES = Number(process.env.POE2_MAX_LIVE_QUERIES ?? '50');
const RARE_FRESH_WINDOW_MS = 90 * 60 * 1000; // Skip re-fetching rare sell if refreshed <90m ago so bases get synced too

// Seed market baselines (in Exalted Orbs) used ONLY when no live Trade 2 snapshot exists yet
const INITIAL_ESTIMATE_MULTIPLIERS: Record<string, number> = Object.fromEntries(
  BLUEPRINT_SEEDS.map((s) => [s.id, s.estimatedBaselineSellEx])
);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function computeAntiPriceFixMedian(sortedPricesExalted: number[]): number | null {
  if (sortedPricesExalted.length === 0) return null;
  const slice =
    sortedPricesExalted.length >= 8
      ? sortedPricesExalted.slice(4, Math.min(10, sortedPricesExalted.length))
      : sortedPricesExalted.length >= 5
      ? sortedPricesExalted.slice(2, sortedPricesExalted.length)
      : sortedPricesExalted.slice(Math.min(1, sortedPricesExalted.length - 1));
  if (slice.length === 0) return null;
  const mid = Math.floor(slice.length / 2);
  const median =
    slice.length % 2 === 1 ? slice[mid] : (slice[mid - 1] + slice[mid]) / 2;
  return Number(median.toFixed(2));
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

/**
 * Parses GGG's `X-Rate-Limit-Ip` (e.g. "5:10:60,15:60:300,30:300:1800") and
 * `X-Rate-Limit-Ip-State` (e.g. "4:10:0,14:60:0,28:300:0") and returns how many ms
 * to wait before the next request so we NEVER breach any window.
 */
function computeRequiredCooldownMs(
  limitHeader: string | null,
  stateHeader: string | null,
  retryAfterHeader: string | null
): number {
  let waitMs = 0;
  if (retryAfterHeader) {
    const sec = Number(retryAfterHeader);
    if (Number.isFinite(sec) && sec > 0) {
      waitMs = Math.max(waitMs, (sec + 2) * 1000);
    }
  }
  if (!limitHeader || !stateHeader) return waitMs;

  const limits = limitHeader.split(',').map((part) => part.split(':').map(Number));
  const states = stateHeader.split(',').map((part) => part.split(':').map(Number));

  for (let i = 0; i < Math.min(limits.length, states.length); i++) {
    const [maxHits, periodSec] = limits[i];
    const [curHits, , penaltySec] = states[i];
    if (penaltySec > 0) {
      waitMs = Math.max(waitMs, (penaltySec + 2) * 1000);
    } else if (maxHits > 0 && curHits >= maxHits - 1) {
      // One slot away from hitting this bucket -> pause proportionally (capped for short windows)
      const safetySec = periodSec <= 15 ? periodSec + 1 : periodSec <= 65 ? 18 : 35;
      waitMs = Math.max(waitMs, safetySec * 1000);
    }
  }
  return waitMs;
}

interface QueryDriverState {
  cache: Map<string, MarketValidationSnapshot>;
  directBlocked403: boolean;
  queriesSent: number;
  nextAllowedAtMs: number;
  abortFurtherLive: boolean;
}

async function queryDirectGggTrade2(params: {
  tradeLeague: string;
  baseItemEn: string;
  rarity: 'normal' | 'magic' | 'rare';
  minIlvl: number;
  filterSpec?: TradeQueryFilterSpec;
  divineRate: number;
  chaosRate: number;
  driver: QueryDriverState;
}): Promise<{ snapshot: MarketValidationSnapshot | null; blocked403: boolean; rateLimited: boolean }> {
  const { tradeLeague, baseItemEn, rarity, minIlvl, filterSpec, divineRate, chaosRate, driver } =
    params;

  const now = Date.now();
  if (driver.nextAllowedAtMs > now) {
    const waitMs = driver.nextAllowedAtMs - now;
    if (waitMs > 90_000) {
      console.warn(
        `[sync-profit-prices] GGG bucket cooldown ${Math.round(waitMs / 1000)}s > 90s; stopping live pass cleanly.`
      );
      driver.abortFurtherLive = true;
      return { snapshot: null, blocked403: false, rateLimited: true };
    }
    await sleep(waitMs);
  }

  const encodedLeague = encodeURIComponent(tradeLeague);
  const searchUrl = `https://www.pathofexile.com/api/trade2/search/poe2/${encodedLeague}`;
  const queryBody = buildPoE2Trade2QueryPayload({
    baseTypeEn: baseItemEn,
    rarity,
    minIlvl,
    filterSpec,
    statusOption: 'securable',
    collapseByAccount: true,
    excludeCorruptedAndMirrored: true,
  });

  driver.queriesSent++;
  driver.nextAllowedAtMs = Date.now() + MIN_SPACING_MS;

  try {
    const searchRes = await fetch(searchUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(queryBody),
      signal: AbortSignal.timeout(12000),
    });

    const cooldownMs = computeRequiredCooldownMs(
      searchRes.headers.get('x-rate-limit-ip'),
      searchRes.headers.get('x-rate-limit-ip-state'),
      searchRes.headers.get('retry-after')
    );
    if (cooldownMs > 0) {
      driver.nextAllowedAtMs = Math.max(driver.nextAllowedAtMs, Date.now() + cooldownMs);
    }

    if (searchRes.status === 403) {
      return { snapshot: null, blocked403: true, rateLimited: false };
    }
    if (searchRes.status === 429) {
      return { snapshot: null, blocked403: false, rateLimited: true };
    }
    if (!searchRes.ok) {
      return { snapshot: null, blocked403: false, rateLimited: false };
    }

    const searchData = (await searchRes.json()) as {
      id?: string;
      result?: string[];
      total?: number;
    };
    const totalCount = typeof searchData.total === 'number' ? searchData.total : 0;
    const ids = (searchData.result ?? []).slice(0, 10);
    const checkedAt = new Date().toISOString();
    const tradeSearchUrl = searchData.id
      ? `https://www.pathofexile.com/trade2/search/poe2/${encodedLeague}/${searchData.id}`
      : undefined;

    if (!searchData.id || ids.length === 0) {
      return {
        snapshot: {
          available: true,
          league: tradeLeague,
          baseItemEn,
          rarity,
          minIlvl,
          lowestListingExalted: null,
          medianExalted: null,
          conservativeSellExalted: null,
          listingCount: totalCount,
          uniqueSellerCount: 0,
          medianListingAgeHours: null,
          statusUsed: 'securable',
          liquidity: 'low',
          tradeSearchUrl,
          checkedAt,
        },
        blocked403: false,
        rateLimited: false,
      };
    }

    await sleep(900);
    const fetchUrl = `https://www.pathofexile.com/api/trade2/fetch/${ids.join(
      ','
    )}?query=${encodeURIComponent(searchData.id)}&realm=poe2`;
    const fetchRes = await fetch(fetchUrl, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(12000),
    });

    const fetchCooldownMs = computeRequiredCooldownMs(
      fetchRes.headers.get('x-rate-limit-ip'),
      fetchRes.headers.get('x-rate-limit-ip-state'),
      fetchRes.headers.get('retry-after')
    );
    if (fetchCooldownMs > 0) {
      driver.nextAllowedAtMs = Math.max(driver.nextAllowedAtMs, Date.now() + fetchCooldownMs);
    }

    if (fetchRes.status === 403) return { snapshot: null, blocked403: true, rateLimited: false };
    if (fetchRes.status === 429) return { snapshot: null, blocked403: false, rateLimited: true };
    if (!fetchRes.ok) return { snapshot: null, blocked403: false, rateLimited: false };

    const fetchData = (await fetchRes.json()) as {
      result?: Array<{
        listing?: {
          indexed?: string;
          account?: { name?: string };
          price?: { amount?: number; currency?: string };
        };
      }>;
    };

    const pricesEx: number[] = [];
    const agesHours: number[] = [];
    const seenAccounts = new Set<string>();
    const nowMs = Date.now();

    for (const item of fetchData.result ?? []) {
      const acct = item.listing?.account?.name?.toLowerCase();
      if (acct) {
        if (seenAccounts.has(acct)) continue;
        seenAccounts.add(acct);
      }
      const p = item.listing?.price;
      if (p && typeof p.amount === 'number' && typeof p.currency === 'string') {
        const ex = toExalted(p.amount, p.currency, divineRate, chaosRate);
        if (ex !== null) pricesEx.push(ex);
      }
      const idxTs = item.listing?.indexed ? Date.parse(item.listing.indexed) : NaN;
      if (Number.isFinite(idxTs) && idxTs <= nowMs) {
        agesHours.push((nowMs - idxTs) / 3_600_000);
      }
    }

    pricesEx.sort((a, b) => a - b);
    agesHours.sort((a, b) => a - b);

    const lowestListingExalted = pricesEx.length > 0 ? Number(pricesEx[0].toFixed(2)) : null;
    const medianExalted = computeAntiPriceFixMedian(pricesEx);
    const conservativeSellExalted =
      medianExalted !== null ? Number((medianExalted * 0.9).toFixed(2)) : lowestListingExalted;
    const medianListingAgeHours =
      agesHours.length > 0
        ? Number(agesHours[Math.floor(agesHours.length / 2)].toFixed(2))
        : null;
    const uniqueSellerCount = seenAccounts.size || pricesEx.length;

    let liquidity: LiquidityTier = 'low';
    if (
      totalCount >= 25 &&
      uniqueSellerCount >= 6 &&
      (medianListingAgeHours === null || medianListingAgeHours <= 72)
    ) {
      liquidity = 'high';
    } else if (
      totalCount >= 8 &&
      uniqueSellerCount >= 4 &&
      (medianListingAgeHours === null || medianListingAgeHours <= 168)
    ) {
      liquidity = 'medium';
    }

    return {
      snapshot: {
        available: true,
        league: tradeLeague,
        baseItemEn,
        rarity,
        minIlvl,
        lowestListingExalted,
        medianExalted,
        conservativeSellExalted,
        listingCount: totalCount,
        uniqueSellerCount,
        medianListingAgeHours,
        statusUsed: 'securable',
        liquidity,
        tradeSearchUrl,
        checkedAt,
      },
      blocked403: false,
      rateLimited: false,
    };
  } catch {
    return { snapshot: null, blocked403: false, rateLimited: false };
  }
}

async function queryViaWorkerFallback(params: {
  tradeLeague: string;
  baseItemEn: string;
  rarity: 'normal' | 'magic' | 'rare';
  minIlvl: number;
  filterSpec?: TradeQueryFilterSpec;
  driver: QueryDriverState;
}): Promise<MarketValidationSnapshot | null> {
  const { tradeLeague, baseItemEn, rarity, minIlvl, filterSpec, driver } = params;
  const now = Date.now();
  if (driver.nextAllowedAtMs > now) {
    await sleep(Math.min(15_000, driver.nextAllowedAtMs - now));
  }
  driver.queriesSent++;
  driver.nextAllowedAtMs = Date.now() + MIN_SPACING_MS;

  try {
    const res = await fetch(`${WORKER_API_BASE}/api/market-validate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({
        league: tradeLeague,
        base: baseItemEn,
        rarity,
        minIlvl,
        ...(filterSpec ? { filterSpec } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MarketValidationSnapshot;
    if (!data.available) {
      if (data.reason === 'ggg_rate_limited') {
        driver.abortFurtherLive = true;
      }
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function fetchMarketPoint(params: {
  leagueName: string;
  baseItemEn: string;
  rarity: 'normal' | 'magic' | 'rare';
  minIlvl: number;
  filterSpec?: TradeQueryFilterSpec;
  divineRate: number;
  chaosRate: number;
  driver: QueryDriverState;
}): Promise<MarketValidationSnapshot | null> {
  const tradeLeague = normalizePoE2TradeLeagueName(params.leagueName);
  const key = JSON.stringify({
    league: tradeLeague,
    base: params.baseItemEn,
    rarity: params.rarity,
    minIlvl: params.minIlvl,
    filterSpec: params.filterSpec ?? null,
  });

  const cached = params.driver.cache.get(key);
  if (cached) return cached;
  if (params.driver.abortFurtherLive || params.driver.queriesSent >= MAX_LIVE_QUERIES) {
    return null;
  }

  if (!params.driver.directBlocked403) {
    const direct = await queryDirectGggTrade2({
      tradeLeague,
      baseItemEn: params.baseItemEn,
      rarity: params.rarity,
      minIlvl: params.minIlvl,
      filterSpec: params.filterSpec,
      divineRate: params.divineRate,
      chaosRate: params.chaosRate,
      driver: params.driver,
    });
    if (direct.snapshot) {
      params.driver.cache.set(key, direct.snapshot);
      return direct.snapshot;
    }
    if (direct.blocked403) {
      console.warn('[sync-profit-prices] Direct GGG returned 403; switching to Cloudflare Worker proxy.');
      params.driver.directBlocked403 = true;
    } else if (direct.rateLimited) {
      return null;
    }
  }

  if (params.driver.directBlocked403 && !params.driver.abortFurtherLive) {
    const workerSnap = await queryViaWorkerFallback({
      tradeLeague,
      baseItemEn: params.baseItemEn,
      rarity: params.rarity,
      minIlvl: params.minIlvl,
      filterSpec: params.filterSpec,
      driver: params.driver,
    });
    if (workerSnap) {
      params.driver.cache.set(key, workerSnap);
      return workerSnap;
    }
  }

  return null;
}

async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function main() {
  await fs.mkdir(PROFIT_PRICES_DIR, { recursive: true });

  const blueprints = await readJsonSafe<ProfitBlueprint[]>(BLUEPRINTS_PATH);
  const meta = await readJsonSafe<MetaData>(META_PATH);
  if (!blueprints || !meta) {
    console.error('[sync-profit-prices] Missing profit-blueprints.json or meta.json');
    process.exit(1);
  }

  const nowIso = new Date().toISOString();
  const skipLive = process.env.POE2_SKIP_LIVE_TRADE === '1';
  const allowSeedFallback = process.env.POE2_SEED_FALLBACK === '1';
  const syncAllLeagues = process.env.POE2_SYNC_ALL_LEAGUES === '1';

  const liveLeagueSlugs = new Set([
    meta.activeLeague,
    ...(syncAllLeagues ? meta.availableLeagues.map((l) => l.slug) : []),
  ]);

  const driver: QueryDriverState = {
    cache: new Map(),
    directBlocked403: process.env.POE2_FORCE_WORKER === '1',
    queriesSent: 0,
    nextAllowedAtMs: 0,
    abortFurtherLive: false,
  };

  for (const league of meta.availableLeagues) {
    const outPath = path.join(PROFIT_PRICES_DIR, `${league.slug}.json`);
    const existing = await readJsonSafe<LeagueProfitPricesDataset>(outPath);
    const economy = await readJsonSafe<LeagueEconomyData>(
      path.join(DATA_DIR, 'economy', `${league.slug}.json`)
    );

    const divineRate = economy?.rates.divineInExalted ?? 300;
    const chaosRate =
      economy && economy.rates.exaltedInChaos > 0 ? 1 / economy.rates.exaltedInChaos : 15;

    const shouldQueryLive = !skipLive && liveLeagueSlugs.has(league.slug);
    const nextPrices: Record<string, ProfitPriceEntry> = {};

    // Initialize from existing valid snapshots or seed fallback first
    for (const bp of blueprints) {
      const prevEntry = existing?.prices[bp.id];
      const forceReseed = process.env.POE2_FORCE_RESEED === '1';
      if (
        prevEntry &&
        prevEntry.sellPriceExalted !== null &&
        !(forceReseed && prevEntry.sampleSize === 0)
      ) {
        nextPrices[bp.id] = { ...prevEntry };
      } else if (allowSeedFallback && INITIAL_ESTIMATE_MULTIPLIERS[bp.id]) {
        nextPrices[bp.id] = {
          blueprintId: bp.id,
          sellPriceExalted: INITIAL_ESTIMATE_MULTIPLIERS[bp.id],
          sampleSize: 0,
          updatedAt: nowIso,
          source: 'Estimated meta baseline (editable)',
        };
      } else {
        nextPrices[bp.id] = {
          blueprintId: bp.id,
          sellPriceExalted: null,
          sampleSize: 0,
          updatedAt: nowIso,
          source: 'Manual override mode (Trade API unavailable)',
        };
      }
    }

    let liveRareCount = 0;
    let liveBaseCount = 0;

    if (shouldQueryLive) {
      const nowMs = Date.now();
      const routePriority: Array<Exclude<CraftRouteKind, 'buy-direct'>> = [
        'magic-essence',
        'white-base',
        'semi-rare-omen',
      ];

      const missingRouteBaseCount = (bp: ProfitBlueprint): number => {
        const entry = nextPrices[bp.id];
        const synced = entry?.routeBasePricesExalted ?? {};
        const checkedCounts = entry?.routeBaseCounts ?? {};
        let missing = 0;
        for (const r of bp.routes ?? []) {
          // Treat any route already queried (even if 0 live listings existed) as checked so it doesn't starve other blueprints!
          const alreadyChecked =
            typeof synced[r.kind] === 'number' || typeof checkedCounts[r.kind] === 'number';
          if (!alreadyChecked) missing++;
        }
        return missing;
      };

      // Prioritize:
      // 1. Blueprints missing live route base prices (prevents live-sell vs fallback-base ROI distortion!)
      // 2. Blueprints without a live rare sell price yet
      // 3. Oldest updatedAt first so every 2h run cycles smoothly across all 31 blueprints
      const prioritized = [...blueprints].sort((a, b) => {
        const pa = nextPrices[a.id];
        const pb = nextPrices[b.id];
        const aMissingBases = missingRouteBaseCount(a) > 0 ? 0 : 1;
        const bMissingBases = missingRouteBaseCount(b) > 0 ? 0 : 1;
        if (aMissingBases !== bMissingBases) return aMissingBases - bMissingBases;
        if (aMissingBases === 0 && bMissingBases === 0) {
          // Highest-value blueprints first so missing magic/semi-rare bases never skew top ROI cards
          const sellDiff = (pb?.sellPriceExalted ?? 0) - (pa?.sellPriceExalted ?? 0);
          if (sellDiff !== 0) return sellDiff;
        }
        const aLive = pa && pa.sampleSize > 0 ? 1 : 0;
        const bLive = pb && pb.sampleSize > 0 ? 1 : 0;
        if (aLive !== bLive) return aLive - bLive;
        return (pa?.updatedAt ?? '').localeCompare(pb?.updatedAt ?? '');
      });

      // Interleaved full-blueprint sync: update finished Rare sell AND all route bases together
      // so every blueprint has matched live sell + live base prices.
      for (const bp of prioritized) {
        if (driver.abortFurtherLive || driver.queriesSent >= MAX_LIVE_QUERIES) break;

        const prev = nextPrices[bp.id];
        const prevAgeMs =
          prev?.sampleSize > 0 && prev.updatedAt ? nowMs - Date.parse(prev.updatedAt) : Infinity;

        // 1. Sync Finished Rare sell price (skip if already refreshed within 90m and we still need route bases)
        if (prevAgeMs > RARE_FRESH_WINDOW_MS || missingRouteBaseCount(bp) === 0) {
          const rareSnap = await fetchMarketPoint({
            leagueName: league.name,
            baseItemEn: bp.baseItemEn,
            rarity: 'rare',
            minIlvl: bp.rareTradeFilter?.minIlvl ?? bp.minIlvl,
            filterSpec: bp.rareTradeFilter,
            divineRate,
            chaosRate,
            driver,
          });
          if (
            rareSnap &&
            (rareSnap.conservativeSellExalted !== null || rareSnap.medianExalted !== null)
          ) {
            liveRareCount++;
            const current = nextPrices[bp.id];
            nextPrices[bp.id] = {
              ...current,
              blueprintId: bp.id,
              sellPriceExalted: rareSnap.conservativeSellExalted ?? rareSnap.medianExalted,
              medianSellExalted: rareSnap.medianExalted,
              lowestSellExalted: rareSnap.lowestListingExalted,
              liquidity: rareSnap.liquidity,
              uniqueSellerCount: rareSnap.uniqueSellerCount,
              medianListingAgeHours: rareSnap.medianListingAgeHours ?? null,
              statusUsed: rareSnap.statusUsed,
              tradeSearchUrl: rareSnap.tradeSearchUrl,
              sampleSize: rareSnap.uniqueSellerCount ?? rareSnap.listingCount,
              updatedAt: nowIso,
              source: 'PoE 2 Trade 2 (Instant Buyout)',
            };
          }
        }

        // 2. Immediately sync this blueprint's route base prices (Magic, White, Semi-Rare)
        for (const routeKind of routePriority) {
          if (driver.abortFurtherLive || driver.queriesSent >= MAX_LIVE_QUERIES) break;
          const route = (bp.routes ?? []).find((r) => r.kind === routeKind);
          if (!route) continue;
          const snap = await fetchMarketPoint({
            leagueName: league.name,
            baseItemEn: bp.baseItemEn,
            rarity: route.entryRarity,
            minIlvl: route.baseTradeFilter?.minIlvl ?? bp.minIlvl,
            filterSpec: route.baseTradeFilter,
            divineRate,
            chaosRate,
            driver,
          });
          if (snap) {
            const entry = nextPrices[bp.id];
            const routeBasePrices = { ...(entry.routeBasePricesExalted ?? {}) };
            const routeBaseCounts = { ...(entry.routeBaseCounts ?? {}) };
            if (snap.medianExalted !== null) {
              routeBasePrices[routeKind] = snap.medianExalted;
              liveBaseCount++;
            }
            routeBaseCounts[routeKind] = snap.listingCount;
            entry.routeBasePricesExalted = routeBasePrices;
            entry.routeBaseCounts = routeBaseCounts;
            entry.updatedAt = nowIso;
            if (
              (bp.entryStrategy === 'magic-essence' && routeKind === 'magic-essence') ||
              (bp.entryStrategy !== 'magic-essence' && routeKind === 'white-base')
            ) {
              if (snap.medianExalted !== null) {
                entry.baseCostExalted = snap.medianExalted;
              }
            }
          }
        }
      }
    }

    const payload: LeagueProfitPricesDataset = {
      league: league.name,
      leagueSlug: league.slug,
      updatedAt: nowIso,
      prices: nextPrices,
    };

    await fs.writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(
      `[sync-profit-prices] Wrote ${path.relative(process.cwd(), outPath)} (${Object.keys(nextPrices).length} blueprints; ${liveRareCount} live rares, ${liveBaseCount} live route bases; ${driver.queriesSent} API queries)`
    );
  }
}

const isDirectRun = process.argv[1]?.endsWith('fetch-profit-prices.ts');
if (isDirectRun) {
  main().catch((err) => {
    console.error('[sync-profit-prices] Unhandled error (non-fatal):', err);
    process.exit(0);
  });
}
