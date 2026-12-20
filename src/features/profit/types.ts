export type RiskTier = 'entry' | 'intermediate' | 'high-end';

export type EntryStrategy = 'white-base' | 'magic-essence' | 'omen-craft' | 'midgame';

export type CraftRouteKind = 'white-base' | 'magic-essence' | 'semi-rare-omen' | 'buy-direct';

export interface BlueprintAlternativeRoute {
  id: string; // e.g. "white-base" | "magic-essence" | "semi-rare-omen"
  kind: Exclude<CraftRouteKind, 'buy-direct'>;
  labelEn: string;
  labelPt: string;
  entryRarity: 'normal' | 'magic' | 'rare';
  boughtMagicModGroup?: string;
  baseCostExaltedFallback: number;
  baseTradeFilter?: TradeQueryFilterSpec;
  steps: CraftStep[];
}

export type SalvageKind =
  | 'reforge-3to1'
  | 'salvage-bench'
  | 'disenchant'
  | 'liquidate-market'
  | 'keep-as-is';

export interface StepCurrencyInput {
  currencyId: string;
  qtyPerTry: number;
}

export interface CraftStep {
  order: number;
  action: string; // e.g. "Transmute + Augment"
  currencyId: string; // Primary currency compatible with economy/{league}.json (e.g. "curr-exalted-orb" or "essence-greater-body")
  currencyQtyPerTry: number; // Quantity of primary currency spent per attempt
  extraCurrencies?: StepCurrencyInput[]; // Paired currencies consumed in the same attempt (e.g. Chaos Orb with Omen of Whittling, Exalted Orb with Exaltation Omen, Regal with Exalted)
  rollsPerTry?: number; // Independent affix rolls per attempt when targetModGroup is set (e.g. 2-3 slams -> 1 - (1 - p)^q)
  consumesBaseOnFail?: boolean; // When true on Step 1, base cost multiplies by attempts
  reforgeThreeToOne?: boolean; // When true with consumesBaseOnFail, Reforging Bench 3-to-1 recovers 1/3 of failed bases
  resetsToStep1OnFail?: boolean; // When true on Step 2+, failing restarts from Step 1 (conservative cascade)
  salvageRecoveryRate?: number; // Fraction (0..0.75) of prior invested cycle cost recovered by reselling rejected crafts when resetsToStep1OnFail is true
  targetModGroup?: string; // Reference to modGroup in crafting-mods.json for dynamic weight calculation
  targetModLabelContains?: string; // Disambiguates multi-element groups (supports "|" OR list)
  targetMaxTier?: number; // Counts only tiers <= targetMaxTier (e.g. 1 for T1 only, 2 for T1-T2)
  fallbackHitChance?: number; // Probability (0..1) if dynamic weight is unavailable
  instructionEn?: string; // Clear English instruction
  instructionPt: string; // Clear PT-BR instruction
  stopConditionEn?: string; // Stop / discard / sell-halfway rule (EN)
  stopConditionPt: string; // Stop / discard / sell-halfway rule (PT-BR)
  salvageKind?: SalvageKind; // Best loss-mitigation action for rejected pieces
  salvageNoteEn?: string; // Short salvage tip (EN)
  salvageNotePt?: string; // Short salvage tip (PT-BR)
}

export interface TradeStatFilter {
  id: string;
  min?: number;
}

export interface TradeStatGroup {
  type: 'and' | 'count';
  min?: number;
  filters: TradeStatFilter[];
}

export interface TradeQueryFilterSpec {
  rarity?: 'normal' | 'magic' | 'rare';
  minIlvl?: number;
  minEs?: number;
  minArmour?: number;
  minEvasion?: number;
  minPdps?: number;
  statGroups?: TradeStatGroup[];
}

export interface ProfitBlueprint {
  id: string;
  patch: string; // e.g. "1.0.0"
  titlePt: string;
  titleEn: string;
  tier: RiskTier;
  entryStrategy?: EntryStrategy;
  entryRarity?: 'normal' | 'magic' | 'rare';
  boughtMagicModGroup?: string; // Mod group already present on a purchased Magic base (validated against Step 1 Essence collision)
  whiteTradeFilter?: TradeQueryFilterSpec; // Exact PoE 2 Trade 2 filter for Normal (white) base
  magicTradeFilter?: TradeQueryFilterSpec; // Exact PoE 2 Trade 2 filter for purchasing the Magic Base
  semiRareTradeFilter?: TradeQueryFilterSpec; // Exact PoE 2 Trade 2 filter for Semi-Finished Rare base
  rareTradeFilter?: TradeQueryFilterSpec; // Exact PoE 2 Trade 2 filter for pricing comparable Finished Rares
  routes?: BlueprintAlternativeRoute[]; // Multi-route options compared automatically to pick the optimal path
  metaBuilds?: string[]; // Popular Patch 1.0 meta builds demanding this item
  metaSource?: string; // e.g. "Maxroll PoE 2 1.0 Meta"
  itemClassId?: string; // Matches crafting-mods.json itemClasses[].id (for Forge shortcut)
  baseId?: string; // Matches crafting-mods.json bases[].id
  baseItemEn: string; // e.g. "Attuned Wand"
  baseItemPt: string; // e.g. "Varinha Ajustada"
  minIlvl: number;
  baseCostExaltedFallback: number;
  targetModsEn: string[]; // Desired final mods (display + trade reference)
  tradeQueryUrl: string; // Pre-filtered official PoE 2 Trade URL
  steps: CraftStep[];
  isCustom?: boolean; // true if user-created in localStorage
  manualSellPriceExalted?: number; // Optional default sell price for user-created blueprints
}

export interface ProfitPriceEntry {
  blueprintId: string;
  sellPriceExalted: number | null; // Conservative 90% median sell price (flipping target)
  medianSellExalted?: number | null; // Raw anti-price-fixer median ask (Buy Direct benchmark)
  lowestSellExalted?: number | null;
  baseCostExalted?: number | null; // Primary route base cost (backward compat)
  /** Live median prices for each route's starting base, keyed by route kind ('white-base' | 'magic-essence' | 'semi-rare-omen'). */
  routeBasePricesExalted?: Partial<Record<Exclude<CraftRouteKind, 'buy-direct'>, number | null>>;
  routeBaseCounts?: Partial<Record<Exclude<CraftRouteKind, 'buy-direct'>, number>>;
  liquidity?: LiquidityTier;
  uniqueSellerCount?: number;
  medianListingAgeHours?: number | null;
  statusUsed?: 'securable' | 'available' | 'online';
  tradeSearchUrl?: string;
  sampleSize: number;
  updatedAt: string;
  source?: string;
}

export interface LeagueProfitPricesDataset {
  league: string;
  leagueSlug: string;
  updatedAt: string;
  prices: Record<string, ProfitPriceEntry>;
}

export type PriceSourceKind =
  | 'live_trade'
  | 'manual_override'
  | 'estimated_baseline'
  | 'unset';

export interface StepCurrencyMetric {
  currencyId: string;
  nameEn: string;
  qtyPerTry: number;
  unitCostExalted: number;
  iconUrl?: string;
}

export interface CraftStepMetrics {
  step: CraftStep;
  hitChance: number; // 0..1
  probabilitySource: 'dynamic_weight' | 'fallback';
  expectedTries: number; // E[N_i] = 1 / p_i
  p50Tries: number; // Median tries N_{50,i}
  p90Tries: number; // N_{90,i}
  currencyUnitCostExalted: number;
  currencyNameEn: string;
  currencyIconUrl?: string;
  currencyBreakdown: StepCurrencyMetric[];
  costPerTryExalted: number;
  evStepCostExalted: number;
  p50StepCostExalted: number;
  p90StepCostExalted: number;
  targetWeightUsed?: number;
  poolWeightUsed?: number;
  matchedModLabel?: string;
  matchedTierSummary?: string;
}

export type LiquidityTier = 'low' | 'medium' | 'high';

export interface MarketValidationSnapshot {
  available: boolean;
  reason?: string;
  retryAfterSeconds?: number;
  league: string;
  baseItemEn: string;
  rarity: 'normal' | 'magic' | 'rare';
  minIlvl: number;
  lowestListingExalted: number | null;
  medianExalted: number | null;
  conservativeSellExalted: number | null;
  listingCount: number;
  uniqueSellerCount?: number;
  medianListingAgeHours?: number | null;
  statusUsed?: 'securable' | 'available' | 'online';
  fxSource?: 'poe2scout_live' | 'fallback';
  liquidity: LiquidityTier;
  tradeSearchUrl?: string;
  checkedAt: string;
  cached?: boolean;
}

export interface EvaluatedRouteOption {
  id: string;
  kind: CraftRouteKind;
  labelEn: string;
  labelPt: string;
  entryRarity: 'normal' | 'magic' | 'rare';
  baseTradeFilter?: TradeQueryFilterSpec;
  baseCostExalted: number;
  basePriceSource: 'live_trade' | 'manual_override' | 'fallback';
  evCostExalted: number;
  p50CostExalted: number;
  p90BudgetExalted: number;
  netProfitExalted: number | null;
  roiPercent: number | null;
  profitProbabilityPercent: number | null;
  isOptimal: boolean;
  isBestCraftingRoute: boolean;
  stepMetrics: CraftStepMetrics[];
  baseConsumedOnStep1Fail: boolean;
  usesReforgeRecycling: boolean;
  cascadesOnStep2Fail: boolean;
  cascadeMultiplierEv: number;
  evBaseComponentExalted: number;
  evStepsComponentExalted: number;
  evSalvageCreditExalted: number;
}

export interface ProfitBlueprintMetrics {
  blueprint: ProfitBlueprint;
  activeRouteId: string;
  activeRouteKind: CraftRouteKind;
  activeRouteLabelEn: string;
  activeRouteLabelPt: string;
  optimalRouteKind: CraftRouteKind;
  optimalRouteLabelEn: string;
  optimalRouteLabelPt: string;
  buyDirectBeatsCrafting: boolean;
  buyDirectAskExalted: number | null;
  evaluatedRoutes: EvaluatedRouteOption[];
  liquidity?: LiquidityTier;
  medianListingAgeHours?: number | null;
  uniqueSellerCount?: number;
  statusUsed?: 'securable' | 'available' | 'online';
  syncedTradeSearchUrl?: string;
  baseCostExalted: number;
  basePriceSource: 'live_trade' | 'manual_override' | 'fallback';
  hasUnverifiedBaseWarning: boolean;
  isManualBaseOverride: boolean;
  baseConsumedOnStep1Fail: boolean;
  usesReforgeRecycling: boolean;
  cascadesOnStep2Fail: boolean;
  cascadeMultiplierEv: number;
  evBaseComponentExalted: number;
  evStepsComponentExalted: number;
  evSalvageCreditExalted: number;
  evCostExalted: number;
  p50CostExalted: number;
  p90BudgetExalted: number;
  sellPriceExalted: number | null;
  isManualPriceOverride: boolean;
  priceSourceKind: PriceSourceKind;
  netProfitExalted: number | null;
  roiPercent: number | null;
  profitProbabilityPercent: number | null; // P(total cost < sellPrice) * 100 for a single run
  stepMetrics: CraftStepMetrics[];
  sampleSize: number | null;
  priceUpdatedAt: string | null;
}

export type BudgetRiskMode = 'p90' | 'ev';
export type ProfitSortKey = 'profit' | 'roi' | 'cost';
