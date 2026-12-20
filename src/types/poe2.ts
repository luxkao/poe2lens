export type GameLanguageCode = 'pt-BR' | 'es' | 'de' | 'fr' | 'ru' | 'ja' | 'en';

export interface GameLanguageOption {
  code: GameLanguageCode;
  shortLabel: string;
  label: string;
  tesseractLang: string;
}

export const GAME_LANGUAGES: GameLanguageOption[] = [
  { code: 'pt-BR', shortLabel: 'PT-BR', label: 'Português (BR)', tesseractLang: 'por' },
  { code: 'es', shortLabel: 'ES', label: 'Español', tesseractLang: 'spa' },
  { code: 'de', shortLabel: 'DE', label: 'Deutsch', tesseractLang: 'deu' },
  { code: 'fr', shortLabel: 'FR', label: 'Français', tesseractLang: 'fra' },
  { code: 'ru', shortLabel: 'RU', label: 'Русский', tesseractLang: 'rus' },
  { code: 'ja', shortLabel: 'JA', label: '日本語', tesseractLang: 'jpn' },
  { code: 'en', shortLabel: 'EN', label: 'English (No Translation)', tesseractLang: 'eng' },
];

export type DictionaryCategory =
  | 'unique'
  | 'base'
  | 'skill_gem'
  | 'support_gem'
  | 'currency'
  | 'notable'
  | 'keystone'
  | 'quest';

export type CurrencySubCategory =
  | 'orb'
  | 'omen'
  | 'rune'
  | 'soul_core'
  | 'essence'
  | 'catalyst'
  | 'uncut_gem';

export type ItemRarity = 'normal' | 'magic' | 'rare' | 'unique' | 'currency' | 'gem';

export interface DictionaryEntry {
  id: string;
  en: string;
  /** Default PT-BR name kept inline for offline instant fallback */
  pt: string;
  category: DictionaryCategory;
  subCategory?: CurrencySubCategory;
  rarity?: ItemRarity;
  descriptionEn: string;
  descriptionPt?: string;
  /** Real modifier / effect lines (Uniques, Gems, Passives, Runes, etc.) */
  statsEn?: string[];
  /** For Uniques: whether it can be obtained via Orb of Chance on a Normal base */
  chanceable?: boolean;
  /** For Uniques / special items: acquisition or boss/mechanic drop source */
  acquisitionEn?: string;
  /** For Base Items: drop level & fixed implicit */
  dropLevel?: number;
  implicitEn?: string;
  /** For Passive Notables: exact 3 PoE 2 Liquid Emotions required to instill onto an amulet */
  anointEmotionsEn?: [string, string, string];
  itemClass?: string;
  baseTypeEn?: string;
  iconUrl?: string;
  tags?: string[];
}

export interface DictionaryDataset {
  game: 'Path of Exile 2';
  patch: string;
  updatedAt: string;
  supportedLocales: GameLanguageCode[];
  entries: DictionaryEntry[];
}

export interface LocaleMapDataset {
  game: 'Path of Exile 2';
  lang: GameLanguageCode;
  patch: string;
  updatedAt: string;
  /** Maps DictionaryEntry.id -> localized item name in `lang` */
  names: Record<string, string>;
}

export interface LeagueInfo {
  id: string;
  slug: string;
  name: string;
  isChallenge: boolean;
  isHardcore: boolean;
}

export interface MetaData {
  game: 'Path of Exile 2';
  patch: string;
  activeLeague: string;
  availableLeagues: LeagueInfo[];
  supportedLocales: GameLanguageCode[];
  gamedataUpdatedAt: string;
  economyUpdatedAt: string;
  sources: {
    leagues: string;
    economy: string;
    gamedata: string;
  };
}

export interface BaseItemRequirements {
  level?: number;
  str?: number;
  dex?: number;
  int?: number;
}

export interface CraftingBaseItem {
  id: string;
  en: string;
  pt: string;
  dropLevel: number;
  implicitEn?: string;
  implicitPt?: string;
  requirements?: BaseItemRequirements;
  iconUrl?: string;
  /** RePoE base tags used to filter exact spawnable mod pools (e.g. str_armour, int_armour, wand, boots) */
  tags: string[];
}

export interface CraftingItemClass {
  id: string;
  en: string;
  pt: string;
  slotGroup: 'weapon' | 'armour' | 'jewellery';
  iconUrl?: string;
  bases: CraftingBaseItem[];
}

export interface ModTier {
  tier: number;
  nameEn: string;
  namePt: string;
  minIlvl: number;
  weight: number;
  statEn: string;
  statPt: string;
}

export type ModSlot = 'prefix' | 'suffix';

export interface CraftingModGroup {
  id: string;
  modGroup: string;
  slot: ModSlot;
  labelEn: string;
  labelPt: string;
  tags: string[];
  applicableClasses: string[];
  /** Optional RePoE item tags that can spawn this mod (if present, matched against base.tags) */
  spawnTags?: string[];
  /** Exact RePoE item tags explicitly blocking this mod (weight === 0 before positive tags) */
  blockedTags?: string[];
  tiers: ModTier[];
}

export interface CraftingSpecialModifier {
  id: string;
  kind: 'essence' | 'omen';
  en: string;
  pt: string;
  descriptionEn: string;
  iconUrl?: string;
  effect: {
    restrictSlot?: ModSlot;
    forceTag?: string;
    tagWeightBoost?: Record<string, number>;
    doubleRoll?: boolean;
  };
}

export interface CraftingDataset {
  game: 'Path of Exile 2';
  patch: string;
  updatedAt: string;
  availableTags: string[];
  itemClasses: CraftingItemClass[];
  modGroups: CraftingModGroup[];
  specialModifiers: CraftingSpecialModifier[];
}

export type EconomyCategory = 'currency' | 'omen' | 'rune' | 'unique' | 'uncut_gem';

export interface EconomyItem {
  id: string;
  dictionaryId?: string;
  en: string;
  pt: string;
  category: EconomyCategory;
  baseTypeEn?: string;
  iconUrl?: string;
  priceExalted: number;
  priceDivine: number;
  change7d: number;
  sparkline7d: number[];
  volume?: number;
}

export interface LeagueEconomyData {
  game: 'Path of Exile 2';
  league: string;
  leagueSlug: string;
  patch: string;
  updatedAt: string;
  source: string;
  rates: {
    divineInExalted: number;
    divineInChaos: number;
    exaltedInChaos: number;
  };
  items: EconomyItem[];
}

export interface WatchlistItem {
  itemId: string;
  en: string;
  pt: string;
  category: EconomyCategory;
  iconUrl?: string;
  targetPriceExalted?: number;
  /** 'below' triggers when price <= target (buy alert, default); 'above' triggers when price >= target (sell alert) */
  targetDirection?: 'below' | 'above';
  addedAt: string;
}

export interface ScanHistoryItem {
  id: string;
  entryId?: string;
  en: string;
  pt: string;
  category: DictionaryCategory;
  rarity?: ItemRarity;
  iconUrl?: string;
  priceExalted?: number;
  scannedAt: string;
}

export interface PlannerItem {
  id: string;
  economyItemId?: string;
  en: string;
  pt: string;
  category: EconomyCategory | 'custom';
  iconUrl?: string;
  quantity: number;
  manualPriceExalted?: number;
  obtained: boolean;
  notes?: string;
}

export interface BuildPlan {
  id: string;
  name: string;
  createdAt: string;
  items: PlannerItem[];
}

export type AppTab = 'scanner' | 'crafting' | 'glossary' | 'market' | 'planner';
