import type {
  LeagueProfitPricesDataset,
  ProfitBlueprint,
} from '../../features/profit/types';
import type {
  CraftingDataset,
  DictionaryDataset,
  GameLanguageCode,
  LeagueEconomyData,
  LocaleMapDataset,
  MetaData,
} from '../../types/poe2';
import { readCachedDataset, writeCachedDataset } from '../storage/localStore';

function buildDataUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const cleanRel = relativePath.replace(/^\/+/, '');
  return `${normalizedBase}data/${cleanRel}`;
}

async function fetchJsonWithOfflineFallback<T>(
  relativePath: string,
  cacheKey: string
): Promise<{ data: T; fromCache: boolean }> {
  const url = buildDataUrl(relativePath);
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading ${relativePath}`);
    }
    const data = (await res.json()) as T;
    void writeCachedDataset(cacheKey, data);
    return { data, fromCache: false };
  } catch (err) {
    const cached = await readCachedDataset<T>(cacheKey);
    if (cached) {
      return { data: cached, fromCache: true };
    }
    throw err;
  }
}

export async function loadMetaData(): Promise<{ data: MetaData; fromCache: boolean }> {
  return fetchJsonWithOfflineFallback<MetaData>('meta.json', 'poe2:meta');
}

export async function loadDictionaryData(): Promise<{
  data: DictionaryDataset;
  fromCache: boolean;
}> {
  return fetchJsonWithOfflineFallback<DictionaryDataset>(
    'dictionary-pt-en.json',
    'poe2:dictionary'
  );
}

export async function loadLocaleMap(
  lang: GameLanguageCode
): Promise<{ data: LocaleMapDataset | null; fromCache: boolean }> {
  if (lang === 'en') {
    return { data: null, fromCache: false };
  }
  try {
    return await fetchJsonWithOfflineFallback<LocaleMapDataset>(
      `locales/${lang}.json`,
      `poe2:locale:${lang}`
    );
  } catch {
    return { data: null, fromCache: false };
  }
}

export async function loadCraftingData(): Promise<{
  data: CraftingDataset;
  fromCache: boolean;
}> {
  return fetchJsonWithOfflineFallback<CraftingDataset>(
    'crafting-mods.json',
    'poe2:crafting'
  );
}

export async function loadEconomyData(leagueSlug: string): Promise<{
  data: LeagueEconomyData;
  fromCache: boolean;
}> {
  return fetchJsonWithOfflineFallback<LeagueEconomyData>(
    `economy/${leagueSlug}.json`,
    `poe2:economy:${leagueSlug}`
  );
}

export async function loadProfitBlueprints(): Promise<{
  data: ProfitBlueprint[];
  fromCache: boolean;
}> {
  try {
    return await fetchJsonWithOfflineFallback<ProfitBlueprint[]>(
      'profit-blueprints.json',
      'poe2:profit-blueprints'
    );
  } catch {
    return { data: [], fromCache: false };
  }
}

export async function loadProfitPrices(leagueSlug: string): Promise<{
  data: LeagueProfitPricesDataset | null;
  fromCache: boolean;
}> {
  try {
    return await fetchJsonWithOfflineFallback<LeagueProfitPricesDataset>(
      `profit-prices/${leagueSlug}.json`,
      `poe2:profit-prices:${leagueSlug}`
    );
  } catch {
    return { data: null, fromCache: false };
  }
}
