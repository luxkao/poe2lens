import { openDB, type IDBPDatabase } from 'idb';
import type { ProfitBlueprint } from '../../features/profit/types';
import {
  GAME_LANGUAGES,
  type BuildPlan,
  type GameLanguageCode,
  type ScanHistoryItem,
  type WatchlistItem,
} from '../../types/poe2';

const DB_NAME = 'poe2-console-companion-db';
const DB_VERSION = 1;
const CACHE_STORE = 'dataset_cache';

const KEYS = {
  LEAGUE: 'poe2c_selected_league',
  GAME_LANG: 'poe2c_game_language',
  WATCHLIST: 'poe2c_watchlist',
  PLANS: 'poe2c_build_plans',
  ACTIVE_PLAN: 'poe2c_active_plan_id',
  CUSTOM_PROFIT_BLUEPRINTS: 'poe2c_custom_profit_blueprints',
  PROFIT_PRICE_OVERRIDES: 'poe2c_profit_price_overrides',
  PROFIT_BASE_OVERRIDES: 'poe2c_profit_base_overrides',
  SCAN_HISTORY: 'poe2c_scan_history',
} as const;

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> | null {
  if (typeof indexedDB === 'undefined') return null;
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(CACHE_STORE)) {
          db.createObjectStore(CACHE_STORE);
        }
      },
    });
  }
  return dbPromise;
}

export async function readCachedDataset<T>(key: string): Promise<T | null> {
  try {
    const db = await getDb();
    if (!db) return null;
    const value = await db.get(CACHE_STORE, key);
    return (value as T) ?? null;
  } catch {
    return null;
  }
}

export async function writeCachedDataset<T>(key: string, data: T): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.put(CACHE_STORE, data, key);
  } catch {
    // Ignore quota errors in private browsing
  }
}

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export const localStore = {
  getSelectedLeague(): string | null {
    try {
      return localStorage.getItem(KEYS.LEAGUE);
    } catch {
      return null;
    }
  },

  setSelectedLeague(leagueSlug: string): void {
    try {
      localStorage.setItem(KEYS.LEAGUE, leagueSlug);
    } catch {
      // noop
    }
  },

  getGameLanguage(): GameLanguageCode {
    try {
      const saved = localStorage.getItem(KEYS.GAME_LANG);
      if (saved && GAME_LANGUAGES.some((l) => l.code === saved)) {
        return saved as GameLanguageCode;
      }
      return 'pt-BR';
    } catch {
      return 'pt-BR';
    }
  },

  setGameLanguage(lang: GameLanguageCode): void {
    try {
      localStorage.setItem(KEYS.GAME_LANG, lang);
    } catch {
      // noop
    }
  },

  getWatchlist(): WatchlistItem[] {
    return safeReadJson<WatchlistItem[]>(KEYS.WATCHLIST, [
      {
        itemId: 'uniq-ingenuity',
        en: 'Ingenuity',
        pt: 'Engenhosidade',
        category: 'unique',
        targetPriceExalted: 4200,
        addedAt: new Date().toISOString(),
      },
      {
        itemId: 'curr-perfect-jewellers-orb',
        en: "Perfect Jeweller's Orb",
        pt: 'Orbe do Joalheiro Perfeito',
        category: 'currency',
        targetPriceExalted: 600,
        addedAt: new Date().toISOString(),
      },
      {
        itemId: 'omen-whittling',
        en: 'Omen of Whittling',
        pt: 'Presságio do Entalhe',
        category: 'omen',
        addedAt: new Date().toISOString(),
      },
    ]);
  },

  setWatchlist(items: WatchlistItem[]): void {
    safeWriteJson(KEYS.WATCHLIST, items);
  },

  getBuildPlans(): BuildPlan[] {
    return safeReadJson<BuildPlan[]>(KEYS.PLANS, [
      {
        id: 'plan-endgame-default',
        name: 'Endgame Upgrades',
        createdAt: new Date().toISOString(),
        items: [
          {
            id: 'pi-1',
            economyItemId: 'curr-perfect-jewellers-orb',
            en: "Perfect Jeweller's Orb",
            pt: 'Orbe do Joalheiro Perfeito',
            category: 'currency',
            quantity: 1,
            obtained: false,
            notes: 'Main skill 6-link',
          },
          {
            id: 'pi-2',
            economyItemId: 'uniq-ingenuity',
            en: 'Ingenuity',
            pt: 'Engenhosidade',
            category: 'unique',
            quantity: 1,
            obtained: false,
            notes: '75%+ ring bonus roll',
          },
          {
            id: 'pi-3',
            economyItemId: 'uniq-howa',
            en: 'Hand of Wisdom and Action',
            pt: 'Mão da Sabedoria e Ação',
            category: 'unique',
            quantity: 1,
            obtained: true,
            notes: 'Corrupted 2 sockets',
          },
          {
            id: 'pi-4',
            economyItemId: 'uncut-skill-20',
            en: 'Uncut Skill Gem (Level 20)',
            pt: 'Gema de Habilidade Bruta (Nível 20)',
            category: 'uncut_gem',
            quantity: 1,
            obtained: false,
          },
        ],
      },
    ]);
  },

  setBuildPlans(plans: BuildPlan[]): void {
    safeWriteJson(KEYS.PLANS, plans);
  },

  getActivePlanId(): string | null {
    try {
      return localStorage.getItem(KEYS.ACTIVE_PLAN);
    } catch {
      return null;
    }
  },

  setActivePlanId(planId: string): void {
    try {
      localStorage.setItem(KEYS.ACTIVE_PLAN, planId);
    } catch {
      // noop
    }
  },

  getCustomProfitBlueprints(): ProfitBlueprint[] {
    return safeReadJson<ProfitBlueprint[]>(KEYS.CUSTOM_PROFIT_BLUEPRINTS, []);
  },

  setCustomProfitBlueprints(blueprints: ProfitBlueprint[]): void {
    safeWriteJson(KEYS.CUSTOM_PROFIT_BLUEPRINTS, blueprints);
  },

  getProfitPriceOverrides(leagueSlug: string): Record<string, number> {
    const all = safeReadJson<Record<string, Record<string, number>>>(
      KEYS.PROFIT_PRICE_OVERRIDES,
      {}
    );
    return all[leagueSlug] ?? {};
  },

  setProfitPriceOverride(
    leagueSlug: string,
    blueprintId: string,
    priceExalted: number | null
  ): Record<string, number> {
    const all = safeReadJson<Record<string, Record<string, number>>>(
      KEYS.PROFIT_PRICE_OVERRIDES,
      {}
    );
    const leagueMap = { ...(all[leagueSlug] ?? {}) };
    if (priceExalted === null || !Number.isFinite(priceExalted) || priceExalted < 0) {
      delete leagueMap[blueprintId];
    } else {
      leagueMap[blueprintId] = priceExalted;
    }
    all[leagueSlug] = leagueMap;
    safeWriteJson(KEYS.PROFIT_PRICE_OVERRIDES, all);
    return leagueMap;
  },

  getProfitBaseOverrides(leagueSlug: string): Record<string, number> {
    const all = safeReadJson<Record<string, Record<string, number>>>(
      KEYS.PROFIT_BASE_OVERRIDES,
      {}
    );
    return all[leagueSlug] ?? {};
  },

  setProfitBaseOverride(
    leagueSlug: string,
    blueprintId: string,
    baseCostExalted: number | null
  ): Record<string, number> {
    const all = safeReadJson<Record<string, Record<string, number>>>(
      KEYS.PROFIT_BASE_OVERRIDES,
      {}
    );
    const leagueMap = { ...(all[leagueSlug] ?? {}) };
    if (baseCostExalted === null || !Number.isFinite(baseCostExalted) || baseCostExalted < 0) {
      delete leagueMap[blueprintId];
    } else {
      leagueMap[blueprintId] = baseCostExalted;
    }
    all[leagueSlug] = leagueMap;
    safeWriteJson(KEYS.PROFIT_BASE_OVERRIDES, all);
    return leagueMap;
  },

  getScanHistory(): ScanHistoryItem[] {
    return safeReadJson<ScanHistoryItem[]>(KEYS.SCAN_HISTORY, []);
  },

  addScanHistoryItem(item: ScanHistoryItem): ScanHistoryItem[] {
    const prev = safeReadJson<ScanHistoryItem[]>(KEYS.SCAN_HISTORY, []);
    const deduped = prev.filter(
      (x) =>
        (item.entryId ? x.entryId !== item.entryId : true) &&
        x.en.toLowerCase() !== item.en.toLowerCase()
    );
    const next = [item, ...deduped].slice(0, 15);
    safeWriteJson(KEYS.SCAN_HISTORY, next);
    return next;
  },

  clearScanHistory(): void {
    safeWriteJson(KEYS.SCAN_HISTORY, []);
  },
};
