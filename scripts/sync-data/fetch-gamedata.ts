/**
 * Sync PoE 2 Game Data (Exact Multi-Language → EN Dictionary + Official Icons + Crafting Mods)
 *
 * Exclusive Path of Exile 2 sources with 100% EXACT cross-language alignment (zero index drift):
 * 1. Exiled-Exchange-2 PoE 2 data (refName ↔ localized name + official web.poecdn.com icons):
 *      https://raw.githubusercontent.com/Kvan7/Exiled-Exchange-2/master/renderer/public/data/{lang}/items.ndjson
 *      https://raw.githubusercontent.com/Kvan7/Exiled-Exchange-2/master/renderer/public/data/{lang}/stats.ndjson
 * 2. Official GGG Trade2 Static Assets (stable `id` across all languages):
 *      https://{host}/api/trade2/data/static
 * 3. Official GGG Trade2 Passive Notables (stable numeric passive hash `stat_2954116742|<hash>`):
 *      https://{host}/api/trade2/data/stats
 * 4. poe2scout Official Unique & Currency Icons:
 *      https://api.poe2scout.com/poe2
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CraftingDataset,
  CraftingItemClass,
  CraftingModGroup,
  CraftingSpecialModifier,
  DictionaryCategory,
  DictionaryDataset,
  DictionaryEntry,
  GameLanguageCode,
  LocaleMapDataset,
  MetaData,
} from '../../src/types/poe2.ts';

const PUBLIC_DATA_DIR = path.resolve(process.cwd(), 'public/data');
const LOCALES_DIR = path.join(PUBLIC_DATA_DIR, 'locales');
const USER_AGENT =
  process.env.POE2_USER_AGENT ?? 'PoE2-Console-Companion/1.0 (static-sync)';
const PATCH_VERSION = process.env.POE2_PATCH_OVERRIDE || '1.0.0';

const POE2_CDN = 'https://web.poecdn.com';
const POE2SCOUT_API_BASE = 'https://api.poe2scout.com/poe2';
const POE2WIKI_API = 'https://www.poe2wiki.net/w/api.php';
const EE2_RAW_BASE =
  'https://raw.githubusercontent.com/Kvan7/Exiled-Exchange-2/master/renderer/public/data';

const LOCALE_CONFIG: Array<{
  lang: Exclude<GameLanguageCode, 'en'>;
  ee2Dir: string;
  gggHost: string;
  allocPrefixRegex: RegExp;
  allocSuffixRegex?: RegExp;
}> = [
  {
    lang: 'pt-BR',
    ee2Dir: 'pt',
    gggHost: 'https://br.pathofexile.com',
    allocPrefixRegex: /^(Atribui|Aloca)\s+/i,
  },
  {
    lang: 'es',
    ee2Dir: 'es',
    gggHost: 'https://es.pathofexile.com',
    allocPrefixRegex: /^Asigna\s+/i,
  },
  {
    lang: 'de',
    ee2Dir: 'de',
    gggHost: 'https://de.pathofexile.com',
    allocPrefixRegex: /^Weist\s+/i,
    allocSuffixRegex: /\s+zu$/i,
  },
  {
    lang: 'fr',
    ee2Dir: 'fr',
    gggHost: 'https://fr.pathofexile.com',
    allocPrefixRegex: /^Alloue\s+/i,
  },
  {
    lang: 'ru',
    ee2Dir: 'ru',
    gggHost: 'https://ru.pathofexile.com',
    allocPrefixRegex: /^(Дарует|Присваивает)\s+/i,
  },
  {
    lang: 'ja',
    ee2Dir: 'ja',
    gggHost: 'https://jp.pathofexile.com',
    allocPrefixRegex: /^$/,
    allocSuffixRegex: /を割り当てる$/,
  },
];

function normalizeIconUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '%NOT_FOUND%') return undefined;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed.replace(/web\.poecdn\.com\/\/+/g, 'web.poecdn.com/');
  }
  const cleanPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${POE2_CDN}${cleanPath}`;
}

async function tryFetchText(url: string, timeoutMs = 14000): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      console.warn(`[sync-gamedata] HTTP ${res.status} for ${url}`);
      return null;
    }
    return await res.text();
  } catch (err) {
    console.warn(`[sync-gamedata] Failed ${url}: ${(err as Error).message}`);
    return null;
  }
}

async function tryFetchJson<T>(url: string, timeoutMs = 14000): Promise<T | null> {
  const txt = await tryFetchText(url, timeoutMs);
  if (!txt) return null;
  try {
    return JSON.parse(txt) as T;
  } catch {
    return null;
  }
}

interface Ee2ItemRow {
  name: string;
  refName: string;
  namespace: 'UNIQUE' | 'GEM' | 'ITEM' | 'CAPTURED_BEAST' | 'DIVINATION_CARD';
  icon?: string;
  unique?: { base?: string };
  craftable?: { category?: string };
}

interface Ee2StatRow {
  ref?: string;
  matchers?: Array<{ string?: string }>;
}

interface Trade2StaticResponse {
  result?: Array<{
    id: string;
    entries: Array<{ id: string; text: string; image?: string }>;
  }>;
}

interface Trade2StatsResponse {
  result?: Array<{
    entries: Array<{ id: string; text: string }>;
  }>;
}

interface Poe2ScoutItemIcon {
  Text?: string;
  Name?: string;
  IconUrl?: string;
  ItemMetadata?: { icon?: string; base_type?: string };
}

function slugifyId(prefix: string, name: string): string {
  return `${prefix}-${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')}`;
}

const CURATED_DICTIONARY: DictionaryEntry[] = [
  // === CURRENCIES (ORBS) — POE 2 ONLY ===
  {
    id: 'curr-divine-orb',
    en: 'Divine Orb',
    pt: 'Orbe Divino',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Randomises the numeric values of explicit modifiers on an item.',
    tags: ['currency', 'high-tier', 'trade'],
  },
  {
    id: 'curr-exalted-orb',
    en: 'Exalted Orb',
    pt: 'Orbe Exaltado',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Augments a Rare item with a new random modifier. Primary PoE 2 trade currency.',
    tags: ['currency', 'crafting', 'trade'],
  },
  {
    id: 'curr-chaos-orb',
    en: 'Chaos Orb',
    pt: 'Orbe do Caos',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Removes a random modifier from a Rare item and adds a new random modifier.',
    tags: ['currency', 'crafting'],
  },
  {
    id: 'curr-orb-of-annulment',
    en: 'Orb of Annulment',
    pt: 'Orbe da Anulação',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Removes a random modifier from a Magic or Rare item.',
    tags: ['currency', 'crafting'],
  },
  {
    id: 'curr-orb-of-alchemy',
    en: 'Orb of Alchemy',
    pt: 'Orbe da Alquimia',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Upgrades a Normal item directly to a Rare item with 4 modifiers.',
    tags: ['currency', 'crafting'],
  },
  {
    id: 'curr-regal-orb',
    en: 'Regal Orb',
    pt: 'Orbe Régio',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Upgrades a Magic item to a Rare item, keeping current modifiers and adding one new.',
    tags: ['currency', 'crafting'],
  },
  {
    id: 'curr-orb-of-chance',
    en: 'Orb of Chance',
    pt: 'Orbe da Sorte',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Unpredictably upgrades a Normal item into a Unique or destroys it.',
    tags: ['currency', 'gamble'],
  },
  {
    id: 'curr-vaal-orb',
    en: 'Vaal Orb',
    pt: 'Orbe Vaal',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Corrupts an item unpredictably (enchantment, extra socket, or modifier reroll).',
    tags: ['currency', 'corruption'],
  },
  {
    id: 'curr-mirror-of-kalandra',
    en: 'Mirror of Kalandra',
    pt: 'Espelho de Kalandra',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Creates an exact mirrored copy of an equippable non-Unique item.',
    tags: ['currency', 'mirror-tier'],
  },
  {
    id: 'curr-artificers-orb',
    en: "Artificer's Orb",
    pt: 'Orbe do Artífice',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Adds a Rune / Soul Core socket to a Martial Weapon or Armour.',
    tags: ['currency', 'socket'],
  },
  {
    id: 'curr-lesser-jewellers-orb',
    en: "Lesser Jeweller's Orb",
    pt: 'Orbe do Joalheiro Menor',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Expands a Skill Gem to 3 Support Gem sockets.',
    tags: ['currency', 'gem-socket'],
  },
  {
    id: 'curr-greater-jewellers-orb',
    en: "Greater Jeweller's Orb",
    pt: 'Orbe do Joalheiro Maior',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Expands a 3-socket Skill Gem to 4 Support Gem sockets.',
    tags: ['currency', 'gem-socket'],
  },
  {
    id: 'curr-perfect-jewellers-orb',
    en: "Perfect Jeweller's Orb",
    pt: 'Orbe do Joalheiro Perfeito',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Expands a 4-socket Skill Gem to the maximum of 5 Support Gem sockets.',
    tags: ['currency', 'gem-socket', 'high-tier'],
  },
  {
    id: 'curr-gemcutters-prism',
    en: "Gemcutter's Prism",
    pt: 'Prisma do Lapidador',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Improves the quality of a Skill Gem by +5% (up to 20%).',
    tags: ['currency', 'quality'],
  },
  {
    id: 'curr-arcanists-etcher',
    en: "Arcanist's Etcher",
    pt: 'Gravador do Arcanista',
    category: 'currency',
    subCategory: 'orb',
    rarity: 'currency',
    descriptionEn: 'Improves the quality of Wands, Staves, and Sceptres.',
    tags: ['currency', 'quality'],
  },

  // === OMENS ===
  {
    id: 'omen-whittling',
    en: 'Omen of Whittling',
    pt: 'Presságio do Entalhe',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Your next Chaos Orb is guaranteed to remove the lowest-level modifier.',
    tags: ['omen', 'ritual', 'crafting'],
  },
  {
    id: 'omen-sinistral-erasure',
    en: 'Omen of Sinistral Erasure',
    pt: 'Presságio do Apagamento Sinistral',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Your next Chaos Orb removes only a Prefix modifier.',
    tags: ['omen', 'ritual', 'prefix'],
  },
  {
    id: 'omen-dextral-erasure',
    en: 'Omen of Dextral Erasure',
    pt: 'Presságio do Apagamento Dextral',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Your next Chaos Orb removes only a Suffix modifier.',
    tags: ['omen', 'ritual', 'suffix'],
  },
  {
    id: 'omen-sinistral-annulment',
    en: 'Omen of Sinistral Annulment',
    pt: 'Presságio da Anulação Sinistral',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Your next Orb of Annulment removes only a Prefix modifier.',
    tags: ['omen', 'ritual', 'prefix'],
  },
  {
    id: 'omen-dextral-annulment',
    en: 'Omen of Dextral Annulment',
    pt: 'Presságio da Anulação Dextral',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Your next Orb of Annulment removes only a Suffix modifier.',
    tags: ['omen', 'ritual', 'suffix'],
  },
  {
    id: 'omen-sinistral-exaltation',
    en: 'Omen of Sinistral Exaltation',
    pt: 'Presságio da Exaltação Sinistral',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Your next Exalted Orb is guaranteed to add a Prefix modifier.',
    tags: ['omen', 'ritual', 'prefix'],
  },
  {
    id: 'omen-dextral-exaltation',
    en: 'Omen of Dextral Exaltation',
    pt: 'Presságio da Exaltação Dextral',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Your next Exalted Orb is guaranteed to add a Suffix modifier.',
    tags: ['omen', 'ritual', 'suffix'],
  },
  {
    id: 'omen-greater-exaltation',
    en: 'Omen of Greater Exaltation',
    pt: 'Presságio da Exaltação Maior',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Your next Exalted Orb adds two modifiers instead of one.',
    tags: ['omen', 'ritual', 'crafting'],
  },
  {
    id: 'omen-amelioration',
    en: 'Omen of Amelioration',
    pt: 'Presságio da Melhoria',
    category: 'currency',
    subCategory: 'omen',
    rarity: 'currency',
    descriptionEn: 'Reduces Experience loss on death in endgame maps by 75%.',
    tags: ['omen', 'ritual', 'xp'],
  },

  // === RUNES & SOUL CORES ===
  {
    id: 'rune-iron',
    en: 'Iron Rune',
    pt: 'Runa de Ferro',
    category: 'currency',
    subCategory: 'rune',
    rarity: 'currency',
    descriptionEn: 'Weapon: 20% increased Physical Damage | Armour: 20% increased Armour, Evasion & Energy Shield.',
    tags: ['rune', 'physical', 'defence'],
  },
  {
    id: 'rune-storm',
    en: 'Storm Rune',
    pt: 'Runa da Tempestade',
    category: 'currency',
    subCategory: 'rune',
    rarity: 'currency',
    descriptionEn: 'Weapon: Adds 1–20 Lightning Damage | Armour: +12% to Lightning Resistance.',
    tags: ['rune', 'lightning'],
  },
  {
    id: 'rune-desert',
    en: 'Desert Rune',
    pt: 'Runa do Deserto',
    category: 'currency',
    subCategory: 'rune',
    rarity: 'currency',
    descriptionEn: 'Weapon: Adds 7–11 Fire Damage | Armour: +12% to Fire Resistance.',
    tags: ['rune', 'fire'],
  },
  {
    id: 'rune-glacial',
    en: 'Glacial Rune',
    pt: 'Runa Glacial',
    category: 'currency',
    subCategory: 'rune',
    rarity: 'currency',
    descriptionEn: 'Weapon: Adds 6–10 Cold Damage | Armour: +12% to Cold Resistance.',
    tags: ['rune', 'cold'],
  },
  {
    id: 'soulcore-azcapa',
    en: 'Soul Core of Azcapa',
    pt: 'Núcleo de Alma de Azcapa',
    category: 'currency',
    subCategory: 'soul_core',
    rarity: 'currency',
    descriptionEn: 'Weapon: +15 to Spirit | Armour: 10% increased Rarity of Items found.',
    tags: ['soul-core', 'spirit', 'rarity'],
  },
  {
    id: 'soulcore-citaqualotl',
    en: 'Soul Core of Citaqualotl',
    pt: 'Núcleo de Alma de Citaqualotl',
    category: 'currency',
    subCategory: 'soul_core',
    rarity: 'currency',
    descriptionEn: 'Weapon: 30% increased Elemental Damage with Attacks | Armour: +5% to all Elemental Resistances.',
    tags: ['soul-core', 'elemental'],
  },
  {
    id: 'soulcore-zalatl',
    en: 'Soul Core of Zalatl',
    pt: 'Núcleo de Alma de Zalatl',
    category: 'currency',
    subCategory: 'soul_core',
    rarity: 'currency',
    descriptionEn: 'Weapon: Recover 2% of Mana on Kill | Armour: 2% increased Maximum Mana.',
    tags: ['soul-core', 'mana'],
  },

  // === ESSENCES ===
  {
    id: 'ess-greater-sorcery',
    en: 'Greater Essence of Sorcery',
    pt: 'Essência Maior da Feitiçaria',
    category: 'currency',
    subCategory: 'essence',
    rarity: 'currency',
    descriptionEn: 'Upgrades a Magic item to Rare guaranteeing a Caster-tagged modifier.',
    tags: ['essence', 'caster'],
  },
  {
    id: 'ess-greater-electricity',
    en: 'Greater Essence of Electricity',
    pt: 'Essência Maior da Eletricidade',
    category: 'currency',
    subCategory: 'essence',
    rarity: 'currency',
    descriptionEn: 'Upgrades a Magic item to Rare guaranteeing a Lightning-tagged modifier.',
    tags: ['essence', 'lightning'],
  },
  {
    id: 'ess-greater-haste',
    en: 'Greater Essence of Haste',
    pt: 'Essência Maior da Rapidez',
    category: 'currency',
    subCategory: 'essence',
    rarity: 'currency',
    descriptionEn: 'Upgrades a Magic item to Rare guaranteeing a Speed-tagged modifier.',
    tags: ['essence', 'speed'],
  },
  {
    id: 'ess-greater-body',
    en: 'Greater Essence of Body',
    pt: 'Essência Maior do Corpo',
    category: 'currency',
    subCategory: 'essence',
    rarity: 'currency',
    descriptionEn: 'Upgrades a Magic item to Rare guaranteeing a Life-tagged modifier.',
    tags: ['essence', 'life'],
  },

  // === UNCUT GEMS ===
  {
    id: 'uncut-skill-20',
    en: 'Uncut Skill Gem (Level 20)',
    pt: 'Gema de Habilidade Bruta (Nível 20)',
    category: 'currency',
    subCategory: 'uncut_gem',
    rarity: 'gem',
    descriptionEn: 'Engraves or upgrades any Skill Gem to Level 20.',
    tags: ['uncut-gem', 'skill'],
  },
  {
    id: 'uncut-spirit-20',
    en: 'Uncut Spirit Gem (Level 20)',
    pt: 'Gema de Espírito Bruta (Nível 20)',
    category: 'currency',
    subCategory: 'uncut_gem',
    rarity: 'gem',
    descriptionEn: 'Engraves or upgrades any persistent Spirit Buff Gem to Level 20.',
    tags: ['uncut-gem', 'spirit'],
  },

  // === CURATED UNIQUES ===
  {
    id: 'uniq-ingenuity',
    en: 'Ingenuity',
    pt: 'Engenhosidade',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Utility Belt',
    descriptionEn: 'Massively amplifies bonuses gained from both equipped Rings (40–80%).',
    tags: ['belt', 'endgame', 'king-in-the-mists'],
  },
  {
    id: 'uniq-temporalis',
    en: 'Temporalis',
    pt: 'Temporalis',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Silk Robe',
    descriptionEn: 'Reduces skill cooldowns by flat seconds; chase reward from Trial of the Sekhemas.',
    tags: ['body-armour', 'cooldown', 'chase'],
  },
  {
    id: 'uniq-astramentis',
    en: 'Astramentis',
    pt: 'Astramentis',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Stellar Amulet',
    descriptionEn: 'Grants massive All Attributes (+85 to +100). Core chase item for attribute stackers.',
    tags: ['amulet', 'attributes', 'chase'],
  },
  {
    id: 'uniq-dream-fragments',
    en: 'Dream Fragments',
    pt: 'Fragmentos de Sonho',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Sapphire Ring',
    descriptionEn: '20% increased Maximum Mana, high Mana Regeneration, and Freeze/Chill immunity.',
    tags: ['ring', 'mana', 'archmage'],
  },
  {
    id: 'uniq-howa',
    en: 'Hand of Wisdom and Action',
    pt: 'Mão da Sabedoria e Ação',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Furtive Wraps',
    descriptionEn: 'Grants Attack Speed per Dexterity and added Lightning Attack Damage per Intelligence.',
    tags: ['gloves', 'attributes', 'lightning', 'breach'],
  },
  {
    id: 'uniq-morior-invictus',
    en: 'Morior Invictus',
    pt: 'Morior Invictus',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Grand Regalia',
    descriptionEn: 'Pinnacle Armour with up to 4–5 Rune sockets granting scaling bonuses per socketed Rune.',
    tags: ['body-armour', 'sockets', 'pinnacle'],
  },
  {
    id: 'uniq-headhunter',
    en: 'Headhunter',
    pt: 'Caçador de Cabeças',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Heavy Belt',
    descriptionEn: 'Steals modifiers from slain Rare monsters for 20 seconds. Premier mapping belt.',
    tags: ['belt', 'mapping', 'chase'],
  },
  {
    id: 'uniq-pillar-caged-god',
    en: 'Pillar of the Caged God',
    pt: 'Pilar do Deus Enjaulado',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Long Quarterstaff',
    descriptionEn: 'Scales Weapon Damage with Strength, Attack Speed with Dexterity, and AoE with Intelligence.',
    tags: ['quarterstaff', 'attributes'],
  },
  {
    id: 'uniq-widowhail',
    en: 'Widowhail',
    pt: 'Saudação da Viúva',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Crude Bow',
    descriptionEn: 'Amplifies bonuses gained from your equipped Quiver by 150–250%.',
    tags: ['bow', 'quiver'],
  },
  {
    id: 'uniq-everlasting-gaze',
    en: 'The Everlasting Gaze',
    pt: 'O Olhar Eterno',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Azure Amulet',
    descriptionEn: 'Grants 20–30% of Maximum Mana as extra Base Maximum Energy Shield.',
    tags: ['amulet', 'mana', 'energy-shield'],
  },
  {
    id: 'uniq-atziris-disdain',
    en: "Atziri's Disdain",
    pt: 'Desdém de Atziri',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Gold Circlet',
    descriptionEn: 'Grants 25–30% of Maximum Life as Extra Energy Shield plus increased Item Rarity.',
    tags: ['helmet', 'energy-shield', 'life'],
  },
  {
    id: 'uniq-melting-maelstrom',
    en: 'Melting Maelstrom',
    pt: 'Turbilhão Derretedor',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Ultimate Mana Flask',
    descriptionEn: 'Instantly recovers full Mana and restores charges as you use skills.',
    tags: ['flask', 'mana', 'delirium'],
  },
  {
    id: 'uniq-choir-of-the-storm',
    en: 'Choir of the Storm',
    pt: 'Coro da Tempestade',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Jade Amulet',
    descriptionEn: 'Triggers Greater Lightning Bolt on Critical Hits and ignores enemy Lightning Resistance on crits.',
    tags: ['amulet', 'lightning', 'crit'],
  },
  {
    id: 'uniq-polcirkeln',
    en: 'Polcirkeln',
    pt: 'Polcirkeln',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Sapphire Ring',
    descriptionEn: 'Chilled enemies can be Shattered as though Frozen — massive Herald of Ice chain clear.',
    tags: ['ring', 'cold', 'shatter'],
  },
  {
    id: 'uniq-ghostwrithe',
    en: 'Ghostwrithe',
    pt: 'Contorção Espectral',
    category: 'unique',
    rarity: 'unique',
    baseTypeEn: 'Tattered Robe',
    descriptionEn: 'Converts 50% of Maximum Life into Maximum Energy Shield with high Chaos Resistance.',
    tags: ['body-armour', 'energy-shield', 'chaos'],
  },

  // === KEYSTONES ===
  {
    id: 'key-chaos-inoculation',
    en: 'Chaos Inoculation',
    pt: 'Inoculação do Caos',
    category: 'keystone',
    descriptionEn: 'Maximum Life becomes 1. Complete immunity to Chaos Damage and Bleeding.',
    tags: ['keystone', 'chaos', 'energy-shield'],
  },
  {
    id: 'key-eldritch-battery',
    en: 'Eldritch Battery',
    pt: 'Bateria Sobrenatural',
    category: 'keystone',
    descriptionEn: 'Converts all Energy Shield to Maximum Mana; doubles Skill Mana Costs.',
    tags: ['keystone', 'mana', 'energy-shield'],
  },
  {
    id: 'key-mind-over-matter',
    en: 'Mind Over Matter',
    pt: 'Mente sobre Matéria',
    category: 'keystone',
    descriptionEn: 'All damage is taken from Mana before Life; 50% less Mana Recovery Rate.',
    tags: ['keystone', 'mana', 'defence'],
  },
  {
    id: 'key-giants-blood',
    en: "Giant's Blood",
    pt: 'Sangue de Gigante',
    category: 'keystone',
    descriptionEn: 'Wield Two-Handed Axes, Maces, and Swords in one hand; triples attribute requirements.',
    tags: ['keystone', 'strength', 'two-handed'],
  },
  {
    id: 'key-acrobatics',
    en: 'Acrobatics',
    pt: 'Acrobacia',
    category: 'keystone',
    descriptionEn: 'Can Evade all hits including AoE spells and slams; 70% less Evasion Rating.',
    tags: ['keystone', 'evasion', 'defence'],
  },
  {
    id: 'key-resolute-technique',
    en: 'Resolute Technique',
    pt: 'Técnica Resoluta',
    category: 'keystone',
    descriptionEn: 'Your hits cannot be Evaded, but you can never deal Critical Hits.',
    tags: ['keystone', 'attack', 'accuracy'],
  },
  {
    id: 'key-eternal-youth',
    en: 'Eternal Youth',
    pt: 'Juventude Eterna',
    category: 'keystone',
    descriptionEn: 'Energy Shield Recharge applies to Life instead; Life Flasks recover Energy Shield.',
    tags: ['keystone', 'life', 'energy-shield'],
  },
  {
    id: 'key-zealots-oath',
    en: "Zealot's Oath",
    pt: 'Juramento do Fanático',
    category: 'keystone',
    descriptionEn: 'Excess Life Regeneration above Maximum Life regenerates Energy Shield instead.',
    tags: ['keystone', 'energy-shield', 'regeneration'],
  },
  {
    id: 'key-avatar-of-fire',
    en: 'Avatar of Fire',
    pt: 'Avatar do Fogo',
    category: 'keystone',
    descriptionEn: '75% of Damage Converted to Fire Damage; deal no non-Fire Damage.',
    tags: ['keystone', 'fire'],
  },
  {
    id: 'key-pain-attunement',
    en: 'Pain Attunement',
    pt: 'Sintonia da Dor',
    category: 'keystone',
    descriptionEn: '30% more Critical Damage Bonus while on Low Life.',
    tags: ['keystone', 'crit', 'low-life'],
  },

  // === NOTABLE SEED (supplemented by all 960 official GGG PoE 2 passives below) ===
  {
    id: 'not-stalk-and-leap',
    en: 'Stalk and Leap',
    pt: 'Perseguir e Saltar',
    category: 'notable',
    descriptionEn: '30% increased Melee Damage if you dealt a Projectile Attack Hit recently; 30% increased Projectile Damage if you dealt a Melee Hit recently.',
    tags: ['notable', 'spear', 'melee', 'projectile'],
  },

  // === QUEST ITEMS (PoE 2 Campaign) ===
  {
    id: 'quest-shark-fin',
    en: 'Shark Fin',
    pt: 'Barbatana de Tubarão',
    category: 'quest',
    descriptionEn: 'Path of Exile 2 Quest Item. Not tradeable — turn in to the corresponding Act NPC.',
    tags: ['quest'],
  },

  // === BASES — LINKED TO CRAFTING HELPER ===
  {
    id: 'base-attuned-wand',
    en: 'Attuned Wand',
    pt: 'Varinha Sintonizada',
    category: 'base',
    rarity: 'normal',
    itemClass: 'wand',
    descriptionEn: 'Endgame Wand base with inherent Mana Drain skill.',
    tags: ['wand', 'caster'],
  },
  {
    id: 'base-siphoning-wand',
    en: 'Siphoning Wand',
    pt: 'Varinha de Sifão',
    category: 'base',
    rarity: 'normal',
    itemClass: 'wand',
    descriptionEn: 'Endgame Wand base with inherent Power Siphon skill.',
    tags: ['wand', 'caster'],
  },
  {
    id: 'base-volatile-wand',
    en: 'Volatile Wand',
    pt: 'Varinha Volátil',
    category: 'base',
    rarity: 'normal',
    itemClass: 'wand',
    descriptionEn: 'Endgame Wand base with inherent Volatile Dead skill.',
    tags: ['wand', 'caster', 'fire'],
  },
  {
    id: 'base-expert-gothic-quarterstaff',
    en: 'Expert Gothic Quarterstaff',
    pt: 'Bordão Gótico Especialista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'quarterstaff',
    descriptionEn: 'High base Critical Hit Chance Quarterstaff (11.5% base crit).',
    tags: ['quarterstaff', 'attack', 'crit'],
  },
  {
    id: 'base-expert-long-quarterstaff',
    en: 'Expert Long Quarterstaff',
    pt: 'Bordão Longo Especialista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'quarterstaff',
    descriptionEn: 'Balanced endgame Quarterstaff with extended melee reach.',
    tags: ['quarterstaff', 'attack'],
  },
  {
    id: 'base-expert-dualstring-bow',
    en: 'Expert Dualstring Bow',
    pt: 'Arco de Corda Dupla Especialista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'bow',
    descriptionEn: 'Implicit: Bow Attacks fire an additional Arrow.',
    tags: ['bow', 'attack', 'projectile'],
  },
  {
    id: 'base-expert-dyad-crossbow',
    en: 'Expert Dyad Crossbow',
    pt: 'Besta Díade Especialista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'crossbow',
    descriptionEn: 'Implicit: Loads an additional bolt per reload.',
    tags: ['crossbow', 'attack'],
  },
  {
    id: 'base-expert-hexers-robe',
    en: "Expert Hexer's Robe",
    pt: 'Manto do Feiticeiro Especialista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'body_armour',
    descriptionEn: 'Pure Energy Shield endgame Body Armour for CI / Archmage builds.',
    tags: ['body_armour', 'energy-shield', 'defence'],
  },
  {
    id: 'base-expert-waxed-jacket',
    en: 'Expert Waxed Jacket',
    pt: 'Jaqueta Encerada Especialista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'body_armour',
    descriptionEn: 'Hybrid Evasion / Energy Shield Body Armour favored by Monks and Rangers.',
    tags: ['body_armour', 'evasion', 'energy-shield', 'defence'],
  },
  {
    id: 'base-expert-vaal-cuirass',
    en: 'Expert Vaal Cuirass',
    pt: 'Couraça Vaal Especialista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'body_armour',
    descriptionEn: 'Heavy Pure Armour endgame chest piece for Warriors.',
    tags: ['body_armour', 'armour', 'defence'],
  },
  {
    id: 'base-breach-ring',
    en: 'Breach Ring',
    pt: 'Anel da Fenda',
    category: 'base',
    rarity: 'normal',
    itemClass: 'ring',
    descriptionEn: 'Maximum Catalyst Quality is 50% instead of 20%. Best-in-slot base for Ingenuity.',
    tags: ['ring', 'breach', 'catalyst'],
  },
  {
    id: 'base-amethyst-ring',
    en: 'Amethyst Ring',
    pt: 'Anel de Ametista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'ring',
    descriptionEn: 'Implicit: +(7–13)% to Chaos Resistance.',
    tags: ['ring', 'chaos'],
  },
  {
    id: 'base-stellar-amulet',
    en: 'Stellar Amulet',
    pt: 'Amuleto Estelar',
    category: 'base',
    rarity: 'normal',
    itemClass: 'amulet',
    descriptionEn: 'Implicit: +(5–7) to all Attributes. Also chanced for Astramentis.',
    tags: ['amulet', 'attributes'],
  },
  {
    id: 'base-solar-amulet',
    en: 'Solar Amulet',
    pt: 'Amuleto Solar',
    category: 'base',
    rarity: 'normal',
    itemClass: 'amulet',
    descriptionEn: 'Implicit: +(10–15) to Spirit. Essential for extra Spirit buffs.',
    tags: ['amulet', 'spirit'],
  },
  {
    id: 'base-expert-plumed-focus',
    en: 'Expert Plumed Focus',
    pt: 'Foco Emplumado Especialista',
    category: 'base',
    rarity: 'normal',
    itemClass: 'focus',
    descriptionEn: 'High Energy Shield caster off-hand with access to +2 Spell Skill Levels.',
    tags: ['focus', 'caster', 'energy-shield'],
  },
];

const CRAFTING_ITEM_CLASSES: CraftingItemClass[] = [
  {
    id: 'wand',
    en: 'Wand',
    pt: 'Varinha',
    slotGroup: 'weapon',
    bases: [
      {
        id: 'base-attuned-wand',
        en: 'Attuned Wand',
        pt: 'Varinha Sintonizada',
        dropLevel: 65,
        implicitEn: 'Grants Skill: Mana Drain',
        implicitPt: 'Concede Habilidade: Dreno de Mana',
        requirements: { level: 65, int: 145 },
        tags: ['wand', 'caster'],
      },
      {
        id: 'base-siphoning-wand',
        en: 'Siphoning Wand',
        pt: 'Varinha de Sifão',
        dropLevel: 72,
        implicitEn: 'Grants Skill: Power Siphon',
        implicitPt: 'Concede Habilidade: Sifão de Poder',
        requirements: { level: 72, int: 162 },
        tags: ['wand', 'caster'],
      },
      {
        id: 'base-volatile-wand',
        en: 'Volatile Wand',
        pt: 'Varinha Volátil',
        dropLevel: 68,
        implicitEn: 'Grants Skill: Volatile Dead',
        implicitPt: 'Concede Habilidade: Morto Volátil',
        requirements: { level: 68, int: 152 },
        tags: ['wand', 'caster', 'fire'],
      },
    ],
  },
  {
    id: 'quarterstaff',
    en: 'Quarterstaff',
    pt: 'Bordão',
    slotGroup: 'weapon',
    bases: [
      {
        id: 'base-expert-gothic-quarterstaff',
        en: 'Expert Gothic Quarterstaff',
        pt: 'Bordão Gótico Especialista',
        dropLevel: 77,
        implicitEn: '11.5% Base Critical Hit Chance',
        implicitPt: '11,5% de Chance Base de Acerto Crítico',
        requirements: { level: 77, dex: 108, int: 108 },
        tags: ['quarterstaff', 'attack'],
      },
      {
        id: 'base-expert-long-quarterstaff',
        en: 'Expert Long Quarterstaff',
        pt: 'Bordão Longo Especialista',
        dropLevel: 72,
        implicitEn: '10.0% Base Critical Hit Chance • +2 Melee Reach',
        implicitPt: '10,0% Crítico Base • +2 Alcance Corpo a Corpo',
        requirements: { level: 72, dex: 99, int: 99 },
        tags: ['quarterstaff', 'attack'],
      },
    ],
  },
  {
    id: 'bow',
    en: 'Bow',
    pt: 'Arco',
    slotGroup: 'weapon',
    bases: [
      {
        id: 'base-expert-dualstring-bow',
        en: 'Expert Dualstring Bow',
        pt: 'Arco de Corda Dupla Especialista',
        dropLevel: 78,
        implicitEn: 'Bow Attacks fire an additional Arrow',
        implicitPt: 'Ataques com Arco disparam 1 Flecha adicional',
        requirements: { level: 78, dex: 212 },
        tags: ['bow', 'attack'],
      },
    ],
  },
  {
    id: 'crossbow',
    en: 'Crossbow',
    pt: 'Besta',
    slotGroup: 'weapon',
    bases: [
      {
        id: 'base-expert-dyad-crossbow',
        en: 'Expert Dyad Crossbow',
        pt: 'Besta Díade Especialista',
        dropLevel: 75,
        implicitEn: 'Loads an additional bolt',
        implicitPt: 'Carrega 1 virote adicional',
        requirements: { level: 75, str: 104, dex: 104 },
        tags: ['crossbow', 'attack'],
      },
    ],
  },
  {
    id: 'body_armour',
    en: 'Body Armour',
    pt: 'Armadura Peitoral',
    slotGroup: 'armour',
    bases: [
      {
        id: 'base-expert-hexers-robe',
        en: "Expert Hexer's Robe",
        pt: 'Manto do Feiticeiro Especialista',
        dropLevel: 75,
        implicitEn: 'Pure Energy Shield Base (216 Base ES)',
        implicitPt: 'Base pura de Escudo de Energia (216 ES Base)',
        requirements: { level: 75, int: 178 },
        tags: ['body_armour', 'defence'],
      },
      {
        id: 'base-expert-waxed-jacket',
        en: 'Expert Waxed Jacket',
        pt: 'Jaqueta Encerada Especialista',
        dropLevel: 75,
        implicitEn: 'Hybrid Evasion / Energy Shield Base',
        implicitPt: 'Base híbrida Evasão / Escudo de Energia',
        requirements: { level: 75, dex: 94, int: 94 },
        tags: ['body_armour', 'defence'],
      },
      {
        id: 'base-expert-vaal-cuirass',
        en: 'Expert Vaal Cuirass',
        pt: 'Couraça Vaal Especialista',
        dropLevel: 77,
        implicitEn: 'Pure Armour Base (532 Base Armour)',
        implicitPt: 'Base pura de Armadura (532 Armadura Base)',
        requirements: { level: 77, str: 184 },
        tags: ['body_armour', 'defence'],
      },
    ],
  },
  {
    id: 'focus',
    en: 'Focus',
    pt: 'Foco',
    slotGroup: 'armour',
    bases: [
      {
        id: 'base-expert-plumed-focus',
        en: 'Expert Plumed Focus',
        pt: 'Foco Emplumado Especialista',
        dropLevel: 76,
        implicitEn: 'High Energy Shield Off-hand (95 Base ES)',
        implicitPt: 'Mão secundária de alto Escudo de Energia (95 ES Base)',
        requirements: { level: 76, int: 168 },
        tags: ['focus', 'caster', 'defence'],
      },
    ],
  },
  {
    id: 'ring',
    en: 'Ring',
    pt: 'Anel',
    slotGroup: 'jewellery',
    bases: [
      {
        id: 'base-breach-ring',
        en: 'Breach Ring',
        pt: 'Anel da Fenda',
        dropLevel: 65,
        implicitEn: 'Maximum Quality is 50%',
        implicitPt: 'Qualidade Máxima de Catalisadores é 50%',
        requirements: { level: 65 },
        tags: ['ring'],
      },
      {
        id: 'base-amethyst-ring',
        en: 'Amethyst Ring',
        pt: 'Anel de Ametista',
        dropLevel: 36,
        implicitEn: '+(7–13)% to Chaos Resistance',
        implicitPt: '+(7–13)% de Resistência a Caos',
        requirements: { level: 36 },
        tags: ['ring', 'chaos'],
      },
    ],
  },
  {
    id: 'amulet',
    en: 'Amulet',
    pt: 'Amuleto',
    slotGroup: 'jewellery',
    bases: [
      {
        id: 'base-stellar-amulet',
        en: 'Stellar Amulet',
        pt: 'Amuleto Estelar',
        dropLevel: 50,
        implicitEn: '+(5–7) to all Attributes',
        implicitPt: '+(5–7) para Todos os Atributos',
        requirements: { level: 50 },
        tags: ['amulet', 'attributes'],
      },
      {
        id: 'base-solar-amulet',
        en: 'Solar Amulet',
        pt: 'Amuleto Solar',
        dropLevel: 55,
        implicitEn: '+(10–15) to Spirit',
        implicitPt: '+(10–15) de Espírito',
        requirements: { level: 55 },
        tags: ['amulet'],
      },
    ],
  },
];

const CRAFTING_MOD_GROUPS: CraftingModGroup[] = [
  {
    id: 'mod-flat-life',
    modGroup: 'IncreasedLife',
    slot: 'prefix',
    labelEn: '+# to Maximum Life',
    labelPt: '+# de Vida Máxima',
    tags: ['Life'],
    applicableClasses: ['body_armour', 'ring', 'amulet', 'focus'],
    tiers: [
      { tier: 1, nameEn: 'Rapturous', namePt: 'Arrebatador', minIlvl: 82, weight: 600, statEn: '+(160–179) to Maximum Life', statPt: '+(160–179) de Vida Máxima' },
      { tier: 2, nameEn: 'Vigorous', namePt: 'Vigoroso', minIlvl: 73, weight: 900, statEn: '+(135–159) to Maximum Life', statPt: '+(135–159) de Vida Máxima' },
      { tier: 3, nameEn: 'Fecund', namePt: 'Fecundo', minIlvl: 64, weight: 1000, statEn: '+(110–134) to Maximum Life', statPt: '+(110–134) de Vida Máxima' },
      { tier: 4, nameEn: 'Athlete', namePt: 'Atleta', minIlvl: 44, weight: 1000, statEn: '+(85–109) to Maximum Life', statPt: '+(85–109) de Vida Máxima' },
      { tier: 5, nameEn: 'Virile', namePt: 'Viril', minIlvl: 24, weight: 1000, statEn: '+(60–84) to Maximum Life', statPt: '+(60–84) de Vida Máxima' },
    ],
  },
  {
    id: 'mod-flat-mana',
    modGroup: 'IncreasedMana',
    slot: 'prefix',
    labelEn: '+# to Maximum Mana',
    labelPt: '+# de Mana Máxima',
    tags: ['Caster'],
    applicableClasses: ['wand', 'ring', 'amulet', 'focus', 'body_armour'],
    tiers: [
      { tier: 1, nameEn: 'Ultramarine', namePt: 'Ultramarino', minIlvl: 81, weight: 650, statEn: '+(150–179) to Maximum Mana', statPt: '+(150–179) de Mana Máxima' },
      { tier: 2, nameEn: 'Zaffre', namePt: 'Safira Profunda', minIlvl: 70, weight: 900, statEn: '+(120–149) to Maximum Mana', statPt: '+(120–149) de Mana Máxima' },
      { tier: 3, nameEn: 'Gentian', namePt: 'Genciana', minIlvl: 56, weight: 1000, statEn: '+(90–119) to Maximum Mana', statPt: '+(90–119) de Mana Máxima' },
      { tier: 4, nameEn: 'Cobalt', namePt: 'Cobalto', minIlvl: 35, weight: 1000, statEn: '+(60–89) to Maximum Mana', statPt: '+(60–89) de Mana Máxima' },
    ],
  },
  {
    id: 'mod-spell-damage',
    modGroup: 'SpellDamage',
    slot: 'prefix',
    labelEn: '#% increased Spell Damage',
    labelPt: '#% de Dano Mágico aumentado',
    tags: ['Caster'],
    applicableClasses: ['wand', 'focus'],
    tiers: [
      { tier: 1, nameEn: 'Runic', namePt: 'Rúnico', minIlvl: 82, weight: 300, statEn: '(95–109)% increased Spell Damage', statPt: '(95–109)% de Dano Mágico aumentado' },
      { tier: 2, nameEn: 'Glyphic', namePt: 'Glífico', minIlvl: 74, weight: 550, statEn: '(80–94)% increased Spell Damage', statPt: '(80–94)% de Dano Mágico aumentado' },
      { tier: 3, nameEn: 'Incanter', namePt: 'Encantador', minIlvl: 64, weight: 800, statEn: '(65–79)% increased Spell Damage', statPt: '(65–79)% de Dano Mágico aumentado' },
      { tier: 4, nameEn: 'Occultist', namePt: 'Ocultista', minIlvl: 46, weight: 1000, statEn: '(45–64)% increased Spell Damage', statPt: '(45–64)% de Dano Mágico aumentado' },
    ],
  },
  {
    id: 'mod-lightning-damage-pct',
    modGroup: 'LightningDamagePct',
    slot: 'prefix',
    labelEn: '#% increased Lightning Damage',
    labelPt: '#% de Dano de Raio aumentado',
    tags: ['Lightning', 'Caster'],
    applicableClasses: ['wand', 'focus', 'ring'],
    tiers: [
      { tier: 1, nameEn: 'Stormlord', namePt: 'Senhor da Tempestade', minIlvl: 80, weight: 400, statEn: '(85–99)% increased Lightning Damage', statPt: '(85–99)% de Dano de Raio aumentado' },
      { tier: 2, nameEn: 'Electrifying', namePt: 'Eletrizante', minIlvl: 68, weight: 700, statEn: '(65–84)% increased Lightning Damage', statPt: '(65–84)% de Dano de Raio aumentado' },
      { tier: 3, nameEn: 'Discharging', namePt: 'Descarga', minIlvl: 50, weight: 900, statEn: '(45–64)% increased Lightning Damage', statPt: '(45–64)% de Dano de Raio aumentado' },
    ],
  },
  {
    id: 'mod-gain-extra-lightning',
    modGroup: 'GainExtraLightning',
    slot: 'prefix',
    labelEn: 'Gain #% of Damage as Extra Lightning Damage',
    labelPt: 'Ganha #% do Dano como Dano de Raio Extra',
    tags: ['Lightning', 'Caster'],
    applicableClasses: ['wand'],
    tiers: [
      { tier: 1, nameEn: 'Fulminating', namePt: 'Fulminante', minIlvl: 81, weight: 350, statEn: 'Gain (26–32)% of Damage as Extra Lightning Damage', statPt: 'Ganha (26–32)% do Dano como Dano de Raio Extra' },
      { tier: 2, nameEn: 'Crackling', namePt: 'Crepitante', minIlvl: 66, weight: 650, statEn: 'Gain (18–25)% of Damage as Extra Lightning Damage', statPt: 'Ganha (18–25)% do Dano como Dano de Raio Extra' },
      { tier: 3, nameEn: 'Sparking', namePt: 'Faiscante', minIlvl: 42, weight: 850, statEn: 'Gain (10–17)% of Damage as Extra Lightning Damage', statPt: 'Ganha (10–17)% do Dano como Dano de Raio Extra' },
    ],
  },
  {
    id: 'mod-local-phys-pct',
    modGroup: 'LocalPhysicalDamagePercent',
    slot: 'prefix',
    labelEn: '#% increased Physical Damage',
    labelPt: '#% de Dano Físico aumentado',
    tags: ['Attack'],
    applicableClasses: ['quarterstaff', 'bow', 'crossbow'],
    tiers: [
      { tier: 1, nameEn: 'Merciless', namePt: 'Impiedoso', minIlvl: 83, weight: 150, statEn: '(170–179)% increased Physical Damage', statPt: '(170–179)% de Dano Físico aumentado' },
      { tier: 2, nameEn: 'Tyrannical', namePt: 'Tirânico', minIlvl: 73, weight: 350, statEn: '(155–169)% increased Physical Damage', statPt: '(155–169)% de Dano Físico aumentado' },
      { tier: 3, nameEn: 'Cruel', namePt: 'Cruel', minIlvl: 60, weight: 650, statEn: '(135–154)% increased Physical Damage', statPt: '(135–154)% de Dano Físico aumentado' },
      { tier: 4, nameEn: 'Bloodthirsty', namePt: 'Sanguinário', minIlvl: 46, weight: 900, statEn: '(110–134)% increased Physical Damage', statPt: '(110–134)% de Dano Físico aumentado' },
    ],
  },
  {
    id: 'mod-added-flat-lightning-attack',
    modGroup: 'AddedLightningDamageAttack',
    slot: 'prefix',
    labelEn: 'Adds # to # Lightning Damage to Attacks',
    labelPt: 'Adiciona # a # de Dano de Raio a Ataques',
    tags: ['Attack', 'Lightning'],
    applicableClasses: ['quarterstaff', 'bow', 'crossbow', 'ring'],
    tiers: [
      { tier: 1, nameEn: 'Vapourising', namePt: 'Vaporizador', minIlvl: 82, weight: 400, statEn: 'Adds (12–21) to (185–245) Lightning Damage', statPt: 'Adiciona (12–21) a (185–245) de Dano de Raio' },
      { tier: 2, nameEn: 'Electrocuting', namePt: 'Eletrocutante', minIlvl: 70, weight: 700, statEn: 'Adds (8–15) to (135–179) Lightning Damage', statPt: 'Adiciona (8–15) a (135–179) de Dano de Raio' },
      { tier: 3, nameEn: 'Arcing', namePt: 'Arco Voltaico', minIlvl: 52, weight: 950, statEn: 'Adds (5–11) to (85–125) Lightning Damage', statPt: 'Adiciona (5–11) a (85–125) de Dano de Raio' },
    ],
  },
  {
    id: 'mod-added-flat-cold-attack',
    modGroup: 'AddedColdDamageAttack',
    slot: 'prefix',
    labelEn: 'Adds # to # Cold Damage to Attacks',
    labelPt: 'Adiciona # a # de Dano de Frio a Ataques',
    tags: ['Attack', 'Cold'],
    applicableClasses: ['quarterstaff', 'bow', 'crossbow', 'ring'],
    tiers: [
      { tier: 1, nameEn: 'Polar', namePt: 'Polar', minIlvl: 82, weight: 400, statEn: 'Adds (68–92) to (132–168) Cold Damage', statPt: 'Adiciona (68–92) a (132–168) de Dano de Frio' },
      { tier: 2, nameEn: 'Entombing', namePt: 'Sepultador', minIlvl: 70, weight: 700, statEn: 'Adds (48–66) to (96–124) Cold Damage', statPt: 'Adiciona (48–66) a (96–124) de Dano de Frio' },
      { tier: 3, nameEn: 'Glaciated', namePt: 'Glaciado', minIlvl: 52, weight: 950, statEn: 'Adds (30–45) to (62–88) Cold Damage', statPt: 'Adiciona (30–45) a (62–88) de Dano de Frio' },
    ],
  },
  {
    id: 'mod-added-flat-fire-attack',
    modGroup: 'AddedFireDamageAttack',
    slot: 'prefix',
    labelEn: 'Adds # to # Fire Damage to Attacks',
    labelPt: 'Adiciona # a # de Dano de Fogo a Ataques',
    tags: ['Attack', 'Fire'],
    applicableClasses: ['quarterstaff', 'bow', 'crossbow', 'ring'],
    tiers: [
      { tier: 1, nameEn: 'Flaring', namePt: 'Chamejante', minIlvl: 82, weight: 400, statEn: 'Adds (75–102) to (148–186) Fire Damage', statPt: 'Adiciona (75–102) a (148–186) de Dano de Fogo' },
      { tier: 2, nameEn: 'Carbonising', namePt: 'Carbonizante', minIlvl: 70, weight: 700, statEn: 'Adds (54–72) to (108–138) Fire Damage', statPt: 'Adiciona (54–72) a (108–138) de Dano de Fogo' },
      { tier: 3, nameEn: 'Cremating', namePt: 'Crematório', minIlvl: 52, weight: 950, statEn: 'Adds (34–50) to (70–98) Fire Damage', statPt: 'Adiciona (34–50) a (70–98) de Dano de Fogo' },
    ],
  },
  {
    id: 'mod-local-es-pct',
    modGroup: 'LocalEnergyShieldPercent',
    slot: 'prefix',
    labelEn: '#% increased Energy Shield',
    labelPt: '#% de Escudo de Energia aumentado',
    tags: ['Defence'],
    applicableClasses: ['body_armour', 'focus'],
    tiers: [
      { tier: 1, nameEn: 'Unassailable', namePt: 'Inexpugnável', minIlvl: 82, weight: 450, statEn: '(101–110)% increased Energy Shield', statPt: '(101–110)% de Escudo de Energia aumentado' },
      { tier: 2, nameEn: 'Indomitable', namePt: 'Indomável', minIlvl: 72, weight: 750, statEn: '(83–100)% increased Energy Shield', statPt: '(83–100)% de Escudo de Energia aumentado' },
      { tier: 3, nameEn: 'Dauntless', namePt: 'Destemido', minIlvl: 58, weight: 950, statEn: '(68–82)% increased Energy Shield', statPt: '(68–82)% de Escudo de Energia aumentado' },
    ],
  },
  {
    id: 'mod-spirit',
    modGroup: 'IncreasedSpirit',
    slot: 'prefix',
    labelEn: '+# to Spirit',
    labelPt: '+# de Espírito',
    tags: ['Defence', 'Caster'],
    applicableClasses: ['body_armour', 'amulet'],
    tiers: [
      { tier: 1, nameEn: 'Transcendent', namePt: 'Transcendente', minIlvl: 81, weight: 300, statEn: '+(46–55) to Spirit', statPt: '+(46–55) de Espírito' },
      { tier: 2, nameEn: 'Celestial', namePt: 'Celestial', minIlvl: 68, weight: 600, statEn: '+(35–45) to Spirit', statPt: '+(35–45) de Espírito' },
      { tier: 3, nameEn: 'Ethereal', namePt: 'Etéreo', minIlvl: 48, weight: 850, statEn: '+(22–34) to Spirit', statPt: '+(22–34) de Espírito' },
    ],
  },
  {
    id: 'mod-plus-lightning-spells',
    modGroup: 'GemLevelLightningSpell',
    slot: 'suffix',
    labelEn: '+# to Level of all Lightning Spell Skills',
    labelPt: '+# ao Nível de todas as Magias de Raio',
    tags: ['Lightning', 'Caster'],
    applicableClasses: ['wand', 'focus', 'amulet'],
    tiers: [
      { tier: 1, nameEn: 'of the Tempest', namePt: 'da Tempestade', minIlvl: 81, weight: 180, statEn: '+5 to Level of all Lightning Spell Skills', statPt: '+5 ao Nível de todas as Magias de Raio' },
      { tier: 2, nameEn: 'of the Storm', namePt: 'da Tormenta', minIlvl: 72, weight: 350, statEn: '+4 to Level of all Lightning Spell Skills', statPt: '+4 ao Nível de todas as Magias de Raio' },
      { tier: 3, nameEn: 'of Lightning', namePt: 'do Raio', minIlvl: 55, weight: 600, statEn: '+3 to Level of all Lightning Spell Skills', statPt: '+3 ao Nível de todas as Magias de Raio' },
      { tier: 4, nameEn: 'of Sparks', namePt: 'das Centelhas', minIlvl: 30, weight: 800, statEn: '+2 to Level of all Lightning Spell Skills', statPt: '+2 ao Nível de todas as Magias de Raio' },
    ],
  },
  {
    id: 'mod-cast-speed',
    modGroup: 'CastSpeed',
    slot: 'suffix',
    labelEn: '#% increased Cast Speed',
    labelPt: '#% de Velocidade de Conjuração aumentada',
    tags: ['Caster', 'Speed'],
    applicableClasses: ['wand', 'focus', 'ring', 'amulet'],
    tiers: [
      { tier: 1, nameEn: 'of Nimbleness', namePt: 'da Agilidade', minIlvl: 80, weight: 450, statEn: '(26–30)% increased Cast Speed', statPt: '(26–30)% de Velocidade de Conjuração' },
      { tier: 2, nameEn: 'of Legerdemain', namePt: 'da Destreza Mágica', minIlvl: 66, weight: 750, statEn: '(20–25)% increased Cast Speed', statPt: '(20–25)% de Velocidade de Conjuração' },
      { tier: 3, nameEn: 'of Mastery', namePt: 'da Maestria', minIlvl: 45, weight: 950, statEn: '(14–19)% increased Cast Speed', statPt: '(14–19)% de Velocidade de Conjuração' },
    ],
  },
  {
    id: 'mod-attack-speed',
    modGroup: 'AttackSpeed',
    slot: 'suffix',
    labelEn: '#% increased Attack Speed',
    labelPt: '#% de Velocidade de Ataque aumentada',
    tags: ['Attack', 'Speed'],
    applicableClasses: ['quarterstaff', 'bow', 'crossbow', 'ring'],
    tiers: [
      { tier: 1, nameEn: 'of Celebration', namePt: 'da Celebração', minIlvl: 82, weight: 400, statEn: '(23–25)% increased Attack Speed', statPt: '(23–25)% de Velocidade de Ataque' },
      { tier: 2, nameEn: 'of Infamy', namePt: 'da Infâmia', minIlvl: 70, weight: 700, statEn: '(18–22)% increased Attack Speed', statPt: '(18–22)% de Velocidade de Ataque' },
      { tier: 3, nameEn: 'of Fame', namePt: 'da Fama', minIlvl: 52, weight: 900, statEn: '(13–17)% increased Attack Speed', statPt: '(13–17)% de Velocidade de Ataque' },
    ],
  },
  {
    id: 'mod-crit-chance',
    modGroup: 'CriticalStrikeChance',
    slot: 'suffix',
    labelEn: '+#% to Critical Hit Chance',
    labelPt: '+#% de Chance de Acerto Crítico',
    tags: ['Attack', 'Caster'],
    applicableClasses: ['quarterstaff', 'bow', 'crossbow', 'wand', 'focus', 'amulet'],
    tiers: [
      { tier: 1, nameEn: 'of Incision', namePt: 'da Incisão', minIlvl: 81, weight: 450, statEn: '+(4.2–5.0)% to Critical Hit Chance', statPt: '+(4,2–5,0)% de Chance de Crítico' },
      { tier: 2, nameEn: 'of Penetrating', namePt: 'da Penetração', minIlvl: 68, weight: 750, statEn: '+(3.2–4.1)% to Critical Hit Chance', statPt: '+(3,2–4,1)% de Chance de Crítico' },
      { tier: 3, nameEn: 'of Rupturing', namePt: 'da Ruptura', minIlvl: 48, weight: 950, statEn: '+(2.0–3.1)% to Critical Hit Chance', statPt: '+(2,0–3,1)% de Chance de Crítico' },
    ],
  },
  {
    id: 'mod-fire-res',
    modGroup: 'FireResistance',
    slot: 'suffix',
    labelEn: '+#% to Fire Resistance',
    labelPt: '+#% de Resistência a Fogo',
    tags: ['Fire', 'Defence'],
    applicableClasses: ['body_armour', 'focus', 'ring', 'amulet'],
    tiers: [
      { tier: 1, nameEn: 'of Tzteosh', namePt: 'de Tzteosh', minIlvl: 82, weight: 650, statEn: '+(41–45)% to Fire Resistance', statPt: '+(41–45)% de Resistência a Fogo' },
      { tier: 2, nameEn: 'of the Magma', namePt: 'do Magma', minIlvl: 72, weight: 900, statEn: '+(36–40)% to Fire Resistance', statPt: '+(36–40)% de Resistência a Fogo' },
      { tier: 3, nameEn: 'of the Volcano', namePt: 'do Vulcão', minIlvl: 56, weight: 1000, statEn: '+(30–35)% to Fire Resistance', statPt: '+(30–35)% de Resistência a Fogo' },
    ],
  },
  {
    id: 'mod-cold-res',
    modGroup: 'ColdResistance',
    slot: 'suffix',
    labelEn: '+#% to Cold Resistance',
    labelPt: '+#% de Resistência a Frio',
    tags: ['Cold', 'Defence'],
    applicableClasses: ['body_armour', 'focus', 'ring', 'amulet'],
    tiers: [
      { tier: 1, nameEn: 'of Haast', namePt: 'de Haast', minIlvl: 82, weight: 650, statEn: '+(41–45)% to Cold Resistance', statPt: '+(41–45)% de Resistência a Frio' },
      { tier: 2, nameEn: 'of the Ice', namePt: 'do Gelo', minIlvl: 72, weight: 900, statEn: '+(36–40)% to Cold Resistance', statPt: '+(36–40)% de Resistência a Frio' },
      { tier: 3, nameEn: 'of the Polar Bear', namePt: 'do Urso Polar', minIlvl: 56, weight: 1000, statEn: '+(30–35)% to Cold Resistance', statPt: '+(30–35)% de Resistência a Frio' },
    ],
  },
  {
    id: 'mod-lightning-res',
    modGroup: 'LightningResistance',
    slot: 'suffix',
    labelEn: '+#% to Lightning Resistance',
    labelPt: '+#% de Resistência a Raio',
    tags: ['Lightning', 'Defence'],
    applicableClasses: ['body_armour', 'focus', 'ring', 'amulet'],
    tiers: [
      { tier: 1, nameEn: 'of Ephij', namePt: 'de Ephij', minIlvl: 82, weight: 650, statEn: '+(41–45)% to Lightning Resistance', statPt: '+(41–45)% de Resistência a Raio' },
      { tier: 2, nameEn: 'of the Lightning', namePt: 'do Relâmpago', minIlvl: 72, weight: 900, statEn: '+(36–40)% to Lightning Resistance', statPt: '+(36–40)% de Resistência a Raio' },
      { tier: 3, nameEn: 'of the Maelstrom', namePt: 'do Turbilhão', minIlvl: 56, weight: 1000, statEn: '+(30–35)% to Lightning Resistance', statPt: '+(30–35)% de Resistência a Raio' },
    ],
  },
  {
    id: 'mod-chaos-res',
    modGroup: 'ChaosResistance',
    slot: 'suffix',
    labelEn: '+#% to Chaos Resistance',
    labelPt: '+#% de Resistência a Caos',
    tags: ['Chaos', 'Defence'],
    applicableClasses: ['body_armour', 'focus', 'ring', 'amulet'],
    tiers: [
      { tier: 1, nameEn: 'of Bameth', namePt: 'de Bameth', minIlvl: 81, weight: 300, statEn: '+(23–27)% to Chaos Resistance', statPt: '+(23–27)% de Resistência a Caos' },
      { tier: 2, nameEn: 'of Exile', namePt: 'do Exílio', minIlvl: 65, weight: 500, statEn: '+(17–22)% to Chaos Resistance', statPt: '+(17–22)% de Resistência a Caos' },
      { tier: 3, nameEn: 'of Expulsion', namePt: 'da Expulsão', minIlvl: 44, weight: 650, statEn: '+(11–16)% to Chaos Resistance', statPt: '+(11–16)% de Resistência a Caos' },
    ],
  },
  {
    id: 'mod-all-attributes',
    modGroup: 'AllAttributes',
    slot: 'suffix',
    labelEn: '+# to all Attributes',
    labelPt: '+# para Todos os Atributos',
    tags: ['Attributes'],
    applicableClasses: ['ring', 'amulet', 'body_armour'],
    tiers: [
      { tier: 1, nameEn: 'of the Universe', namePt: 'do Universo', minIlvl: 82, weight: 350, statEn: '+(16–20) to all Attributes', statPt: '+(16–20) para Todos os Atributos' },
      { tier: 2, nameEn: 'of the Heavens', namePt: 'dos Céus', minIlvl: 68, weight: 650, statEn: '+(12–15) to all Attributes', statPt: '+(12–15) para Todos os Atributos' },
      { tier: 3, nameEn: 'of the Comet', namePt: 'do Cometa', minIlvl: 48, weight: 900, statEn: '+(8–11) to all Attributes', statPt: '+(8–11) para Todos os Atributos' },
    ],
  },
  {
    id: 'mod-intelligence',
    modGroup: 'Intelligence',
    slot: 'suffix',
    labelEn: '+# to Intelligence',
    labelPt: '+# de Inteligência',
    tags: ['Attributes', 'Caster'],
    applicableClasses: ['wand', 'focus', 'ring', 'amulet', 'body_armour'],
    tiers: [
      { tier: 1, nameEn: 'of the Genius', namePt: 'do Gênio', minIlvl: 82, weight: 600, statEn: '+(28–33) to Intelligence', statPt: '+(28–33) de Inteligência' },
      { tier: 2, nameEn: 'of the Virtuoso', namePt: 'do Virtuoso', minIlvl: 70, weight: 850, statEn: '+(22–27) to Intelligence', statPt: '+(22–27) de Inteligência' },
      { tier: 3, nameEn: 'of the Savant', namePt: 'do Sábio', minIlvl: 52, weight: 1000, statEn: '+(16–21) to Intelligence', statPt: '+(16–21) de Inteligência' },
    ],
  },
];

const CRAFTING_SPECIAL_MODIFIERS: CraftingSpecialModifier[] = [
  {
    id: 'sim-omen-sinistral-exalt',
    kind: 'omen',
    en: 'Omen of Sinistral Exaltation',
    pt: 'Presságio da Exaltação Sinistral',
    descriptionEn: 'Restricts the next Exalted Orb pool to Prefixes only.',
    effect: { restrictSlot: 'prefix' },
  },
  {
    id: 'sim-omen-dextral-exalt',
    kind: 'omen',
    en: 'Omen of Dextral Exaltation',
    pt: 'Presságio da Exaltação Dextral',
    descriptionEn: 'Restricts the next Exalted Orb pool to Suffixes only.',
    effect: { restrictSlot: 'suffix' },
  },
  {
    id: 'sim-omen-greater-exalt',
    kind: 'omen',
    en: 'Omen of Greater Exaltation',
    pt: 'Presságio da Exaltação Maior',
    descriptionEn: 'Adds 2 modifiers in a single Exalted Orb (doubles chance of hitting at least 1 target).',
    effect: { doubleRoll: true },
  },
  {
    id: 'sim-ess-sorcery',
    kind: 'essence',
    en: 'Greater Essence of Sorcery',
    pt: 'Essência Maior da Feitiçaria',
    descriptionEn: 'Guarantees a Caster-tagged modifier from the available pool.',
    effect: { forceTag: 'Caster' },
  },
  {
    id: 'sim-ess-electricity',
    kind: 'essence',
    en: 'Greater Essence of Electricity',
    pt: 'Essência Maior da Eletricidade',
    descriptionEn: 'Guarantees a Lightning-tagged modifier from the available pool.',
    effect: { forceTag: 'Lightning' },
  },
  {
    id: 'sim-ess-haste',
    kind: 'essence',
    en: 'Greater Essence of Haste',
    pt: 'Essência Maior da Rapidez',
    descriptionEn: 'Guarantees a Speed-tagged modifier from the available pool.',
    effect: { forceTag: 'Speed' },
  },
  {
    id: 'sim-ess-body',
    kind: 'essence',
    en: 'Greater Essence of Body',
    pt: 'Essência Maior do Corpo',
    descriptionEn: 'Guarantees a Life-tagged modifier from the available pool.',
    effect: { forceTag: 'Life' },
  },
];

function parseNdjson<T>(raw: string | null): T[] {
  if (!raw) return [];
  const rows: T[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed) as T);
    } catch {
      // skip malformed line
    }
  }
  return rows;
}

function classifyEe2Item(row: Ee2ItemRow): DictionaryCategory | null {
  if (row.namespace === 'UNIQUE') return 'unique';
  if (row.namespace === 'GEM') {
    const cat = row.craftable?.category?.toLowerCase() ?? '';
    return cat.includes('support') ? 'support_gem' : 'skill_gem';
  }
  if (row.namespace === 'ITEM') {
    const ref = row.refName.toLowerCase();
    // Skip Runeforged / Runemastered alloy duplicate bases from currency bucket!
    if (ref.startsWith('runeforged ') || ref.startsWith('runemastered ')) {
      return 'base';
    }
    const isCurrency =
      /\borb\b/.test(ref) ||
      ref.includes('omen of') ||
      /\brune\b/.test(ref) ||
      ref.includes('soul core') ||
      /\bessence\b/.test(ref) ||
      ref.includes('scroll of') ||
      /\bprism\b/.test(ref) ||
      /\betcher\b/.test(ref) ||
      /\bwhetstone\b/.test(ref) ||
      /\bscrap\b/.test(ref) ||
      /\bbauble\b/.test(ref) ||
      ref.includes('mirror of') ||
      /\bcatalyst\b/.test(ref) ||
      ref.includes('distilled') ||
      ref.startsWith('uncut ') ||
      /\bshard\b/.test(ref) ||
      /\bsplinter\b/.test(ref) ||
      /\bfragment\b/.test(ref);
    return isCurrency ? 'currency' : 'base';
  }
  return null;
}

interface RePoEBaseItem {
  name?: string;
  item_class?: string;
  release_state?: string;
  domain?: string;
  drop_level?: number;
  implicits?: string[];
  tags?: string[];
  requirements?: {
    level?: number;
    strength?: number;
    dexterity?: number;
    intelligence?: number;
  } | null;
}

interface RePoEMod {
  domain?: string;
  generation_type?: string;
  groups?: string[];
  implicit_tags?: string[];
  is_essence_only?: boolean | null;
  name?: string;
  required_level?: number;
  spawn_weights?: Array<{ tag: string; weight: number }>;
  text?: string;
}

const REPOE_CLASS_CONFIG: Array<{
  repoeClass: string;
  id: string;
  en: string;
  pt: string;
  slotGroup: 'weapon' | 'armour' | 'jewellery';
}> = [
  // Weapons
  { repoeClass: 'Wand', id: 'wand', en: 'Wand', pt: 'Varinha', slotGroup: 'weapon' },
  { repoeClass: 'Staff', id: 'staff', en: 'Staff', pt: 'Cajado', slotGroup: 'weapon' },
  { repoeClass: 'Sceptre', id: 'sceptre', en: 'Sceptre', pt: 'Cetro', slotGroup: 'weapon' },
  { repoeClass: 'Warstaff', id: 'quarterstaff', en: 'Quarterstaff', pt: 'Bordão', slotGroup: 'weapon' },
  { repoeClass: 'Bow', id: 'bow', en: 'Bow', pt: 'Arco', slotGroup: 'weapon' },
  { repoeClass: 'Crossbow', id: 'crossbow', en: 'Crossbow', pt: 'Besta', slotGroup: 'weapon' },
  { repoeClass: 'Spear', id: 'spear', en: 'Spear', pt: 'Lança', slotGroup: 'weapon' },
  { repoeClass: 'One Hand Mace', id: 'one_hand_mace', en: 'One-Hand Mace', pt: 'Maça 1M', slotGroup: 'weapon' },
  { repoeClass: 'Two Hand Mace', id: 'two_hand_mace', en: 'Two-Hand Mace', pt: 'Maça 2M', slotGroup: 'weapon' },
  { repoeClass: 'One Hand Sword', id: 'one_hand_sword', en: 'One-Hand Sword', pt: 'Espada 1M', slotGroup: 'weapon' },
  { repoeClass: 'Two Hand Sword', id: 'two_hand_sword', en: 'Two-Hand Sword', pt: 'Espada 2M', slotGroup: 'weapon' },
  { repoeClass: 'One Hand Axe', id: 'one_hand_axe', en: 'One-Hand Axe', pt: 'Machado 1M', slotGroup: 'weapon' },
  { repoeClass: 'Two Hand Axe', id: 'two_hand_axe', en: 'Two-Hand Axe', pt: 'Machado 2M', slotGroup: 'weapon' },
  { repoeClass: 'Flail', id: 'flail', en: 'Flail', pt: 'Mangual', slotGroup: 'weapon' },
  { repoeClass: 'Claw', id: 'claw', en: 'Claw', pt: 'Garra', slotGroup: 'weapon' },
  { repoeClass: 'Talisman', id: 'talisman', en: 'Talisman', pt: 'Talismã', slotGroup: 'weapon' },
  // Armour & Off-Hand
  { repoeClass: 'Body Armour', id: 'body_armour', en: 'Body Armour', pt: 'Armadura Peitoral', slotGroup: 'armour' },
  { repoeClass: 'Helmet', id: 'helmet', en: 'Helmet', pt: 'Elmo', slotGroup: 'armour' },
  { repoeClass: 'Gloves', id: 'gloves', en: 'Gloves', pt: 'Luvas', slotGroup: 'armour' },
  { repoeClass: 'Boots', id: 'boots', en: 'Boots', pt: 'Botas', slotGroup: 'armour' },
  { repoeClass: 'Focus', id: 'focus', en: 'Focus', pt: 'Foco', slotGroup: 'armour' },
  { repoeClass: 'Buckler', id: 'buckler', en: 'Buckler', pt: 'Broquel', slotGroup: 'armour' },
  { repoeClass: 'TowerShield', id: 'tower_shield', en: 'Tower Shield', pt: 'Escudo Torre', slotGroup: 'armour' },
  { repoeClass: 'CrestShield', id: 'crest_shield', en: 'Crest Shield', pt: 'Escudo Brasão', slotGroup: 'armour' },
  { repoeClass: 'Targe', id: 'targe', en: 'Targe', pt: 'Targe', slotGroup: 'armour' },
  { repoeClass: 'Quiver', id: 'quiver', en: 'Quiver', pt: 'Aljava', slotGroup: 'armour' },
  // Jewellery & Utility
  { repoeClass: 'Ring', id: 'ring', en: 'Ring', pt: 'Anel', slotGroup: 'jewellery' },
  { repoeClass: 'Amulet', id: 'amulet', en: 'Amulet', pt: 'Amuleto', slotGroup: 'jewellery' },
  { repoeClass: 'Belt', id: 'belt', en: 'Belt', pt: 'Cinto', slotGroup: 'jewellery' },
  { repoeClass: 'Jewel', id: 'jewel', en: 'Jewel', pt: 'Joia', slotGroup: 'jewellery' },
  { repoeClass: 'UtilityFlask', id: 'charm', en: 'Charm', pt: 'Amuleto de Cinto', slotGroup: 'jewellery' },
  { repoeClass: 'LifeFlask', id: 'life_flask', en: 'Life Flask', pt: 'Frasco de Vida', slotGroup: 'jewellery' },
  { repoeClass: 'ManaFlask', id: 'mana_flask', en: 'Mana Flask', pt: 'Frasco de Mana', slotGroup: 'jewellery' },
];

function cleanRePoEText(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1')
    .replace(/\[([^\]]+)\]/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapRePoECraftingTags(implicitTags: string[], text: string): string[] {
  const tags = new Set<string>();
  const lower = text.toLowerCase();
  for (const t of implicitTags) {
    const tl = t.toLowerCase();
    if (tl === 'life') tags.add('Life');
    else if (tl === 'fire') tags.add('Fire');
    else if (tl === 'cold') tags.add('Cold');
    else if (tl === 'lightning') tags.add('Lightning');
    else if (tl === 'chaos') tags.add('Chaos');
    else if (tl === 'caster' || tl === 'mana') tags.add('Caster');
    else if (tl === 'attack' || tl === 'physical_damage') tags.add('Attack');
    else if (tl === 'defences' || tl === 'resistance') tags.add('Defence');
    else if (tl === 'speed') tags.add('Speed');
    else if (tl === 'attribute') tags.add('Attributes');
    else if (tl === 'critical') tags.add('Critical');
  }
  if (lower.includes('spirit')) tags.add('Caster');
  if (lower.includes('movement speed') || lower.includes('attack speed') || lower.includes('cast speed')) {
    tags.add('Speed');
  }
  if (lower.includes('critical')) tags.add('Critical');
  if (lower.includes('maximum life')) tags.add('Life');
  if (lower.includes('armour') || lower.includes('evasion') || lower.includes('energy shield') || lower.includes('resistance')) {
    tags.add('Defence');
  }
  return Array.from(tags);
}

function extractLeadNumber(stat: string): number {
  const m = stat.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
}

function estimateTierWeight(
  tierIndexFromBest: number,
  totalTiers: number,
  minIlvl: number,
  groupName: string,
  text: string
): number {
  const lower = `${groupName} ${text}`.toLowerCase();
  const isRareMod =
    lower.includes('level of all') ||
    lower.includes('spirit') ||
    lower.includes('movement speed') ||
    lower.includes('additional arrow') ||
    lower.includes('rarity');
  const base = isRareMod ? 450 : 1000;
  // When a split spawnTag bucket holds a single high-ilvl T1 tier (e.g. Wand-only T1 Cast Speed ilvl 80),
  // do NOT inflate it to 1.0x (1000) while T2 gets 0.35x (350)! Calibrate single-tier buckets by minIlvl.
  if (totalTiers <= 1) {
    const singleFactor = minIlvl >= 72 ? 0.35 : minIlvl >= 55 ? 0.65 : 1.0;
    return Math.round(base * singleFactor);
  }
  // Higher tiers (T1) are scarcer than mid/low tiers
  const tierFactor = tierIndexFromBest === 0 ? 0.35 : tierIndexFromBest === 1 ? 0.65 : 1.0;
  return Math.round(base * tierFactor);
}

function buildCraftingFromRePoE(
  repoeBases: Record<string, RePoEBaseItem>,
  repoeMods: Record<string, RePoEMod>,
  iconByEn: Map<string, string>,
  ptByEn: Map<string, string>
): { itemClasses: CraftingItemClass[]; modGroups: CraftingModGroup[] } {
  const itemClasses: CraftingItemClass[] = [];

  for (const cfg of REPOE_CLASS_CONFIG) {
    const seenNames = new Set<string>();
    const bases: CraftingItemClass['bases'] = [];

    for (const raw of Object.values(repoeBases)) {
      if (raw.release_state !== 'released' || raw.item_class !== cfg.repoeClass || !raw.name) {
        continue;
      }
      const name = raw.name.trim();
      const lower = name.toLowerCase();
      // Filter duplicate alloy variants & internal GGG [DNT-UNUSED] placeholders
      if (
        lower.startsWith('runeforged ') ||
        lower.startsWith('runemastered ') ||
        lower.includes('[dnt') ||
        lower.includes('unused')
      ) {
        continue;
      }
      if (seenNames.has(lower)) continue;
      seenNames.add(lower);

      const implicitTexts = (raw.implicits ?? [])
        .map((impId) => cleanRePoEText(repoeMods[impId]?.text))
        .filter(Boolean);

      const req = raw.requirements;
      const requirements =
        req && (req.level || req.strength || req.dexterity || req.intelligence)
          ? {
              ...(req.level ? { level: req.level } : {}),
              ...(req.strength ? { str: req.strength } : {}),
              ...(req.dexterity ? { dex: req.dexterity } : {}),
              ...(req.intelligence ? { int: req.intelligence } : {}),
            }
          : undefined;

      bases.push({
        id: slugifyId('b', name),
        en: name,
        pt: ptByEn.get(lower) ?? name,
        dropLevel: raw.drop_level ?? 1,
        ...(implicitTexts.length > 0 ? { implicitEn: implicitTexts.join(' • ') } : {}),
        ...(requirements ? { requirements } : {}),
        iconUrl: iconByEn.get(lower),
        tags: raw.tags ?? [],
      });
    }

    if (bases.length === 0) continue;
    // Highest-level endgame bases first
    bases.sort((a, b) => b.dropLevel - a.dropLevel || a.en.localeCompare(b.en));

    const classIcon = bases.find((b) => b.iconUrl)?.iconUrl;
    itemClasses.push({
      id: cfg.id,
      en: cfg.en,
      pt: cfg.pt,
      slotGroup: cfg.slotGroup,
      iconUrl: classIcon,
      bases,
    });
  }

  // Build exact, zero-leak PoE 2 Prefix & Suffix Mod Groups from RePoE mods.json
  // Keyed by (slot, modGroup, statTemplate, spawnTagSignature) so 2H/Staff/Focus tiers
  // NEVER leak into 1H/Wand pools and elemental variants (+4 Lightning vs +3 All Spell) stay distinct!
  const grouped = new Map<
    string,
    {
      slot: 'prefix' | 'suffix';
      modGroup: string;
      statTemplate: string;
      spawnTags: string[];
      blockedTags: string[];
      tags: Set<string>;
      rawTiers: Array<{ nameEn: string; minIlvl: number; statEn: string }>;
    }
  >();

  for (const mod of Object.values(repoeMods)) {
    if (mod.domain !== 'item') continue;
    if (mod.generation_type !== 'prefix' && mod.generation_type !== 'suffix') continue;
    if (mod.is_essence_only) continue;
    const text = cleanRePoEText(mod.text);
    if (!text || text.length > 140) continue;

    const weights = mod.spawn_weights ?? [];
    const positiveTags: string[] = [];
    const blockedTags: string[] = [];
    let lastPositiveIdx = -1;
    for (let i = 0; i < weights.length; i++) {
      if (weights[i].weight > 0 && weights[i].tag !== 'default') {
        lastPositiveIdx = i;
        positiveTags.push(weights[i].tag);
      }
    }
    if (positiveTags.length === 0) continue;

    // Tags with weight === 0 appearing BEFORE the last positive tag explicitly block spawning on those bases
    for (let i = 0; i < lastPositiveIdx; i++) {
      if (weights[i].weight === 0 && weights[i].tag !== 'default') {
        blockedTags.push(weights[i].tag);
      }
    }

    const sortedPos = Array.from(new Set(positiveTags)).sort();
    const sortedBlk = Array.from(new Set(blockedTags)).sort();
    const statTemplate = text.replace(/\(\d+(?:\.\d+)?-\d+(?:\.\d+)?\)|\d+(?:\.\d+)?/g, '#');
    const groupKey = mod.groups?.[0] ?? statTemplate;
    const spawnSig = `${sortedPos.join(',')}|${sortedBlk.join(',')}`;
    const bucketKey = `${mod.generation_type}:${groupKey}:${statTemplate}:${spawnSig}`;

    let bucket = grouped.get(bucketKey);
    if (!bucket) {
      bucket = {
        slot: mod.generation_type,
        modGroup: groupKey,
        statTemplate,
        spawnTags: sortedPos,
        blockedTags: sortedBlk,
        tags: new Set<string>(),
        rawTiers: [],
      };
      grouped.set(bucketKey, bucket);
    }

    for (const ct of mapRePoECraftingTags(mod.implicit_tags ?? [], text)) {
      bucket.tags.add(ct);
    }

    bucket.rawTiers.push({
      nameEn: mod.name?.trim() || groupKey,
      minIlvl: mod.required_level ?? 1,
      statEn: text,
    });
  }

  // Pre-build tag sets per item class's bases so applicableClasses is 100% exact
  const classBaseTagSets = itemClasses.map((cls) => ({
    classId: cls.id,
    baseTagSets: cls.bases.map((b) => new Set(b.tags ?? [])),
  }));

  const modGroups: CraftingModGroup[] = [];
  const usedModIds = new Set<string>();

  for (const [, bucket] of grouped.entries()) {
    // Check which real PoE 2 item classes have at least one base matching spawnTags & not blocked
    const applicableClasses: string[] = [];
    for (const { classId, baseTagSets } of classBaseTagSets) {
      const canSpawnOnClass = baseTagSets.some((tagSet) => {
        if (bucket.blockedTags.some((bt) => tagSet.has(bt))) return false;
        return bucket.spawnTags.some((pt) => tagSet.has(pt));
      });
      if (canSpawnOnClass) applicableClasses.push(classId);
    }
    // Skip unused/unreleased/sentinel-only mods that don't spawn on any released PoE 2 item class
    if (applicableClasses.length === 0) continue;

    // Sort highest ilvl first (Tier 1 = highest ilvl), breaking ties numerically (not lexicographically!)
    bucket.rawTiers.sort(
      (a, b) =>
        b.minIlvl - a.minIlvl ||
        extractLeadNumber(b.statEn) - extractLeadNumber(a.statEn) ||
        b.statEn.localeCompare(a.statEn)
    );
    const uniqueTiers: Array<{ nameEn: string; minIlvl: number; statEn: string }> = [];
    const seenTierKeys = new Set<string>();
    for (const rt of bucket.rawTiers) {
      const k = `${rt.minIlvl}:${rt.statEn}`;
      if (seenTierKeys.has(k)) continue;
      seenTierKeys.add(k);
      uniqueTiers.push(rt);
    }
    if (uniqueTiers.length === 0) continue;

    const labelEn = bucket.statTemplate;
    let id = slugifyId('m', `${bucket.slot}-${bucket.modGroup}-${bucket.spawnTags[0]}-${labelEn.slice(0, 32)}`);
    let suffix = 2;
    while (usedModIds.has(id)) {
      id = `${id.replace(/-\d+$/, '')}-${suffix++}`;
    }
    usedModIds.add(id);

    modGroups.push({
      id,
      modGroup: bucket.modGroup,
      slot: bucket.slot,
      labelEn,
      labelPt: labelEn,
      tags: Array.from(bucket.tags),
      applicableClasses,
      spawnTags: bucket.spawnTags,
      ...(bucket.blockedTags.length > 0 ? { blockedTags: bucket.blockedTags } : {}),
      tiers: uniqueTiers.map((t, idx) => ({
        tier: idx + 1,
        nameEn: t.nameEn,
        namePt: t.nameEn,
        minIlvl: t.minIlvl,
        weight: estimateTierWeight(idx, uniqueTiers.length, t.minIlvl, bucket.modGroup, t.statEn),
        statEn: t.statEn,
        statPt: t.statEn,
      })),
    });
  }

  modGroups.sort((a, b) => a.labelEn.localeCompare(b.labelEn));
  return { itemClasses, modGroups };
}

async function fetchSupplementaryIcons(): Promise<Map<string, string>> {
  const iconByEn = new Map<string, string>();
  const staticData = await tryFetchJson<Trade2StaticResponse>(
    'https://www.pathofexile.com/api/trade2/data/static'
  );
  for (const group of staticData?.result ?? []) {
    for (const entry of group.entries) {
      const url = normalizeIconUrl(entry.image);
      if (url && entry.text) {
        iconByEn.set(entry.text.trim().toLowerCase(), url);
      }
    }
  }

  const leagues = await tryFetchJson<Array<{ Value: string; IsCurrent: boolean }>>(
    `${POE2SCOUT_API_BASE}/Leagues`
  );
  const currentLeague = leagues?.find((l) => l.IsCurrent)?.Value ?? 'Conquerors of Wraeclast';
  const encoded = encodeURIComponent(currentLeague);
  const scoutUrls = [
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Currencies/ByCategory?category=currency&page=1&perPage=100`,
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Currencies/ByCategory?category=ritual&page=1&perPage=100`,
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Currencies/ByCategory?category=runes&page=1&perPage=100`,
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Currencies/ByCategory?category=essences&page=1&perPage=100`,
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Currencies/ByCategory?category=uncutgems&page=1&perPage=100`,
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Uniques/ByCategory?category=accessory&page=1&perPage=200`,
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Uniques/ByCategory?category=armour&page=1&perPage=200`,
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Uniques/ByCategory?category=weapon&page=1&perPage=200`,
    `${POE2SCOUT_API_BASE}/Leagues/${encoded}/Uniques/ByCategory?category=flask&page=1&perPage=100`,
  ];
  const scoutPages = await Promise.all(
    scoutUrls.map((u) => tryFetchJson<{ Items?: Poe2ScoutItemIcon[] }>(u))
  );
  for (const page of scoutPages) {
    for (const item of page?.Items ?? []) {
      const name = (item.Text ?? item.Name ?? '').trim().toLowerCase();
      const icon = normalizeIconUrl(item.IconUrl ?? item.ItemMetadata?.icon);
      if (name && icon && !iconByEn.has(name)) {
        iconByEn.set(name, icon);
      }
    }
  }
  return iconByEn;
}

interface WikiItemRecord {
  name: string;
  baseItem?: string;
  classId?: string;
  rarity?: string;
  dropEnabled?: boolean;
  isDropRestricted?: boolean;
  dropText?: string;
  description?: string;
  helpText?: string;
  stats: string[];
}

interface WikiPassiveRecord {
  name: string;
  stats: string[];
  isKeystone: boolean;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}

/**
 * Strips PoE 2 Wiki MediaWiki / hoverbox HTML markup cleanly into readable plain text.
 * Preserves activator item names (e.g. "The Last Flame") while removing nested tooltip dumps.
 */
function cleanPoE2WikiText(raw?: string | null): string {
  if (!raw) return '';
  let s = decodeHtmlEntities(raw);
  // Strip nested hoverbox popup tooltip bodies (keep only the visible link activator!)
  s = s.replace(
    /<span[^>]*class="[^"]*hoverbox__display[^"]*"[^>]*>[\s\S]*?<\/span>\s*<\/span>\s*<\/span>/gi,
    ''
  );
  // Fallback: remove any item-box tooltip dump if nesting depth differs
  s = s.replace(/<span[^>]*class="[^"]*item-box[^"]*"[^>]*>[\s\S]*$/gi, '');
  // Convert <br> tags to newline markers before stripping HTML
  s = s.replace(/<br\s*\/?>/gi, '\n');
  // Strip [[File:...]] embeds
  s = s.replace(/\[\[File:[^\]]+\]\]/gi, '');
  // Convert [[Target|Display]] -> Display, and [[Page]] -> Page
  s = s.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1');
  s = s.replace(/\[\[([^\]]+)\]\]/g, '$1');
  // Strip remaining HTML tags
  s = s.replace(/<[^>]+>/g, '');
  // Clean per-line whitespace
  return s
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function splitWikiStatLines(raw?: string | null, maxLines = 8): string[] {
  const cleaned = cleanPoE2WikiText(raw);
  if (!cleaned) return [];
  return cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l.length <= 180)
    .slice(0, maxLines);
}

async function fetchCargoPaginated<T>(
  table: string,
  fields: string,
  where: string,
  maxPages = 8
): Promise<T[]> {
  const out: T[] = [];
  const pageSize = 500;
  for (let page = 0; page < maxPages; page++) {
    const offset = page * pageSize;
    const url = `${POE2WIKI_API}?action=cargoquery&tables=${encodeURIComponent(
      table
    )}&fields=${encodeURIComponent(fields)}&where=${encodeURIComponent(
      where
    )}&limit=${pageSize}&offset=${offset}&format=json`;
    const res = await tryFetchJson<{ cargoquery?: Array<{ title: T }> }>(url, 15000);
    const rows = (res?.cargoquery ?? []).map((r) => r.title);
    if (rows.length === 0) break;
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

async function fetchPoE2WikiEnrichment(): Promise<{
  uniquesByName: Map<string, WikiItemRecord>;
  itemsByName: Map<string, WikiItemRecord>;
  passivesByName: Map<string, WikiPassiveRecord>;
}> {
  const uniquesByName = new Map<string, WikiItemRecord>();
  const itemsByName = new Map<string, WikiItemRecord>();
  const passivesByName = new Map<string, WikiPassiveRecord>();

  type RawWikiItem = {
    name?: string | null;
    'base item'?: string | null;
    'class id'?: string | null;
    rarity?: string | null;
    'drop enabled'?: string | null;
    'is drop restricted'?: string | null;
    'drop text'?: string | null;
    description?: string | null;
    'help text'?: string | null;
    'explicit stat text'?: string | null;
    'stat text'?: string | null;
  };
  type RawWikiPassive = {
    name?: string | null;
    'stat text'?: string | null;
    'is keystone'?: string | null;
  };

  const [uniqueRows, generalItemRows, passiveRows] = await Promise.all([
    fetchCargoPaginated<RawWikiItem>(
      'items',
      'items.name,items.base_item,items.class_id,items.rarity,items.drop_enabled,items.is_drop_restricted,items.drop_text,items.description,items.explicit_stat_text,items.stat_text',
      'items.rarity="Unique"',
      4
    ),
    fetchCargoPaginated<RawWikiItem>(
      'items',
      'items.name,items.class_id,items.rarity,items.description,items.help_text,items.stat_text',
      '(items.description IS NOT NULL OR items.stat_text IS NOT NULL) AND items.rarity!="Unique"',
      6
    ),
    fetchCargoPaginated<RawWikiPassive>(
      'passive_skills',
      'passive_skills.name,passive_skills.stat_text,passive_skills.is_keystone',
      'passive_skills.name IS NOT NULL AND passive_skills.stat_text IS NOT NULL',
      4
    ),
  ]);

  for (const r of uniqueRows) {
    const name = cleanPoE2WikiText(r.name);
    if (!name) continue;
    const stats = splitWikiStatLines(r['explicit stat text'] || r['stat text'], 8);
    const dropText = cleanPoE2WikiText(r['drop text']).replace(/\n/g, ' ').trim();
    const rec: WikiItemRecord = {
      name,
      baseItem: cleanPoE2WikiText(r['base item']) || undefined,
      classId: r['class id'] ?? undefined,
      rarity: 'Unique',
      dropEnabled: r['drop enabled'] !== '0',
      isDropRestricted: r['is drop restricted'] === '1',
      dropText: dropText || undefined,
      description: cleanPoE2WikiText(r.description).replace(/\n/g, ' ').trim() || undefined,
      stats,
    };
    uniquesByName.set(name.toLowerCase(), rec);
  }

  for (const r of generalItemRows) {
    const name = cleanPoE2WikiText(r.name);
    if (!name) continue;
    const key = name.toLowerCase();
    const desc = cleanPoE2WikiText(r.description).replace(/\n/g, ' ').trim();
    const help = cleanPoE2WikiText(r['help text']).replace(/\n/g, ' ').trim();
    const stats = splitWikiStatLines(r['stat text'], 6);
    if (!desc && stats.length === 0) continue;
    if (!itemsByName.has(key)) {
      itemsByName.set(key, {
        name,
        classId: r['class id'] ?? undefined,
        rarity: r.rarity ?? undefined,
        description: desc || undefined,
        helpText: help || undefined,
        stats,
      });
    }
  }

  for (const r of passiveRows) {
    const name = cleanPoE2WikiText(r.name);
    if (!name) continue;
    const stats = splitWikiStatLines(r['stat text'], 6);
    if (stats.length === 0) continue;
    const key = name.toLowerCase();
    if (!passivesByName.has(key)) {
      passivesByName.set(key, {
        name,
        stats,
        isKeystone: r['is keystone'] === '1',
      });
    }
  }

  console.log(
    `[sync-gamedata] Enriched from PoE 2 Wiki: ${uniquesByName.size} Uniques, ${itemsByName.size} Items/Gems/Currencies, ${passivesByName.size} Passives.`
  );
  return { uniquesByName, itemsByName, passivesByName };
}

async function run(): Promise<void> {
  console.log(`[sync-gamedata] Syncing PoE 2 exact multi-language data (Patch ${PATCH_VERSION})...`);
  await fs.mkdir(PUBLIC_DATA_DIR, { recursive: true });
  await fs.mkdir(LOCALES_DIR, { recursive: true });

  // 1) Fetch supplementary icons + Exiled-Exchange-2 exact items/stats + RePoE PoE 2 crafting bases & mods + PoE 2 Wiki metadata
  const [
    iconByEn,
    ee2ItemsByLocale,
    ee2StatsByLocale,
    gggStatsEn,
    gggStatsLocalized,
    repoeBases,
    repoeMods,
    wikiEnrichment,
  ] = await Promise.all([
    fetchSupplementaryIcons(),
    Promise.all(
      LOCALE_CONFIG.map(async (cfg) => ({
        lang: cfg.lang,
        rows: parseNdjson<Ee2ItemRow>(
          await tryFetchText(`${EE2_RAW_BASE}/${cfg.ee2Dir}/items.ndjson`)
        ),
      }))
    ),
    Promise.all(
      LOCALE_CONFIG.map(async (cfg) => ({
        lang: cfg.lang,
        rows: parseNdjson<Ee2StatRow>(
          await tryFetchText(`${EE2_RAW_BASE}/${cfg.ee2Dir}/stats.ndjson`)
        ),
      }))
    ),
    tryFetchJson<Trade2StatsResponse>('https://www.pathofexile.com/api/trade2/data/stats'),
    Promise.all(
      LOCALE_CONFIG.map(async (cfg) => ({
        cfg,
        res: await tryFetchJson<Trade2StatsResponse>(`${cfg.gggHost}/api/trade2/data/stats`),
      }))
    ),
    tryFetchJson<Record<string, RePoEBaseItem>>(
      'https://repoe-fork.github.io/poe2/base_items.json'
    ),
    tryFetchJson<Record<string, RePoEMod>>('https://repoe-fork.github.io/poe2/mods.json'),
    fetchPoE2WikiEnrichment(),
  ]);

  const now = new Date().toISOString();

  const entriesByKey = new Map<string, DictionaryEntry>();
  const usedIds = new Set<string>();
  const localeMaps: Record<Exclude<GameLanguageCode, 'en'>, Record<string, string>> = {
    'pt-BR': {},
    es: {},
    de: {},
    fr: {},
    ru: {},
    ja: {},
  };

  // Seed curated entries first (keeps stable IDs for economy/crafting links & detailed descriptions)
  for (const entry of CURATED_DICTIONARY) {
    const key = `${entry.category}:${entry.en.toLowerCase()}`;
    entriesByKey.set(key, {
      ...entry,
      iconUrl: iconByEn.get(entry.en.toLowerCase()) ?? entry.iconUrl,
    });
    usedIds.add(entry.id);
    localeMaps['pt-BR'][entry.id] = entry.pt;
  }

  // Also index by English name alone for enriching curated entries with exact translations/icons
  const curatedByEn = new Map<string, DictionaryEntry>();
  for (const e of entriesByKey.values()) {
    curatedByEn.set(e.en.toLowerCase(), e);
  }

  // 2) Merge Exiled-Exchange-2 exact `refName ↔ name` items + official icons
  let ee2Imported = 0;
  for (const { lang, rows } of ee2ItemsByLocale) {
    for (const row of rows) {
      if (!row.refName || !row.name) continue;
      const category = classifyEe2Item(row);
      if (!category) continue;

      const enName = row.refName.trim();
      const locName = row.name.trim();
      const key = `${category}:${enName.toLowerCase()}`;
      const iconUrl = normalizeIconUrl(row.icon) ?? iconByEn.get(enName.toLowerCase());

      let entry = entriesByKey.get(key) ?? curatedByEn.get(enName.toLowerCase());
      if (!entry) {
        let id = slugifyId(
          category === 'unique'
            ? 'u'
            : category === 'currency'
            ? 'c'
            : category === 'base'
            ? 'b'
            : 'g',
          enName
        );
        if (usedIds.has(id)) {
          id = `${id}-${category.slice(0, 2)}`;
        }
        if (usedIds.has(id)) continue;

        entry = {
          id,
          en: enName,
          pt: lang === 'pt-BR' ? locName : enName,
          category,
          rarity:
            category === 'unique'
              ? 'unique'
              : category === 'currency'
              ? 'currency'
              : category === 'skill_gem' || category === 'support_gem'
              ? 'gem'
              : 'normal',
          baseTypeEn: row.unique?.base,
          descriptionEn:
            category === 'unique'
              ? `Unique ${row.unique?.base ?? 'Item'} in Path of Exile 2.`
              : category === 'skill_gem'
              ? 'Path of Exile 2 Skill / Spirit Gem.'
              : category === 'support_gem'
              ? 'Path of Exile 2 Support Gem.'
              : category === 'currency'
              ? 'Path of Exile 2 Currency / Crafting item.'
              : 'Path of Exile 2 Base Item.',
          iconUrl,
        };
        entriesByKey.set(key, entry);
        usedIds.add(id);
        ee2Imported++;
      } else if (!entry.iconUrl && iconUrl) {
        entry.iconUrl = iconUrl;
      }

      if (iconUrl && !iconByEn.has(enName.toLowerCase())) {
        iconByEn.set(enName.toLowerCase(), iconUrl);
      }

      localeMaps[lang][entry.id] = locName;
      if (lang === 'pt-BR') {
        entry.pt = locName;
      }
    }
  }

  // 3) Extract inherent weapon skills ("Grants Skill: Spear Throw" ↔ "Concede Habilidade: Arremessar Lança")
  let inherentSkillsImported = 0;
  for (const { lang, rows } of ee2StatsByLocale) {
    for (const row of rows) {
      if (!row.ref || !row.ref.startsWith('Grants Skill: ')) continue;
      const enSkill = row.ref.replace(/^Grants Skill:\s*/i, '').trim();
      if (!enSkill || enSkill.includes('#')) continue;
      const rawLoc = row.matchers?.[0]?.string ?? '';
      const locSkill = rawLoc.includes(':') ? rawLoc.split(':').slice(1).join(':').trim() : '';
      if (!locSkill) continue;

      const key = `skill_gem:${enSkill.toLowerCase()}`;
      let entry = entriesByKey.get(key);
      if (!entry) {
        const id = slugifyId('gs', enSkill);
        if (usedIds.has(id)) continue;
        entry = {
          id,
          en: enSkill,
          pt: lang === 'pt-BR' ? locSkill : enSkill,
          category: 'skill_gem',
          rarity: 'gem',
          descriptionEn: 'Inherent Weapon / Equipment Skill in Path of Exile 2.',
          iconUrl: iconByEn.get(enSkill.toLowerCase()),
        };
        entriesByKey.set(key, entry);
        usedIds.add(id);
        inherentSkillsImported++;
      }
      localeMaps[lang][entry.id] = locSkill;
      if (lang === 'pt-BR') entry.pt = locSkill;
    }
  }

  // 4) Extract all 960+ official GGG PoE 2 Passive Notables via stable hash ID `stat_2954116742|<hash>`
  const enPassives = new Map<string, string>();
  for (const g of gggStatsEn?.result ?? []) {
    for (const e of g.entries) {
      if (e.id.includes('stat_2954116742|')) {
        const hash = e.id.split('|')[1];
        const name = e.text.replace(/^Allocates\s+/i, '').trim();
        if (hash && name && !name.includes('#')) {
          enPassives.set(hash, name);
        }
      }
    }
  }

  let passivesImported = 0;
  const passiveIdByHash = new Map<string, string>();
  for (const [hash, enName] of enPassives) {
    const key = `notable:${enName.toLowerCase()}`;
    let entry = entriesByKey.get(key);
    if (!entry) {
      const id = `not-${hash}`;
      if (usedIds.has(id)) continue;
      entry = {
        id,
        en: enName,
        pt: enName,
        category: 'notable',
        descriptionEn: 'Path of Exile 2 Passive Tree Notable.',
      };
      entriesByKey.set(key, entry);
      usedIds.add(id);
      passivesImported++;
    }
    passiveIdByHash.set(hash, entry.id);
  }

  for (const { cfg, res } of gggStatsLocalized) {
    for (const g of res?.result ?? []) {
      for (const e of g.entries) {
        if (!e.id.includes('stat_2954116742|')) continue;
        const hash = e.id.split('|')[1];
        const entryId = passiveIdByHash.get(hash);
        if (!entryId) continue;
        let loc = e.text.replace(cfg.allocPrefixRegex, '').trim();
        if (cfg.allocSuffixRegex) {
          loc = loc.replace(cfg.allocSuffixRegex, '').trim();
        }
        if (loc) {
          localeMaps[cfg.lang][entryId] = loc;
          if (cfg.lang === 'pt-BR') {
            const enName = enPassives.get(hash);
            const target = enName ? entriesByKey.get(`notable:${enName.toLowerCase()}`) : undefined;
            if (target) target.pt = loc;
          }
        }
      }
    }
  }

  // 5) Build full PoE 2 Crafting Classes, Bases & Mod Pools from RePoE PoE 2 (fallback to curated if offline)
  const ptByEn = new Map<string, string>();
  for (const e of entriesByKey.values()) {
    const ptName = localeMaps['pt-BR'][e.id] ?? e.pt;
    if (ptName) ptByEn.set(e.en.toLowerCase(), ptName);
  }

  let finalItemClasses: CraftingItemClass[];
  let finalModGroups: CraftingModGroup[];

  if (repoeBases && repoeMods) {
    const repoeBuilt = buildCraftingFromRePoE(repoeBases, repoeMods, iconByEn, ptByEn);
    finalItemClasses = repoeBuilt.itemClasses;
    finalModGroups = repoeBuilt.modGroups;

    // Link dictionary base items to their exact Crafting Helper itemClassId + real stats/implicits!
    const baseMetaByLower = new Map<
      string,
      {
        classId: string;
        classEn: string;
        baseId: string;
        dropLevel: number;
        implicitEn?: string;
        reqSummary?: string;
      }
    >();
    for (const cls of finalItemClasses) {
      for (const b of cls.bases) {
        const reqParts: string[] = [];
        if (b.requirements?.level) reqParts.push(`Lvl ${b.requirements.level}`);
        if (b.requirements?.str) reqParts.push(`${b.requirements.str} Str`);
        if (b.requirements?.dex) reqParts.push(`${b.requirements.dex} Dex`);
        if (b.requirements?.int) reqParts.push(`${b.requirements.int} Int`);
        baseMetaByLower.set(b.en.toLowerCase(), {
          classId: cls.id,
          classEn: cls.en,
          baseId: b.id,
          dropLevel: b.dropLevel,
          implicitEn: b.implicitEn,
          reqSummary: reqParts.length > 0 ? reqParts.join(', ') : undefined,
        });
      }
    }
    for (const e of entriesByKey.values()) {
      if (e.category === 'base') {
        const hit = baseMetaByLower.get(e.en.toLowerCase());
        if (hit) {
          e.itemClass = hit.classId;
          e.dropLevel = hit.dropLevel;
          if (hit.implicitEn) e.implicitEn = hit.implicitEn;
          const descParts = [`${hit.classEn} • Drop Lvl ${hit.dropLevel}`];
          if (hit.implicitEn) descParts.push(`Implicit: ${hit.implicitEn}`);
          else if (hit.reqSummary) descParts.push(`Req: ${hit.reqSummary}`);
          if (e.descriptionEn === 'Path of Exile 2 Base Item.' || !e.descriptionEn) {
            e.descriptionEn = descParts.join(' • ');
          }
        }
      }
    }

    const totalBases = finalItemClasses.reduce((sum, c) => sum + c.bases.length, 0);
    console.log(
      `[sync-gamedata] Built full RePoE PoE 2 crafting DB: ${finalItemClasses.length} item classes, ${totalBases} real bases, ${finalModGroups.length} mod groups.`
    );
  } else {
    const classFallbackIcon: Record<string, string | undefined> = {
      wand: iconByEn.get('attuned wand') ?? iconByEn.get('siphoning wand'),
      quarterstaff: iconByEn.get('expert gothic quarterstaff') ?? iconByEn.get('pillar of the caged god'),
      bow: iconByEn.get('expert dualstring bow') ?? iconByEn.get('widowhail'),
      crossbow: iconByEn.get('expert dyad crossbow') ?? iconByEn.get('iron rune'),
      body_armour: iconByEn.get("expert hexer's robe") ?? iconByEn.get('morior invictus'),
      focus: iconByEn.get('expert plumed focus') ?? iconByEn.get('soul core of azcapa'),
      ring: iconByEn.get('breach ring') ?? iconByEn.get('dream fragments'),
      amulet: iconByEn.get('stellar amulet') ?? iconByEn.get('astramentis'),
    };
    finalItemClasses = CRAFTING_ITEM_CLASSES.map((cls) => ({
      ...cls,
      iconUrl: classFallbackIcon[cls.id],
      bases: cls.bases.map((base) => ({
        ...base,
        iconUrl: iconByEn.get(base.en.toLowerCase()) ?? classFallbackIcon[cls.id],
      })),
    }));
    finalModGroups = CRAFTING_MOD_GROUPS;
  }

  const enrichedSpecialMods: CraftingSpecialModifier[] = CRAFTING_SPECIAL_MODIFIERS.map((mod) => ({
    ...mod,
    iconUrl: iconByEn.get(mod.en.toLowerCase()),
  }));

  // 6) Apply PoE 2 Wiki enrichment (real descriptions, stats, Unique drop sources & Orb of Chance eligibility)
  const GENERIC_DESCS = new Set([
    'Path of Exile 2 Base Item.',
    'Path of Exile 2 Currency / Crafting item.',
    'Path of Exile 2 Skill / Spirit Gem.',
    'Path of Exile 2 Support Gem.',
    'Path of Exile 2 Passive Tree Notable.',
  ]);
  const NON_CHANCEABLE_UNIQUE_CLASSES = new Set([
    'Jewel',
    'Relic',
    'Waystone',
    'Map',
    'Tablet',
    'MapFragment',
    'UniqueFragment',
    'Quiver',
  ]);
  // Note: Quivers ARE chanceable in PoE 2 — only non-equippable relics/tablets/fragments/waystones cannot be chanced
  NON_CHANCEABLE_UNIQUE_CLASSES.delete('Quiver');

  let wikiEnrichedCount = 0;
  let chanceableUniqueCount = 0;
  let dropOnlyUniqueCount = 0;

  for (const e of entriesByKey.values()) {
    const lower = e.en.toLowerCase();

    if (e.category === 'unique') {
      const w = wikiEnrichment.uniquesByName.get(lower);
      if (w) {
        if (w.baseItem) e.baseTypeEn = w.baseItem;
        if (w.stats.length > 0) {
          e.statsEn = w.stats;
          if (!e.descriptionEn || e.descriptionEn.startsWith('Unique ')) {
            e.descriptionEn = w.stats.slice(0, 2).join(' • ');
          }
        } else if (w.description && (!e.descriptionEn || e.descriptionEn.startsWith('Unique '))) {
          e.descriptionEn = w.description;
        }

        const hasDropRestriction =
          Boolean(w.isDropRestricted) ||
          w.dropEnabled === false ||
          (w.dropText ? /drops from|only|cannot be chanced|vendor|corrupt|trial of|breach|ritual|delirium|expedition|pinnacle|arbiter/i.test(w.dropText) : false);
        const nonChanceClass = Boolean(
          w.classId && NON_CHANCEABLE_UNIQUE_CLASSES.has(w.classId)
        );
        const isChanceable = !hasDropRestriction && !nonChanceClass && Boolean(e.baseTypeEn);
        e.chanceable = isChanceable;

        if (isChanceable) chanceableUniqueCount++;
        else dropOnlyUniqueCount++;

        if (w.dropText) {
          e.acquisitionEn = w.dropText;
        } else if (isChanceable && e.baseTypeEn) {
          e.acquisitionEn = `World Drop • Can be obtained with an Orb of Chance on a Normal ${e.baseTypeEn}.`;
        } else if (w.dropEnabled === false) {
          e.acquisitionEn = 'Cannot drop naturally (special recipe, corruption, or event-only).';
        } else {
          e.acquisitionEn = 'Drop-restricted Unique — cannot be obtained with an Orb of Chance.';
        }
        wikiEnrichedCount++;
      }
      continue;
    }

    if (e.category === 'notable' || e.category === 'keystone') {
      const p = wikiEnrichment.passivesByName.get(lower);
      if (p) {
        e.statsEn = p.stats;
        if (GENERIC_DESCS.has(e.descriptionEn) || !e.descriptionEn) {
          e.descriptionEn = p.stats.slice(0, 2).join(' • ');
        }
        wikiEnrichedCount++;
      }
      continue;
    }

    const wItem = wikiEnrichment.itemsByName.get(lower);
    if (wItem) {
      // Fix misclassified PoE 2 crafting currencies (e.g. Abyssal Bones / Collarbones / Ribs / Jawbones)
      if (
        e.category === 'base' &&
        wItem.classId &&
        (wItem.classId === 'StackableCurrency' ||
          wItem.classId === 'DelveStackableSocketableCurrency' ||
          wItem.classId === 'Currency')
      ) {
        e.category = 'currency';
        e.rarity = 'currency';
      }
      if (wItem.stats.length > 0) {
        e.statsEn = wItem.stats;
      }
      if (GENERIC_DESCS.has(e.descriptionEn) || !e.descriptionEn) {
        if (wItem.description) {
          e.descriptionEn = wItem.description;
        } else if (wItem.stats.length > 0) {
          e.descriptionEn = wItem.stats.slice(0, 2).join(' • ');
        } else if (wItem.helpText) {
          e.descriptionEn = wItem.helpText;
        }
      }
      wikiEnrichedCount++;
    }
  }

  console.log(
    `[sync-gamedata] Applied real PoE 2 descriptions/metadata to ${wikiEnrichedCount} entries (${chanceableUniqueCount} chanceable Uniques, ${dropOnlyUniqueCount} drop-only Uniques).`
  );

  const entries = Array.from(entriesByKey.values());
  const supportedLocales: GameLanguageCode[] = ['pt-BR', 'es', 'de', 'fr', 'ru', 'ja', 'en'];

  const dictionary: DictionaryDataset = {
    game: 'Path of Exile 2',
    patch: PATCH_VERSION,
    updatedAt: now,
    supportedLocales,
    entries,
  };

  const crafting: CraftingDataset = {
    game: 'Path of Exile 2',
    patch: PATCH_VERSION,
    updatedAt: now,
    availableTags: [
      'Life',
      'Fire',
      'Cold',
      'Lightning',
      'Chaos',
      'Caster',
      'Attack',
      'Defence',
      'Speed',
      'Critical',
      'Attributes',
    ],
    itemClasses: finalItemClasses,
    modGroups: finalModGroups,
    specialModifiers: enrichedSpecialMods,
  };

  const metaPath = path.join(PUBLIC_DATA_DIR, 'meta.json');
  let existingMeta: Partial<MetaData> = {};
  try {
    existingMeta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as Partial<MetaData>;
  } catch {
    // first run
  }

  const meta: MetaData = {
    game: 'Path of Exile 2',
    patch: PATCH_VERSION,
    activeLeague: existingMeta.activeLeague ?? 'conquerors-of-wraeclast',
    availableLeagues: existingMeta.availableLeagues ?? [
      {
        id: 'Conquerors of Wraeclast',
        slug: 'conquerors-of-wraeclast',
        name: 'Conquerors of Wraeclast',
        isChallenge: true,
        isHardcore: false,
      },
      {
        id: 'Standard',
        slug: 'standard',
        name: 'Standard',
        isChallenge: false,
        isHardcore: false,
      },
    ],
    supportedLocales,
    gamedataUpdatedAt: now,
    economyUpdatedAt: existingMeta.economyUpdatedAt ?? now,
    sources: {
      leagues: `${POE2SCOUT_API_BASE}/Leagues`,
      economy: POE2SCOUT_API_BASE,
      gamedata: 'Exiled-Exchange-2 PoE 2 + pathofexile.com/api/trade2/data + poe2scout.com',
    },
  };

  await Promise.all([
    fs.writeFile(
      path.join(PUBLIC_DATA_DIR, 'dictionary-pt-en.json'),
      JSON.stringify(dictionary) + '\n',
      'utf-8'
    ),
    fs.writeFile(
      path.join(PUBLIC_DATA_DIR, 'crafting-mods.json'),
      JSON.stringify(crafting) + '\n',
      'utf-8'
    ),
    fs.writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf-8'),
    ...LOCALE_CONFIG.map(({ lang }) => {
      const payload: LocaleMapDataset = {
        game: 'Path of Exile 2',
        lang,
        patch: PATCH_VERSION,
        updatedAt: now,
        names: localeMaps[lang],
      };
      return fs.writeFile(
        path.join(LOCALES_DIR, `${lang}.json`),
        JSON.stringify(payload) + '\n',
        'utf-8'
      );
    }),
  ]);

  const withIcons = entries.filter((e) => Boolean(e.iconUrl)).length;
  console.log(
    `[sync-gamedata] Done: ${entries.length} entries (${ee2Imported} EE2 items, ${inherentSkillsImported} inherent skills, ${passivesImported} passives; ${withIcons} with official PoE 2 icons).`
  );
}

run().catch((err) => {
  console.error('[sync-gamedata] Fatal error:', err);
  process.exit(1);
});
