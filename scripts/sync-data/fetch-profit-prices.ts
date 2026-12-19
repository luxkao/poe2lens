/**
 * PoE 2 Multi-Route Profit Crafting Live Price Sync Script (GitHub Actions — every 2 hours)
 *
 * Strictly Path of Exile 2 ONLY (via our hardened Cloudflare Worker /api/market-validate proxy
 * backed by official /api/trade2/search/poe2/ with Instant Buyout `securable`, account collapse,
 * uncorrupted/unmirrored filters, and live poe2scout FX rates).
 *
 * For every blueprint, syncs:
 *   1. Finished Rare (`rareTradeFilter`) -> conservativeSellExalted (90% median), medianSellExalted, liquidity, listing age
 *   2. White Base (`whiteTradeFilter`) -> routeBasePricesExalted['white-base']
 *   3. Magic Base (`magicTradeFilter`) -> routeBasePricesExalted['magic-essence']
 *   4. Semi-Finished Rare (`semiRareTradeFilter`) -> routeBasePricesExalted['semi-rare-omen']
 *
 * Deduplicates identical base queries across blueprints in-memory and spaces live requests politely.
 * Fault-tolerant: never breaks CI or wipes previously valid prices if GGG rate-limits temporarily.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CraftRouteKind,
  LeagueProfitPricesDataset,
  MarketValidationSnapshot,
  ProfitBlueprint,
  ProfitPriceEntry,
  TradeQueryFilterSpec,
} from '../../src/features/profit/types';
import { normalizePoE2TradeLeagueName } from '../../src/services/crafting/essenceRules';
import type { MetaData } from '../../src/types/poe2';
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

const REQUEST_DELAY_MS = Number(process.env.POE2_SYNC_DELAY_MS ?? '2200');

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
    sortedPricesExalted.length >= 6
      ? sortedPricesExalted.slice(4, 10)
      : sortedPricesExalted.slice(Math.min(1, sortedPricesExalted.length - 1));
  if (slice.length === 0) return null;
  const mid = Math.floor(slice.length / 2);
  const median =
    slice.length % 2 === 1 ? slice[mid] : (slice[mid - 1] + slice[mid]) / 2;
  return Number(median.toFixed(2));
}

async function queryWorkerMarketValidate(params: {
  leagueName: string;
  baseItemEn: string;
  rarity: 'normal' | 'magic' | 'rare';
  minIlvl: number;
  filterSpec?: TradeQueryFilterSpec;
  cache: Map<string, MarketValidationSnapshot>;
  lastFetchAt: { ts: number };
}): Promise<{ snapshot: MarketValidationSnapshot | null; rateLimited: boolean }> {
  const tradeLeague = normalizePoE2TradeLeagueName(params.leagueName);
  const key = JSON.stringify({
    league: tradeLeague,
    base: params.baseItemEn,
    rarity: params.rarity,
    minIlvl: params.minIlvl,
    filterSpec: params.filterSpec ?? null,
  });

  const cached = params.cache.get(key);
  if (cached) {
    return { snapshot: cached, rateLimited: false };
  }

  const elapsed = Date.now() - params.lastFetchAt.ts;
  if (params.lastFetchAt.ts > 0 && elapsed < REQUEST_DELAY_MS) {
    await sleep(REQUEST_DELAY_MS - elapsed);
  }
  params.lastFetchAt.ts = Date.now();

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
        base: params.baseItemEn,
        rarity: params.rarity,
        minIlvl: params.minIlvl,
        ...(params.filterSpec ? { filterSpec: params.filterSpec } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      console.warn(
        `[sync-profit-prices] Worker HTTP ${res.status} for ${tradeLeague} / ${params.baseItemEn} (${params.rarity})`
      );
      return { snapshot: null, rateLimited: res.status === 429 };
    }

    const data = (await res.json()) as MarketValidationSnapshot;
    if (!data.available) {
      const isRl = data.reason === 'ggg_rate_limited';
      if (isRl) {
        console.warn(`[sync-profit-prices] GGG rate-limited on ${params.baseItemEn}; backing off...`);
      }
      return { snapshot: null, rateLimited: isRl };
    }

    params.cache.set(key, data);
    return { snapshot: data, rateLimited: false };
  } catch (err) {
    console.warn(
      `[sync-profit-prices] Network error for ${params.baseItemEn}: ${(err as Error).message}`
    );
    return { snapshot: null, rateLimited: false };
  }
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

  // Prioritize active challenge league + Standard for live Trade 2 sync so 2-hour cron stays fast & polite
  const liveLeagueSlugs = new Set([
    meta.activeLeague,
    ...(syncAllLeagues ? meta.availableLeagues.map((l) => l.slug) : []),
  ]);

  const queryCache = new Map<string, MarketValidationSnapshot>();
  const lastFetchAt = { ts: 0 };

  for (const league of meta.availableLeagues) {
    const outPath = path.join(PROFIT_PRICES_DIR, `${league.slug}.json`);
    const existing = await readJsonSafe<LeagueProfitPricesDataset>(outPath);
    const shouldQueryLive = !skipLive && liveLeagueSlugs.has(league.slug);

    const nextPrices: Record<string, ProfitPriceEntry> = {};
    let consecutiveRateLimits = 0;
    let liveSyncedCount = 0;

    for (const bp of blueprints) {
      const prevEntry = existing?.prices[bp.id];

      if (shouldQueryLive && consecutiveRateLimits < 3) {
        // 1. Finished Rare sell price + liquidity
        const rareRes = await queryWorkerMarketValidate({
          leagueName: league.name,
          baseItemEn: bp.baseItemEn,
          rarity: 'rare',
          minIlvl: bp.rareTradeFilter?.minIlvl ?? bp.minIlvl,
          filterSpec: bp.rareTradeFilter,
          cache: queryCache,
          lastFetchAt,
        });

        if (rareRes.rateLimited) {
          consecutiveRateLimits++;
          await sleep(8000);
        } else if (rareRes.snapshot) {
          consecutiveRateLimits = 0;
        }

        // 2. Starting base prices for every crafting route on this blueprint
        const routeBasePrices: Partial<Record<Exclude<CraftRouteKind, 'buy-direct'>, number | null>> = {
          ...(prevEntry?.routeBasePricesExalted ?? {}),
        };
        const routeBaseCounts: Partial<Record<Exclude<CraftRouteKind, 'buy-direct'>, number>> = {
          ...(prevEntry?.routeBaseCounts ?? {}),
        };

        for (const route of bp.routes ?? []) {
          if (consecutiveRateLimits >= 3) break;
          const rRes = await queryWorkerMarketValidate({
            leagueName: league.name,
            baseItemEn: bp.baseItemEn,
            rarity: route.entryRarity,
            minIlvl: route.baseTradeFilter?.minIlvl ?? bp.minIlvl,
            filterSpec: route.baseTradeFilter,
            cache: queryCache,
            lastFetchAt,
          });
          if (rRes.rateLimited) {
            consecutiveRateLimits++;
            await sleep(8000);
          } else if (rRes.snapshot) {
            consecutiveRateLimits = 0;
            if (rRes.snapshot.medianExalted !== null) {
              routeBasePrices[route.kind] = rRes.snapshot.medianExalted;
            }
            routeBaseCounts[route.kind] = rRes.snapshot.listingCount;
          }
        }

        const rareSnap = rareRes.snapshot;
        if (rareSnap && (rareSnap.conservativeSellExalted !== null || rareSnap.medianExalted !== null)) {
          liveSyncedCount++;
          const primaryRouteKind =
            bp.entryStrategy === 'magic-essence' ? 'magic-essence' : 'white-base';
          nextPrices[bp.id] = {
            blueprintId: bp.id,
            sellPriceExalted: rareSnap.conservativeSellExalted ?? rareSnap.medianExalted,
            medianSellExalted: rareSnap.medianExalted,
            lowestSellExalted: rareSnap.lowestListingExalted,
            baseCostExalted: routeBasePrices[primaryRouteKind] ?? prevEntry?.baseCostExalted ?? null,
            routeBasePricesExalted: routeBasePrices,
            routeBaseCounts,
            liquidity: rareSnap.liquidity,
            uniqueSellerCount: rareSnap.uniqueSellerCount,
            medianListingAgeHours: rareSnap.medianListingAgeHours ?? null,
            statusUsed: rareSnap.statusUsed,
            tradeSearchUrl: rareSnap.tradeSearchUrl,
            sampleSize: rareSnap.uniqueSellerCount ?? rareSnap.listingCount,
            updatedAt: nowIso,
            source: `PoE 2 Trade 2 (${rareSnap.statusUsed === 'securable' ? 'Instant Buyout' : 'Live'} via Worker)`,
          };
          continue;
        }
      }

      // Fault-tolerant fallback: preserve previous valid snapshot, or seed baseline if requested, else null
      const forceReseed = process.env.POE2_FORCE_RESEED === '1';
      if (
        prevEntry &&
        prevEntry.sellPriceExalted !== null &&
        !(forceReseed && prevEntry.sampleSize === 0)
      ) {
        nextPrices[bp.id] = prevEntry;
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

    const payload: LeagueProfitPricesDataset = {
      league: league.name,
      leagueSlug: league.slug,
      updatedAt: nowIso,
      prices: nextPrices,
    };

    await fs.writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(
      `[sync-profit-prices] Wrote ${path.relative(process.cwd(), outPath)} (${Object.keys(nextPrices).length} blueprints; ${liveSyncedCount} live-synced)`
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
