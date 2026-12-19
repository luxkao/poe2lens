/**
 * PoE 2 Profit Crafting Sell-Price Sync Script (GitHub Actions — every 6 hours)
 *
 * Strictly Path of Exile 2 ONLY (official /api/trade2/search/poe2/).
 * - Reads blueprints from public/data/profit-blueprints.json
 * - Runs sequential queries with a conservative 4-second delay between blueprints
 * - Price-Fixer Protection: discards the 4 cheapest listings and computes the median
 *   across listings #5 through #10 (normalized to Exalted Orbs)
 * - Fault-Tolerant: if GGG Trade 2 returns 403/429 (Cloudflare/Rate Limit) or fails,
 *   never breaks the build — preserves the previous valid JSON price or writes
 *   `sellPriceExalted: null` so the PWA smoothly enables manual price override.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  LeagueProfitPricesDataset,
  ProfitBlueprint,
  ProfitPriceEntry,
} from '../../src/features/profit/types';
import type { LeagueEconomyData, MetaData } from '../../src/types/poe2';
import { normalizePoE2TradeLeagueName } from '../../src/services/crafting/essenceRules';
import { buildPoE2Trade2QueryPayload } from '../../src/services/trade/tradeUrl';
import { BLUEPRINT_SEEDS } from './sync-meta-blueprints';

const DATA_DIR = path.resolve(process.cwd(), 'public/data');
const BLUEPRINTS_PATH = path.join(DATA_DIR, 'profit-blueprints.json');
const META_PATH = path.join(DATA_DIR, 'meta.json');
const PROFIT_PRICES_DIR = path.join(DATA_DIR, 'profit-prices');
const USER_AGENT =
  process.env.POE2_USER_AGENT ?? 'PoE2-Console-Companion/1.0 (github-actions)';

const REQUEST_DELAY_MS = 4000;

// Seed market baselines (in Exalted Orbs) sourced from BLUEPRINT_SEEDS, used ONLY when no live
// Trade 2 snapshot exists AND automated GitHub Actions IPs are blocked with 403/429.
const INITIAL_ESTIMATE_MULTIPLIERS: Record<string, number> = Object.fromEntries(
  BLUEPRINT_SEEDS.map((s) => [s.id, s.estimatedBaselineSellEx])
);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function computeAntiPriceFixMedian(sortedPricesExalted: number[]): number | null {
  if (sortedPricesExalted.length === 0) return null;
  // Discard the first 4 cheapest listings (price fixers), take listings #5..#10 (indices 4..9)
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

function convertListingPriceToExalted(
  amount: number,
  currency: string,
  divineInExalted: number,
  chaosInExalted: number
): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const c = currency.toLowerCase();
  if (c === 'exalted' || c === 'exalt') return amount;
  if (c === 'divine') return amount * divineInExalted;
  if (c === 'chaos') return amount * chaosInExalted;
  if (c === 'alch' || c === 'alchemy') return amount * 1.5;
  if (c === 'regal') return amount * 1.2;
  return null;
}

async function fetchBlueprintMedianPrice(
  leagueName: string,
  blueprint: ProfitBlueprint,
  divineInExalted: number,
  chaosInExalted: number
): Promise<{ sellPriceExalted: number | null; sampleSize: number; blocked: boolean }> {
  const tradeLeague = normalizePoE2TradeLeagueName(leagueName);
  const searchUrl = `https://www.pathofexile.com/api/trade2/search/poe2/${encodeURIComponent(
    tradeLeague
  )}`;
  const body = buildPoE2Trade2QueryPayload({
    baseTypeEn: blueprint.baseItemEn,
    rarity: 'rare',
    minIlvl: blueprint.rareTradeFilter?.minIlvl ?? blueprint.minIlvl,
    filterSpec: blueprint.rareTradeFilter,
    statusOption: 'available',
    collapseByAccount: true,
    excludeCorruptedAndMirrored: true,
  });

  try {
    const searchRes = await fetch(searchUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });

    if (searchRes.status === 403 || searchRes.status === 429) {
      console.warn(
        `[sync-profit-prices] ${tradeLeague} / ${blueprint.id}: HTTP ${searchRes.status} (Cloudflare/Rate Limit)`
      );
      return { sellPriceExalted: null, sampleSize: 0, blocked: true };
    }

    if (!searchRes.ok) {
      return { sellPriceExalted: null, sampleSize: 0, blocked: false };
    }

    const searchJson = (await searchRes.json()) as { id?: string; result?: string[] };
    const ids = (searchJson.result ?? []).slice(0, 10);
    if (!searchJson.id || ids.length === 0) {
      return { sellPriceExalted: null, sampleSize: 0, blocked: false };
    }

    await sleep(1200);

    const fetchUrl = `https://www.pathofexile.com/api/trade2/fetch/${ids.join(',')}?query=${encodeURIComponent(
      searchJson.id
    )}&realm=poe2`;
    const fetchRes = await fetch(fetchUrl, {
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(12000),
    });

    if (fetchRes.status === 403 || fetchRes.status === 429) {
      return { sellPriceExalted: null, sampleSize: 0, blocked: true };
    }
    if (!fetchRes.ok) {
      return { sellPriceExalted: null, sampleSize: 0, blocked: false };
    }

    const fetchJson = (await fetchRes.json()) as {
      result?: Array<{
        listing?: {
          account?: { name?: string };
          price?: { amount?: number; currency?: string };
        };
      }>;
    };

    const pricesEx: number[] = [];
    const seenAccounts = new Set<string>();
    for (const item of fetchJson.result ?? []) {
      const acct = item.listing?.account?.name?.toLowerCase();
      if (acct) {
        if (seenAccounts.has(acct)) continue;
        seenAccounts.add(acct);
      }
      const p = item.listing?.price;
      if (!p || typeof p.amount !== 'number' || !p.currency) continue;
      const ex = convertListingPriceToExalted(
        p.amount,
        p.currency,
        divineInExalted,
        chaosInExalted
      );
      if (ex !== null) pricesEx.push(ex);
    }

    pricesEx.sort((a, b) => a - b);
    const median = computeAntiPriceFixMedian(pricesEx);
    return { sellPriceExalted: median, sampleSize: pricesEx.length, blocked: false };
  } catch (err) {
    console.warn(
      `[sync-profit-prices] Network error for ${blueprint.id}: ${(err as Error).message}`
    );
    return { sellPriceExalted: null, sampleSize: 0, blocked: false };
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

  for (const league of meta.availableLeagues) {
    const outPath = path.join(PROFIT_PRICES_DIR, `${league.slug}.json`);
    const existing = await readJsonSafe<LeagueProfitPricesDataset>(outPath);
    const economy = await readJsonSafe<LeagueEconomyData>(
      path.join(DATA_DIR, 'economy', `${league.slug}.json`)
    );

    const divineInExalted = economy?.rates.divineInExalted ?? 300;
    const chaosInExalted =
      economy && economy.rates.exaltedInChaos > 0
        ? 1 / economy.rates.exaltedInChaos
        : 15;

    const nextPrices: Record<string, ProfitPriceEntry> = {};
    let blockedForLeague = skipLive;

    for (let i = 0; i < blueprints.length; i++) {
      const bp = blueprints[i];
      const prevEntry = existing?.prices[bp.id];

      if (!blockedForLeague) {
        if (i > 0) await sleep(REQUEST_DELAY_MS);
        const live = await fetchBlueprintMedianPrice(
          league.name,
          bp,
          divineInExalted,
          chaosInExalted
        );

        if (live.blocked) {
          blockedForLeague = true;
        }

        if (live.sellPriceExalted !== null) {
          nextPrices[bp.id] = {
            blueprintId: bp.id,
            sellPriceExalted: live.sellPriceExalted,
            sampleSize: live.sampleSize,
            updatedAt: nowIso,
            source: 'pathofexile.com/trade2 (median #5-#10)',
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
      `[sync-profit-prices] Wrote ${path.relative(process.cwd(), outPath)} (${Object.keys(nextPrices).length} blueprints)`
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
