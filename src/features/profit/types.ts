export type RiskTier = 'entry' | 'intermediate' | 'high-end';

export interface CraftStep {
  order: number;
  action: string; // e.g. "Transmute + Augment"
  currencyId: string; // Compatible with economy/{league}.json (e.g. "curr-exalted-orb" or "exalted-orb")
  currencyQtyPerTry: number; // Quantity spent per attempt
  consumesBaseOnFail?: boolean; // When true on Step 1, base cost multiplies by E[N_1] (EV) and N_90,1 (P90)
  resetsToStep1OnFail?: boolean; // When true on Step 2+, failing restarts from Step 1 (conservative cascade)
  targetModGroup?: string; // Reference to modGroup in crafting-mods.json for dynamic weight calculation
  targetModLabelContains?: string; // Disambiguates multi-element groups (e.g. "Lightning Spell Skills")
  targetMaxTier?: number; // Counts only tiers <= targetMaxTier (e.g. 1 for T1 only, 2 for T1-T2)
  fallbackHitChance?: number; // Probability (0..1) if dynamic weight is unavailable
  instructionEn?: string; // Clear English instruction
  instructionPt: string; // Clear PT-BR instruction
  stopConditionEn?: string; // Stop / discard / sell-halfway rule (EN)
  stopConditionPt: string; // Stop / discard / sell-halfway rule (PT-BR)
}

export interface ProfitBlueprint {
  id: string;
  patch: string; // e.g. "1.0.0"
  titlePt: string;
  titleEn: string;
  tier: RiskTier;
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
  sellPriceExalted: number | null;
  baseCostExalted?: number | null;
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

export interface CraftStepMetrics {
  step: CraftStep;
  hitChance: number; // 0..1
  probabilitySource: 'dynamic_weight' | 'fallback';
  expectedTries: number; // E[N_i] = 1 / p_i
  p90Tries: number; // N_{90,i}
  currencyUnitCostExalted: number;
  currencyNameEn: string;
  currencyIconUrl?: string;
  costPerTryExalted: number;
  evStepCostExalted: number;
  p90StepCostExalted: number;
  targetWeightUsed?: number;
  poolWeightUsed?: number;
  matchedModLabel?: string;
  matchedTierSummary?: string;
}

export interface ProfitBlueprintMetrics {
  blueprint: ProfitBlueprint;
  baseCostExalted: number;
  baseConsumedOnStep1Fail: boolean;
  evCostExalted: number;
  p90BudgetExalted: number;
  sellPriceExalted: number | null;
  isManualPriceOverride: boolean;
  priceSourceKind: PriceSourceKind;
  netProfitExalted: number | null;
  roiPercent: number | null;
  stepMetrics: CraftStepMetrics[];
  sampleSize: number | null;
  priceUpdatedAt: string | null;
}

export type BudgetRiskMode = 'p90' | 'ev';
export type ProfitSortKey = 'profit' | 'roi' | 'cost';
