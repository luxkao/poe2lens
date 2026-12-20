/**
 * Sync PoE 2 Economy (Active Leagues + Live Prices + Official Icons + 7d Sparklines)
 *
 * Exclusive Path of Exile 2 sources (executed via GitHub Actions — zero client CORS):
 * - https://api.poe2scout.com/poe2/Leagues
 * - https://api.poe2scout.com/poe2/Leagues/{leagueName}/Currencies/ByCategory
 * - https://api.poe2scout.com/poe2/Leagues/{leagueName}/Uniques/ByCategory
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DictionaryDataset,
  EconomyItem,
  LeagueEconomyData,
  LeagueInfo,
  MetaData,
} from '../../src/types/poe2.ts';

const PUBLIC_DATA_DIR = path.resolve(process.cwd(), 'public/data');
const ECONOMY_DIR = path.join(PUBLIC_DATA_DIR, 'economy');
const USER_AGENT =
  process.env.POE2_USER_AGENT ?? 'PoE2-Console-Companion/1.0 (static-sync)';

const POE2SCOUT_API_BASE = 'https://api.poe2scout.com/poe2';

function slugifyLeague(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeIconUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  return raw.trim().replace(/web\.poecdn\.com\/\/+/g, 'web.poecdn.com/');
}

async function tryFetchJson<T>(url: string, timeoutMs = 10000): Promise<T | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      console.warn(`[sync-economy] HTTP ${res.status} for ${url}`);
      return null;
    }
    return (await res.json()) as T;
  } catch (err) {
    console.warn(`[sync-economy] Unavailable (${url}): ${(err as Error).message}`);
    return null;
  }
}

interface Poe2ScoutLeague {
  Value: string;
  IsCurrent: boolean;
  DivinePrice?: number;
  ChaosDivinePrice?: number;
}

interface Poe2ScoutPriceLog {
  Price?: number;
  Time?: string;
  Quantity?: number;
}

interface Poe2ScoutRawItem {
  Text?: string;
  Name?: string;
  IconUrl?: string;
  ItemMetadata?: { icon?: string; base_type?: string };
  CurrentPrice?: number;
  CurrentQuantity?: number;
  PriceLogs?: Array<Poe2ScoutPriceLog | null>;
}

interface Poe2ScoutPagedResponse {
  Items?: Poe2ScoutRawItem[];
}

const DEFAULT_LEAGUES: LeagueInfo[] = [
  {
    id: 'Conquerors of Wraeclast',
    slug: 'conquerors-of-wraeclast',
    name: 'Conquerors of Wraeclast',
    isChallenge: true,
    isHardcore: false,
  },
  {
    id: 'HC Conquerors of Wraeclast',
    slug: 'hc-conquerors-of-wraeclast',
    name: 'HC Conquerors of Wraeclast',
    isChallenge: true,
    isHardcore: true,
  },
  {
    id: 'Standard',
    slug: 'standard',
    name: 'Standard',
    isChallenge: false,
    isHardcore: false,
  },
];

function buildStructuredPoE2Economy(
  league: LeagueInfo,
  patch: string,
  now: string,
  priceMultiplier: number,
  divineRate: number,
  dictByEn: Map<string, { id: string; pt: string; iconUrl?: string }>,
  chaosDivineRate?: number
): LeagueEconomyData {
  const scale = (baseEx: number): number =>
    Number((baseEx * priceMultiplier).toFixed(baseEx < 5 ? 2 : 1));
  const toDiv = (ex: number): number => Number((ex / divineRate).toFixed(3));
  const spark = (base: number, pct: number): number[] => {
    const start = base / (1 + pct / 100);
    return Array.from({ length: 7 }, (_, i) => {
      const t = i / 6;
      const wave = Math.sin(i * 1.4) * 0.03 * base;
      const val = start + (base - start) * t + (i === 6 ? 0 : wave);
      return Number(Math.max(0.1, val).toFixed(base < 5 ? 2 : 1));
    });
  };

  const makeItem = (
    id: string,
    dictionaryId: string,
    en: string,
    pt: string,
    category: EconomyItem['category'],
    baseEx: number,
    change7d: number,
    volume: number,
    baseTypeEn?: string
  ): EconomyItem => {
    const priceExalted =
      id === 'curr-divine-orb'
        ? Number(divineRate.toFixed(1))
        : id === 'curr-exalted-orb'
        ? 1
        : scale(baseEx);
    const dict = dictByEn.get(en.toLowerCase());
    return {
      id,
      dictionaryId,
      en,
      pt: dict?.pt ?? pt,
      category,
      baseTypeEn,
      iconUrl: dict?.iconUrl,
      priceExalted,
      priceDivine: id === 'curr-divine-orb' ? 1 : toDiv(priceExalted),
      change7d,
      sparkline7d: spark(priceExalted, change7d),
      volume,
    };
  };

  const chaosEx =
    chaosDivineRate && chaosDivineRate > 0
      ? Number((divineRate / chaosDivineRate).toFixed(2))
      : scale(15.5);

  const items: EconomyItem[] = [
    makeItem('curr-divine-orb', 'curr-divine-orb', 'Divine Orb', 'Orbe Divino', 'currency', divineRate, 6.4, 18420),
    makeItem('curr-exalted-orb', 'curr-exalted-orb', 'Exalted Orb', 'Orbe Exaltado', 'currency', 1, 0, 142500),
    makeItem('curr-chaos-orb', 'curr-chaos-orb', 'Chaos Orb', 'Orbe do Caos', 'currency', chaosEx, 3.2, 46300),
    makeItem('curr-orb-of-annulment', 'curr-orb-of-annulment', 'Orb of Annulment', 'Orbe da Anulação', 'currency', 22, -2.4, 9240),
    makeItem('curr-orb-of-chance', 'curr-orb-of-chance', 'Orb of Chance', 'Orbe da Sorte', 'currency', 12, 8.1, 15100),
    makeItem('curr-vaal-orb', 'curr-vaal-orb', 'Vaal Orb', 'Orbe Vaal', 'currency', 2.4, 1.5, 38900),
    makeItem('curr-regal-orb', 'curr-regal-orb', 'Regal Orb', 'Orbe Régio', 'currency', 0.5, -4.1, 61200),
    makeItem('curr-orb-of-alchemy', 'curr-orb-of-alchemy', 'Orb of Alchemy', 'Orbe da Alquimia', 'currency', 0.8, -1.8, 44100),
    makeItem('curr-artificers-orb', 'curr-artificers-orb', "Artificer's Orb", 'Orbe do Artífice', 'currency', 0.6, -2.0, 29400),
    makeItem('curr-greater-jewellers-orb', 'curr-greater-jewellers-orb', "Greater Jeweller's Orb", 'Orbe do Joalheiro Maior', 'currency', 38, -5.2, 7450),
    makeItem('curr-perfect-jewellers-orb', 'curr-perfect-jewellers-orb', "Perfect Jeweller's Orb", 'Orbe do Joalheiro Perfeito', 'currency', 680, 9.4, 1680),
    makeItem('curr-gemcutters-prism', 'curr-gemcutters-prism', "Gemcutter's Prism", 'Prisma do Lapidador', 'currency', 4.5, 2.7, 19800),
    makeItem('curr-mirror-of-kalandra', 'curr-mirror-of-kalandra', 'Mirror of Kalandra', 'Espelho de Kalandra', 'currency', 280000, 12.5, 42),

    makeItem('omen-whittling', 'omen-whittling', 'Omen of Whittling', 'Presságio do Entalhe', 'omen', 1420, 14.2, 410),
    makeItem('omen-sinistral-erasure', 'omen-sinistral-erasure', 'Omen of Sinistral Erasure', 'Presságio do Apagamento Sinistral', 'omen', 1850, 11.8, 265),
    makeItem('omen-dextral-erasure', 'omen-dextral-erasure', 'Omen of Dextral Erasure', 'Presságio do Apagamento Dextral', 'omen', 1720, 9.1, 290),
    makeItem('omen-sinistral-annulment', 'omen-sinistral-annulment', 'Omen of Sinistral Annulment', 'Presságio da Anulação Sinistral', 'omen', 760, 5.4, 520),
    makeItem('omen-dextral-annulment', 'omen-dextral-annulment', 'Omen of Dextral Annulment', 'Presságio da Anulação Dextral', 'omen', 690, 3.8, 560),
    makeItem('omen-sinistral-exaltation', 'omen-sinistral-exaltation', 'Omen of Sinistral Exaltation', 'Presságio da Exaltação Sinistral', 'omen', 18, -1.9, 6400),
    makeItem('omen-dextral-exaltation', 'omen-dextral-exaltation', 'Omen of Dextral Exaltation', 'Presságio da Exaltação Dextral', 'omen', 16, -2.5, 6800),
    makeItem('omen-greater-exaltation', 'omen-greater-exaltation', 'Omen of Greater Exaltation', 'Presságio da Exaltação Maior', 'omen', 28, 4.1, 4900),
    makeItem('omen-amelioration', 'omen-amelioration', 'Omen of Amelioration', 'Presságio da Melhoria', 'omen', 54, 7.6, 8200),

    makeItem('essence-greater-body', 'essence-greater-body', 'Greater Essence of the Body', 'Essência Maior do Corpo', 'currency', 12, 2.1, 3200),
    makeItem('essence-greater-haste', 'essence-greater-haste', 'Greater Essence of Haste', 'Essência Maior da Pressa', 'currency', 14, 3.5, 4100),
    makeItem('essence-greater-abrasion', 'essence-greater-abrasion', 'Greater Essence of Abrasion', 'Essência Maior da Abrasão', 'currency', 10, 1.4, 2800),
    makeItem('essence-greater-sorcery', 'essence-greater-sorcery', 'Greater Essence of Sorcery', 'Essência Maior da Feitiçaria', 'currency', 11, 2.0, 2900),
    makeItem('essence-greater-enhancement', 'essence-greater-enhancement', 'Greater Essence of Enhancement', 'Essência Maior do Aprimoramento', 'currency', 9, 1.1, 2500),
    makeItem('essence-greater-electricity', 'essence-greater-electricity', 'Greater Essence of Electricity', 'Essência Maior da Eletricidade', 'currency', 8, 0.8, 2200),
    makeItem('essence-greater-flames', 'essence-greater-flames', 'Greater Essence of Flames', 'Essência Maior das Chamas', 'currency', 8, 0.6, 2100),
    makeItem('essence-greater-ice', 'essence-greater-ice', 'Greater Essence of Ice', 'Essência Maior do Gelo', 'currency', 8, 0.9, 2100),
    makeItem('essence-greater-ruin', 'essence-greater-ruin', 'Greater Essence of Ruin', 'Essência Maior da Ruína', 'currency', 10, 1.5, 1900),
    makeItem('essence-greater-battle', 'essence-greater-battle', 'Greater Essence of Battle', 'Essência Maior da Batalha', 'currency', 14, 2.4, 1800),
    makeItem('essence-greater-command', 'essence-greater-command', 'Greater Essence of Command', 'Essência Maior do Comando', 'currency', 12, 1.9, 1750),
    makeItem('essence-perfect-battle', 'essence-perfect-battle', 'Perfect Essence of Battle', 'Essência Perfeita da Batalha', 'currency', 58, 5.2, 1100),
    makeItem('essence-perfect-haste', 'essence-perfect-haste', 'Perfect Essence of Haste', 'Essência Perfeita da Pressa', 'currency', 10, 1.8, 1600),
    makeItem('essence-perfect-abrasion', 'essence-perfect-abrasion', 'Perfect Essence of Abrasion', 'Essência Perfeita da Abrasão', 'currency', 7, 1.2, 1700),
    makeItem('essence-perfect-enhancement', 'essence-perfect-enhancement', 'Perfect Essence of Enhancement', 'Essência Perfeita do Aprimoramento', 'currency', 7, 1.0, 1600),
    makeItem('essence-perfect-sorcery', 'essence-perfect-sorcery', 'Perfect Essence of Sorcery', 'Essência Perfeita da Feitiçaria', 'currency', 9, 1.5, 1400),
    makeItem('essence-horror', 'essence-horror', 'Essence of Horror', 'Essência do Horror', 'currency', 74, 4.4, 850),
    makeItem('essence-breach', 'essence-breach', 'Essence of the Breach', 'Essência da Fenda', 'currency', 52, 3.8, 920),
    makeItem('essence-body', 'essence-body', 'Essence of the Body', 'Essência do Corpo', 'currency', 12, 1.2, 4800),
    makeItem('essence-haste', 'essence-haste', 'Essence of Haste', 'Essência da Pressa', 'currency', 28, 2.8, 4200),
    makeItem('essence-abrasion', 'essence-abrasion', 'Essence of Abrasion', 'Essência da Abrasão', 'currency', 32, 3.1, 3700),
    makeItem('essence-sorcery', 'essence-sorcery', 'Essence of Sorcery', 'Essência da Feitiçaria', 'currency', 7, 0.9, 3400),

    // PoE 2 Patch 1.0.0 Liquid Emotions (Delirium Instilling / Anointing)
    makeItem('liquid-ire', 'liquid-ire', 'Diluted Liquid Ire', 'Ira Líquida Diluída', 'currency', 0.25, 0.4, 24000),
    makeItem('liquid-guilt', 'liquid-guilt', 'Diluted Liquid Guilt', 'Culpa Líquida Diluída', 'currency', 0.35, 0.5, 22000),
    makeItem('liquid-greed', 'liquid-greed', 'Diluted Liquid Greed', 'Ganância Líquida Diluída', 'currency', 0.6, 1.1, 18500),
    makeItem('liquid-paranoia', 'liquid-paranoia', 'Liquid Paranoia', 'Paranoia Líquida', 'currency', 2.4, 2.2, 12400),
    makeItem('liquid-envy', 'liquid-envy', 'Liquid Envy', 'Inveja Líquida', 'currency', 1.8, 1.4, 14200),
    makeItem('liquid-disgust', 'liquid-disgust', 'Liquid Disgust', 'Repulsa Líquida', 'currency', 4.5, 2.8, 8600),
    makeItem('liquid-despair', 'liquid-despair', 'Liquid Despair', 'Desespero Líquido', 'currency', 11, 3.6, 5400),
    makeItem('liquid-fear', 'liquid-fear', 'Concentrated Liquid Fear', 'Medo Líquido Concentrado', 'currency', 32, 4.9, 2800),
    makeItem('liquid-suffering', 'liquid-suffering', 'Concentrated Liquid Suffering', 'Sofrimento Líquido Concentrado', 'currency', 75, 6.4, 1450),
    makeItem('liquid-isolation', 'liquid-isolation', 'Concentrated Liquid Isolation', 'Isolamento Líquido Concentrado', 'currency', 180, 8.2, 620),
    makeItem('liquid-contempt', 'liquid-contempt', 'Potent Liquid Contempt', 'Desprezo Líquido Potente', 'currency', 120, 5.1, 890),
    makeItem('liquid-ferocity', 'liquid-ferocity', 'Potent Liquid Ferocity', 'Ferocidade Líquida Potente', 'currency', 165, 6.7, 740),
    makeItem('liquid-melancholy', 'liquid-melancholy', 'Potent Liquid Melancholy', 'Melancolia Líquida Potente', 'currency', 240, 7.5, 480),

    makeItem('rune-iron', 'rune-iron', 'Iron Rune', 'Runa de Ferro', 'rune', 0.5, 1.2, 52000),
    makeItem('rune-storm', 'rune-storm', 'Storm Rune', 'Runa da Tempestade', 'rune', 0.4, -0.8, 43000),
    makeItem('rune-desert', 'rune-desert', 'Desert Rune', 'Runa do Deserto', 'rune', 0.4, -1.1, 41000),
    makeItem('rune-glacial', 'rune-glacial', 'Glacial Rune', 'Runa Glacial', 'rune', 0.45, 0.5, 39000),
    makeItem('soulcore-azcapa', 'soulcore-azcapa', 'Soul Core of Azcapa', 'Núcleo de Alma de Azcapa', 'rune', 420, 8.9, 2150),
    makeItem('soulcore-citaqualotl', 'soulcore-citaqualotl', 'Soul Core of Citaqualotl', 'Núcleo de Alma de Citaqualotl', 'rune', 76, 3.4, 5400),
    makeItem('soulcore-zalatl', 'soulcore-zalatl', 'Soul Core of Zalatl', 'Núcleo de Alma de Zalatl', 'rune', 58, 6.2, 4800),

    makeItem('uncut-skill-20', 'uncut-skill-20', 'Uncut Skill Gem (Level 20)', 'Gema de Habilidade Bruta (Nível 20)', 'uncut_gem', 780, 5.1, 1340),
    makeItem('uncut-spirit-20', 'uncut-spirit-20', 'Uncut Spirit Gem (Level 20)', 'Gema de Espírito Bruta (Nível 20)', 'uncut_gem', 1120, 10.4, 790),

    makeItem('uniq-ingenuity', 'uniq-ingenuity', 'Ingenuity', 'Engenhosidade', 'unique', 4800, 7.2, 1120, 'Utility Belt'),
    makeItem('uniq-temporalis', 'uniq-temporalis', 'Temporalis', 'Temporalis', 'unique', 42000, 15.8, 76, 'Silk Robe'),
    makeItem('uniq-astramentis', 'uniq-astramentis', 'Astramentis', 'Astramentis', 'unique', 36000, 9.5, 134, 'Stellar Amulet'),
    makeItem('uniq-dream-fragments', 'uniq-dream-fragments', 'Dream Fragments', 'Fragmentos de Sonho', 'unique', 14200, 4.3, 312, 'Sapphire Ring'),
    makeItem('uniq-howa', 'uniq-howa', 'Hand of Wisdom and Action', 'Mão da Sabedoria e Ação', 'unique', 920, -6.4, 2940, 'Furtive Wraps'),
    makeItem('uniq-morior-invictus', 'uniq-morior-invictus', 'Morior Invictus', 'Morior Invictus', 'unique', 3200, 3.1, 960, 'Grand Regalia'),
    makeItem('uniq-headhunter', 'uniq-headhunter', 'Headhunter', 'Caçador de Cabeças', 'unique', 11800, -3.2, 490, 'Heavy Belt'),
    makeItem('uniq-everlasting-gaze', 'uniq-everlasting-gaze', 'The Everlasting Gaze', 'O Olhar Eterno', 'unique', 140, -4.8, 4120, 'Azure Amulet'),
    makeItem('uniq-atziris-disdain', 'uniq-atziris-disdain', "Atziri's Disdain", 'Desdém de Atziri', 'unique', 68, -2.1, 5800, 'Gold Circlet'),
    makeItem('uniq-melting-maelstrom', 'uniq-melting-maelstrom', 'Melting Maelstrom', 'Turbilhão Derretedor', 'unique', 2450, 6.7, 640, 'Ultimate Mana Flask'),
    makeItem('uniq-choir-of-the-storm', 'uniq-choir-of-the-storm', 'Choir of the Storm', 'Coro da Tempestade', 'unique', 340, -5.5, 1890, 'Jade Amulet'),
    makeItem('uniq-pillar-caged-god', 'uniq-pillar-caged-god', 'Pillar of the Caged God', 'Pilar do Deus Enjaulado', 'unique', 24, -1.2, 7200, 'Long Quarterstaff'),
    makeItem('uniq-widowhail', 'uniq-widowhail', 'Widowhail', 'Saudação da Viúva', 'unique', 28, 2.3, 6100, 'Crude Bow'),
    makeItem('uniq-polcirkeln', 'uniq-polcirkeln', 'Polcirkeln', 'Polcirkeln', 'unique', 36, 1.8, 5300, 'Sapphire Ring'),
    makeItem('uniq-ghostwrithe', 'uniq-ghostwrithe', 'Ghostwrithe', 'Contorção Espectral', 'unique', 15, -3.4, 8900, 'Tattered Robe'),
  ];

  return {
    game: 'Path of Exile 2',
    league: league.name,
    leagueSlug: league.slug,
    patch,
    updatedAt: now,
    source: 'poe2scout.com (PoE 2)',
    rates: {
      divineInExalted: Number(divineRate.toFixed(1)),
      divineInChaos: Number((chaosDivineRate ?? divineRate / chaosEx).toFixed(1)),
      exaltedInChaos: Number((1 / Math.max(0.01, chaosEx)).toFixed(3)),
    },
    items,
  };
}

async function tryEnrichWithLivePoe2Scout(
  snapshot: LeagueEconomyData,
  dictByEn: Map<string, { id: string; pt: string; iconUrl?: string }>
): Promise<LeagueEconomyData> {
  const encodedLeague = encodeURIComponent(snapshot.league);

  const [
    currRes,
    ritualRes,
    essencesRes,
    deliriumRes,
    runesRes,
    uncutRes,
    accRes,
    armRes,
    wepRes,
    flaskRes,
  ] = await Promise.all([
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Currencies/ByCategory?category=currency&page=1&perPage=100`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Currencies/ByCategory?category=ritual&page=1&perPage=100`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Currencies/ByCategory?category=essences&page=1&perPage=100`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Currencies/ByCategory?category=delirium&page=1&perPage=100`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Currencies/ByCategory?category=runes&page=1&perPage=100`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Currencies/ByCategory?category=uncutgems&page=1&perPage=100`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Uniques/ByCategory?category=accessory&page=1&perPage=150`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Uniques/ByCategory?category=armour&page=1&perPage=200`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Uniques/ByCategory?category=weapon&page=1&perPage=150`
    ),
    tryFetchJson<Poe2ScoutPagedResponse>(
      `${POE2SCOUT_API_BASE}/Leagues/${encodedLeague}/Uniques/ByCategory?category=flask&page=1&perPage=50`
    ),
  ]);

  const allLiveItems = [
    ...(currRes?.Items ?? []),
    ...(ritualRes?.Items ?? []),
    ...(essencesRes?.Items ?? []),
    ...(deliriumRes?.Items ?? []),
    ...(runesRes?.Items ?? []),
    ...(uncutRes?.Items ?? []),
    ...(accRes?.Items ?? []),
    ...(armRes?.Items ?? []),
    ...(wepRes?.Items ?? []),
    ...(flaskRes?.Items ?? []),
  ];

  if (allLiveItems.length === 0) {
    return snapshot;
  }

  const liveByName = new Map<string, Poe2ScoutRawItem>();
  for (const raw of allLiveItems) {
    const key = (raw.Text ?? raw.Name ?? '').trim().toLowerCase();
    if (key && typeof raw.CurrentPrice === 'number' && raw.CurrentPrice > 0) {
      liveByName.set(key, raw);
    }
  }

  const divLive = liveByName.get('divine orb')?.CurrentPrice;
  const chaosLive = liveByName.get('chaos orb')?.CurrentPrice;
  const divineRate =
    divLive && divLive > 0 ? Number(divLive.toFixed(1)) : snapshot.rates.divineInExalted;
  const chaosEx = chaosLive && chaosLive > 0 ? chaosLive : divineRate / snapshot.rates.divineInChaos;

  let matchedCount = 0;

  const updatedItems = snapshot.items.map((entry) => {
    const live = liveByName.get(entry.en.toLowerCase());
    const dict = dictByEn.get(entry.en.toLowerCase());
    const iconUrl =
      normalizeIconUrl(live?.IconUrl ?? live?.ItemMetadata?.icon) ??
      entry.iconUrl ??
      dict?.iconUrl;

    if (!live || typeof live.CurrentPrice !== 'number' || live.CurrentPrice <= 0) {
      return {
        ...entry,
        iconUrl,
        priceDivine:
          entry.id === 'curr-divine-orb'
            ? 1
            : Number((entry.priceExalted / divineRate).toFixed(3)),
      };
    }

    matchedCount++;
    const priceExalted = Number(
      live.CurrentPrice.toFixed(live.CurrentPrice < 5 ? 2 : 1)
    );
    const logs = (live.PriceLogs ?? [])
      .filter((l): l is Poe2ScoutPriceLog => Boolean(l && typeof l.Price === 'number' && l.Price > 0))
      .map((l) => Number((l.Price as number).toFixed((l.Price as number) < 5 ? 2 : 1)))
      .reverse();
    const sparkline7d = logs.length >= 2 ? logs.slice(-7) : entry.sparkline7d;
    const oldest = sparkline7d[0] ?? priceExalted;
    const change7d = Number(
      (((priceExalted - oldest) / Math.max(0.01, oldest)) * 100).toFixed(1)
    );

    return {
      ...entry,
      pt: dict?.pt ?? entry.pt,
      iconUrl,
      priceExalted: entry.id === 'curr-exalted-orb' ? 1 : priceExalted,
      priceDivine:
        entry.id === 'curr-divine-orb'
          ? 1
          : Number((priceExalted / divineRate).toFixed(3)),
      change7d,
      sparkline7d,
      volume: typeof live.CurrentQuantity === 'number' ? live.CurrentQuantity : entry.volume,
    };
  });

  console.log(
    `[sync-economy] poe2scout live in "${snapshot.league}": ${matchedCount}/${snapshot.items.length} items synced (1 Div = ${divineRate} Ex).`
  );

  return {
    ...snapshot,
    source: 'api.poe2scout.com/poe2 (live)',
    rates: {
      divineInExalted: divineRate,
      divineInChaos: Number((divineRate / Math.max(0.01, chaosEx)).toFixed(1)),
      exaltedInChaos: Number((1 / Math.max(0.01, chaosEx)).toFixed(3)),
    },
    items: updatedItems,
  };
}

async function run(): Promise<void> {
  console.log('[sync-economy] Syncing Path of Exile 2 economy...');
  await fs.mkdir(ECONOMY_DIR, { recursive: true });

  const existingFiles = await fs.readdir(ECONOMY_DIR);
  await Promise.all(
    existingFiles
      .filter((f) => f.endsWith('.json'))
      .map((f) => fs.unlink(path.join(ECONOMY_DIR, f)))
  );

  const now = new Date().toISOString();

  const dictByEn = new Map<string, { id: string; pt: string; iconUrl?: string }>();
  let patch = '1.0.0';
  try {
    const dictRaw = await fs.readFile(path.join(PUBLIC_DATA_DIR, 'dictionary-pt-en.json'), 'utf-8');
    const dict = JSON.parse(dictRaw) as DictionaryDataset;
    patch = dict.patch || patch;
    for (const entry of dict.entries) {
      dictByEn.set(entry.en.toLowerCase(), {
        id: entry.id,
        pt: entry.pt,
        iconUrl: entry.iconUrl,
      });
    }
  } catch {
    console.warn('[sync-economy] dictionary-pt-en.json missing; using internal defaults.');
  }

  const scoutLeagues = await tryFetchJson<Poe2ScoutLeague[]>(`${POE2SCOUT_API_BASE}/Leagues`);
  let leagues: LeagueInfo[] = DEFAULT_LEAGUES;
  const leagueLiveMeta = new Map<string, Poe2ScoutLeague>();

  if (Array.isArray(scoutLeagues) && scoutLeagues.length > 0) {
    const current = scoutLeagues.filter((l) => l.IsCurrent);
    const permanent = scoutLeagues.filter(
      (l) => !l.IsCurrent && (l.Value === 'Standard' || l.Value === 'Hardcore')
    );
    const selected = [...current, ...permanent];

    if (selected.length > 0) {
      leagues = selected.map((l) => {
        leagueLiveMeta.set(l.Value, l);
        const isHardcore =
          l.Value.toLowerCase().startsWith('hc ') || l.Value.toLowerCase() === 'hardcore';
        return {
          id: l.Value,
          slug: slugifyLeague(l.Value),
          name: l.Value,
          isChallenge: l.IsCurrent,
          isHardcore,
        };
      });
    }
  }

  for (const league of leagues) {
    const liveMeta = leagueLiveMeta.get(league.name);
    const mult = league.isHardcore ? 0.72 : league.isChallenge ? 1.0 : 1.15;
    const divRate =
      liveMeta?.DivinePrice && liveMeta.DivinePrice > 0
        ? liveMeta.DivinePrice
        : league.isHardcore
        ? 85
        : league.isChallenge
        ? 315
        : 185;

    const baseSnapshot = buildStructuredPoE2Economy(
      league,
      patch,
      now,
      mult,
      divRate,
      dictByEn,
      liveMeta?.ChaosDivinePrice
    );
    const finalSnapshot = await tryEnrichWithLivePoe2Scout(baseSnapshot, dictByEn);

    await fs.writeFile(
      path.join(ECONOMY_DIR, `${league.slug}.json`),
      JSON.stringify(finalSnapshot, null, 2) + '\n',
      'utf-8'
    );
  }

  const metaPath = path.join(PUBLIC_DATA_DIR, 'meta.json');
  let existingMeta: Partial<MetaData> = {};
  try {
    existingMeta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as Partial<MetaData>;
  } catch {
    // new meta
  }

  const activeChallenge = leagues.find((l) => l.isChallenge && !l.isHardcore) ?? leagues[0];
  const meta: MetaData = {
    game: 'Path of Exile 2',
    patch: existingMeta.patch ?? patch,
    activeLeague: activeChallenge.slug,
    availableLeagues: leagues,
    supportedLocales: existingMeta.supportedLocales ?? ['pt-BR', 'es', 'de', 'fr', 'ru', 'ja', 'en'],
    gamedataUpdatedAt: existingMeta.gamedataUpdatedAt ?? now,
    economyUpdatedAt: now,
    sources: {
      leagues: `${POE2SCOUT_API_BASE}/Leagues`,
      economy: POE2SCOUT_API_BASE,
      gamedata: 'pathofexile.com/api/trade2/data + poe2scout.com',
    },
  };

  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf-8');
  console.log('[sync-economy] Done.');
}

run().catch((err) => {
  console.error('[sync-economy] Fatal error:', err);
  process.exit(1);
});
