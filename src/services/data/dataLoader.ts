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

interface FetchOptions<T> {
  /** Force bypass browser/IDB cache (used on manual Refresh button). */
  forceRefresh?: boolean;
  /** Prefer instant IndexedDB cache hit while silently revalidating in background. */
  staleWhileRevalidate?: boolean;
  /** Optional callback invoked if background revalidation retrieves fresh data. */
  onBackgroundUpdate?: (fresh: T) => void;
  /** Optional callback invoked if background revalidation fails (e.g. offline mode). */
  onBackgroundError?: (err: unknown) => void;
}

async function fetchJsonWithOfflineFallback<T>(
  relativePath: string,
  cacheKey: string,
  options: FetchOptions<T> = {}
): Promise<{ data: T; fromCache: boolean }> {
  const {
    forceRefresh = false,
    staleWhileRevalidate = false,
    onBackgroundUpdate,
    onBackgroundError,
  } = options;
  const url = buildDataUrl(relativePath);

  const fetchNetwork = async (bypassHttpCache: boolean): Promise<T> => {
    const res = await fetch(url, bypassHttpCache ? { cache: 'no-cache' } : undefined);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading ${relativePath}`);
    }
    const data = (await res.json()) as T;
    void writeCachedDataset(cacheKey, data);
    return data;
  };

  // Instant startup path for large static datasets (dictionary, crafting, blueprints, locales):
  // Serve IndexedDB immediately (~15ms) and revalidate silently in the background.
  if (staleWhileRevalidate && !forceRefresh) {
    const cached = await readCachedDataset<T>(cacheKey).catch(() => null);
    if (cached) {
      void fetchNetwork(false)
        .then((fresh) => {
          onBackgroundUpdate?.(fresh);
        })
        .catch((err) => {
          onBackgroundError?.(err);
        });
      return { data: cached, fromCache: false };
    }
  }

  try {
    const data = await fetchNetwork(forceRefresh);
    return { data, fromCache: false };
  } catch (err) {
    const cached = await readCachedDataset<T>(cacheKey);
    if (cached) {
      return { data: cached, fromCache: true };
    }
    throw err;
  }
}

export async function loadMetaData(
  options?: FetchOptions<MetaData>
): Promise<{ data: MetaData; fromCache: boolean }> {
  return fetchJsonWithOfflineFallback<MetaData>('meta.json', 'poe2:meta', {
    staleWhileRevalidate: true,
    ...options,
  });
}

export async function loadDictionaryData(
  options?: FetchOptions<DictionaryDataset>
): Promise<{
  data: DictionaryDataset;
  fromCache: boolean;
}> {
  return fetchJsonWithOfflineFallback<DictionaryDataset>(
    'dictionary-pt-en.json',
    'poe2:dictionary',
    { staleWhileRevalidate: true, ...options }
  );
}

export async function loadLocaleMap(
  lang: GameLanguageCode,
  options?: FetchOptions<LocaleMapDataset>
): Promise<{ data: LocaleMapDataset | null; fromCache: boolean }> {
  if (lang === 'en') {
    return { data: null, fromCache: false };
  }
  try {
    return await fetchJsonWithOfflineFallback<LocaleMapDataset>(
      `locales/${lang}.json`,
      `poe2:locale:${lang}`,
      { staleWhileRevalidate: true, ...options }
    );
  } catch {
    return { data: null, fromCache: false };
  }
}

export async function loadCraftingData(
  options?: FetchOptions<CraftingDataset>
): Promise<{
  data: CraftingDataset;
  fromCache: boolean;
}> {
  return fetchJsonWithOfflineFallback<CraftingDataset>(
    'crafting-mods.json',
    'poe2:crafting',
    { staleWhileRevalidate: true, ...options }
  );
}

export async function loadEconomyData(
  leagueSlug: string,
  options?: FetchOptions<LeagueEconomyData>
): Promise<{
  data: LeagueEconomyData;
  fromCache: boolean;
}> {
  return fetchJsonWithOfflineFallback<LeagueEconomyData>(
    `economy/${leagueSlug}.json`,
    `poe2:economy:${leagueSlug}`,
    { staleWhileRevalidate: true, ...options }
  );
}

export async function loadProfitBlueprints(
  options?: FetchOptions<ProfitBlueprint[]>
): Promise<{
  data: ProfitBlueprint[];
  fromCache: boolean;
}> {
  try {
    return await fetchJsonWithOfflineFallback<ProfitBlueprint[]>(
      'profit-blueprints.json',
      'poe2:profit-blueprints',
      { staleWhileRevalidate: true, ...options }
    );
  } catch {
    return { data: [], fromCache: false };
  }
}

export async function loadProfitPrices(
  leagueSlug: string,
  options?: FetchOptions<LeagueProfitPricesDataset>
): Promise<{
  data: LeagueProfitPricesDataset | null;
  fromCache: boolean;
}> {
  try {
    return await fetchJsonWithOfflineFallback<LeagueProfitPricesDataset>(
      `profit-prices/${leagueSlug}.json`,
      `poe2:profit-prices:${leagueSlug}`,
      { staleWhileRevalidate: true, ...options }
    );
  } catch {
    return { data: null, fromCache: false };
  }
}
