import type {
  CraftStep,
  CraftStepMetrics,
  LeagueProfitPricesDataset,
  PriceSourceKind,
  ProfitBlueprint,
  ProfitBlueprintMetrics,
} from '../../features/profit/types';
import type { CraftingDataset, EconomyItem, LeagueEconomyData } from '../../types/poe2';
import { getAvailableModsForClass } from '../crafting/oddsCalculator';

/**
 * Fallback prices (in Exalted Orbs) for low-tier vendor/common PoE 2 crafting orbs
 * that may not appear as standalone rows in poe2scout snapshots.
 */
const BASIC_CURRENCY_FALLBACK_EX: Record<string, { nameEn: string; priceEx: number }> = {
  'exalted-orb': { nameEn: 'Exalted Orb', priceEx: 1 },
  'curr-exalted-orb': { nameEn: 'Exalted Orb', priceEx: 1 },
  'orb-of-transmutation': { nameEn: 'Orb of Transmutation', priceEx: 0.05 },
  'curr-orb-of-transmutation': { nameEn: 'Orb of Transmutation', priceEx: 0.05 },
  'orb-of-augmentation': { nameEn: 'Orb of Augmentation', priceEx: 0.08 },
  'curr-orb-of-augmentation': { nameEn: 'Orb of Augmentation', priceEx: 0.08 },
  'regal-orb': { nameEn: 'Regal Orb', priceEx: 1.2 },
  'curr-regal-orb': { nameEn: 'Regal Orb', priceEx: 1.2 },
  'orb-of-alchemy': { nameEn: 'Orb of Alchemy', priceEx: 1.5 },
  'curr-orb-of-alchemy': { nameEn: 'Orb of Alchemy', priceEx: 1.5 },
  'chaos-orb': { nameEn: 'Chaos Orb', priceEx: 15 },
  'curr-chaos-orb': { nameEn: 'Chaos Orb', priceEx: 15 },
  'orb-of-annulment': { nameEn: 'Orb of Annulment', priceEx: 70 },
  'curr-orb-of-annulment': { nameEn: 'Orb of Annulment', priceEx: 70 },
  'vaal-orb': { nameEn: 'Vaal Orb', priceEx: 6 },
  'curr-vaal-orb': { nameEn: 'Vaal Orb', priceEx: 6 },
  'divine-orb': { nameEn: 'Divine Orb', priceEx: 300 },
  'curr-divine-orb': { nameEn: 'Divine Orb', priceEx: 300 },
  'omen-sinistral-exaltation': { nameEn: 'Omen of Sinistral Exaltation', priceEx: 11 },
  'omen-dextral-exaltation': { nameEn: 'Omen of Dextral Exaltation', priceEx: 14 },
  'omen-greater-exaltation': { nameEn: 'Omen of Greater Exaltation', priceEx: 8 },
  'omen-whittling': { nameEn: 'Omen of Whittling', priceEx: 800 },
};

/**
 * Expected attempts under a geometric distribution: E[N] = 1 / p
 */
export function computeExpectedTries(hitChance: number): number {
  const p = Math.min(1, Math.max(0.001, hitChance));
  return 1 / p;
}

/**
 * Unlucky-scenario attempts for 90% statistical confidence (P90):
 *   N_90 = 1                                      if p >= 0.9
 *   N_90 = ceil(ln(1 - 0.90) / ln(1 - p))         if p < 0.9
 */
export function computeP90Tries(hitChance: number): number {
  const p = Math.min(1, Math.max(0.001, hitChance));
  if (p >= 0.9) return 1;
  return Math.max(1, Math.ceil(Math.log(1 - 0.9) / Math.log(1 - p)));
}

/**
 * Resolves a currency or omen price in Exalted Orbs from the live league economy snapshot,
 * supporting both canonical IDs (e.g. "curr-exalted-orb", "omen-whittling") and short slugs
 * (e.g. "exalted-orb", "orb-of-augmentation").
 */
export function resolveCurrencyCost(
  currencyId: string,
  economy: LeagueEconomyData | null
): { unitCostExalted: number; nameEn: string; iconUrl?: string } {
  const normalized = currencyId.trim().toLowerCase();
  const stripped = normalized.replace(/^curr-/, '');

  const matchInEconomy = (items: EconomyItem[]): EconomyItem | undefined =>
    items.find((item) => {
      const idLow = item.id.toLowerCase();
      const enSlug = item.en
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      return (
        idLow === normalized ||
        idLow === `curr-${stripped}` ||
        idLow.replace(/^curr-/, '') === stripped ||
        enSlug === stripped
      );
    });

  if (economy) {
    const found = matchInEconomy(economy.items);
    if (found) {
      return {
        unitCostExalted: Math.max(0, found.priceExalted),
        nameEn: found.en,
        iconUrl: found.iconUrl,
      };
    }
    if (stripped === 'divine-orb') {
      return {
        unitCostExalted: economy.rates.divineInExalted,
        nameEn: 'Divine Orb',
      };
    }
    if (stripped === 'exalted-orb') {
      return {
        unitCostExalted: 1,
        nameEn: 'Exalted Orb',
      };
    }
    if (stripped === 'chaos-orb' && economy.rates.exaltedInChaos > 0) {
      return {
        unitCostExalted: 1 / economy.rates.exaltedInChaos,
        nameEn: 'Chaos Orb',
      };
    }
  }

  const fallback =
    BASIC_CURRENCY_FALLBACK_EX[normalized] ?? BASIC_CURRENCY_FALLBACK_EX[stripped];
  if (fallback) {
    return {
      unitCostExalted: fallback.priceEx,
      nameEn: fallback.nameEn,
    };
  }

  return {
    unitCostExalted: 1,
    nameEn: currencyId
      .replace(/^curr-/, '')
      .split('-')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
      .join(' '),
  };
}

export interface ResolvedStepProbability {
  hitChance: number;
  source: 'dynamic_weight' | 'fallback';
  targetWeightUsed?: number;
  poolWeightUsed?: number;
  matchedModLabel?: string;
  matchedTierSummary?: string;
}

/**
 * Resolves dynamic probability p_i = weight_target / weight_total_available from crafting-mods.json
 * when the blueprint's base item + targetModGroup exist in the crafting dataset.
 * Supports `targetModLabelContains` (disambiguating elemental variants) and `targetMaxTier`
 * (counting only sellable top tiers T1..T_k instead of all junk tiers).
 */
export function resolveDynamicStepProbability(
  blueprint: ProfitBlueprint,
  step: CraftStep,
  crafting: CraftingDataset | null
): ResolvedStepProbability {
  const fallbackP = Math.min(1, Math.max(0.001, step.fallbackHitChance ?? 0.25));

  if (!crafting || !step.targetModGroup) {
    return { hitChance: fallbackP, source: 'fallback' };
  }

  // Locate matching item class & base tags in crafting-mods.json
  let itemClassId = blueprint.itemClassId;
  let baseTags: string[] | undefined;

  for (const cls of crafting.itemClasses) {
    const byId = blueprint.baseId ? cls.bases.find((b) => b.id === blueprint.baseId) : undefined;
    const byName = cls.bases.find(
      (b) => b.en.toLowerCase() === blueprint.baseItemEn.toLowerCase()
    );
    const matchedBase = byId ?? byName;
    if (matchedBase) {
      itemClassId = cls.id;
      baseTags = matchedBase.tags;
      break;
    }
  }

  if (!itemClassId) {
    return { hitChance: fallbackP, source: 'fallback' };
  }

  // If no specific base tags were matched, build union tags for the class
  if (!baseTags || baseTags.length === 0) {
    const cls = crafting.itemClasses.find((c) => c.id === itemClassId);
    if (cls) {
      const union = new Set<string>([cls.id]);
      for (const b of cls.bases) {
        for (const t of b.tags ?? []) union.add(t);
      }
      baseTags = Array.from(union);
    }
  }

  const allMods = getAvailableModsForClass(
    crafting.modGroups,
    itemClassId,
    blueprint.minIlvl,
    undefined,
    baseTags
  );

  const targetLower = step.targetModGroup.toLowerCase();
  const labelFilters = step.targetModLabelContains
    ? step.targetModLabelContains
        .split('|')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : [];

  const matchingGroups = allMods.filter((m) => {
    const groupMatches =
      m.group.modGroup.toLowerCase() === targetLower ||
      m.group.id.toLowerCase() === targetLower;
    if (!groupMatches) return false;
    if (labelFilters.length > 0) {
      const lbl = m.group.labelEn.toLowerCase();
      return labelFilters.some((f) => lbl.includes(f));
    }
    return true;
  });

  if (matchingGroups.length === 0) {
    return { hitChance: fallbackP, source: 'fallback' };
  }

  // Apply optional targetMaxTier filter across ALL matching groups (e.g. T1 of any sellable +4 school / +3 all)
  const maxTier =
    typeof step.targetMaxTier === 'number' && step.targetMaxTier >= 1
      ? step.targetMaxTier
      : null;

  const targetSlot = matchingGroups[0].group.slot;
  const sameSlotMatches = matchingGroups.filter((m) => m.group.slot === targetSlot);

  let targetWeight = 0;
  let matchedTierCount = 0;
  let totalTiersInFirst = sameSlotMatches[0].availableTiers.length;

  for (const m of sameSlotMatches) {
    const eligible = maxTier
      ? m.availableTiers.filter((t) => t.tier <= maxTier)
      : m.availableTiers;
    for (const t of eligible) {
      targetWeight += t.weight;
      matchedTierCount++;
    }
  }

  if (targetWeight <= 0) {
    return { hitChance: fallbackP, source: 'fallback' };
  }

  // Compute total available pool weight for the same affix slot (prefix or suffix)
  const slotTotalWeight = allMods
    .filter((m) => m.group.slot === targetSlot)
    .reduce((sum, m) => sum + m.totalGroupWeight, 0);

  if (slotTotalWeight <= 0) {
    return { hitChance: fallbackP, source: 'fallback' };
  }

  const p = Math.min(1, Math.max(0.001, targetWeight / slotTotalWeight));
  const tierRangeLabel =
    maxTier === 1
      ? 'T1 only'
      : maxTier
      ? `T1–T${Math.min(maxTier, totalTiersInFirst)}`
      : `All tiers`;
  const tierSummary =
    sameSlotMatches.length > 1
      ? `${sameSlotMatches.length} mod variants • ${tierRangeLabel} (${matchedTierCount} tiers)`
      : maxTier === 1
      ? `T1 only (${sameSlotMatches[0].availableTiers[0]?.statEn ?? 'T1'})`
      : `${tierRangeLabel} of ${totalTiersInFirst}`;

  return {
    hitChance: p,
    source: 'dynamic_weight',
    targetWeightUsed: targetWeight,
    poolWeightUsed: slotTotalWeight,
    matchedModLabel:
      sameSlotMatches.length > 1
        ? `${sameSlotMatches.length} ${targetSlot} groups (${step.targetModGroup})`
        : sameSlotMatches[0].group.labelEn,
    matchedTierSummary: tierSummary,
  };
}

/**
 * Pure financial calculator for a single PoE 2 Profit Blueprint.
 * All costs and prices are normalized in Exalted Orbs.
 */
export function calculateBlueprintProfit(params: {
  blueprint: ProfitBlueprint;
  economy: LeagueEconomyData | null;
  crafting: CraftingDataset | null;
  leagueProfitPrices?: LeagueProfitPricesDataset | null;
  manualSellPriceOverrideExalted?: number | null;
}): ProfitBlueprintMetrics {
  const {
    blueprint,
    economy,
    crafting,
    leagueProfitPrices,
    manualSellPriceOverrideExalted,
  } = params;

  const syncedPriceEntry = leagueProfitPrices?.prices[blueprint.id] ?? null;

  const baseCostExalted =
    typeof syncedPriceEntry?.baseCostExalted === 'number' && syncedPriceEntry.baseCostExalted >= 0
      ? syncedPriceEntry.baseCostExalted
      : Math.max(0, blueprint.baseCostExaltedFallback);

  const orderedSteps = [...blueprint.steps].sort((a, b) => a.order - b.order);

  const stepMetrics: CraftStepMetrics[] = orderedSteps.map((step) => {
    const resolved = resolveDynamicStepProbability(blueprint, step, crafting);
    const expectedTries = computeExpectedTries(resolved.hitChance);
    const p90Tries = computeP90Tries(resolved.hitChance);
    const currency = resolveCurrencyCost(step.currencyId, economy);
    const qty = Math.max(0, step.currencyQtyPerTry);
    const costPerTryExalted = currency.unitCostExalted * qty;

    return {
      step,
      hitChance: resolved.hitChance,
      probabilitySource: resolved.source,
      expectedTries,
      p90Tries,
      currencyUnitCostExalted: currency.unitCostExalted,
      currencyNameEn: currency.nameEn,
      currencyIconUrl: currency.iconUrl,
      costPerTryExalted,
      evStepCostExalted: expectedTries * costPerTryExalted,
      p90StepCostExalted: p90Tries * costPerTryExalted,
      targetWeightUsed: resolved.targetWeightUsed,
      poolWeightUsed: resolved.poolWeightUsed,
      matchedModLabel: resolved.matchedModLabel,
      matchedTierSummary: resolved.matchedTierSummary,
    };
  });

  const firstStep = stepMetrics[0];
  const baseConsumedOnStep1Fail = Boolean(firstStep?.step.consumesBaseOnFail);

  // If Step 2 explicitly resets back to Step 1 on fail (without salvage resale), cascade Step 1's cost
  const secondStep = stepMetrics[1];
  const cascadeEvMult =
    secondStep?.step.resetsToStep1OnFail ? secondStep.expectedTries : 1;
  const cascadeP90Mult =
    secondStep?.step.resetsToStep1OnFail ? secondStep.p90Tries : 1;

  const evBaseComponent =
    (baseConsumedOnStep1Fail && firstStep
      ? baseCostExalted * firstStep.expectedTries
      : baseCostExalted) * cascadeEvMult;

  const p90BaseComponent =
    (baseConsumedOnStep1Fail && firstStep
      ? baseCostExalted * firstStep.p90Tries
      : baseCostExalted) * cascadeP90Mult;

  const evStepsTotal = stepMetrics.reduce(
    (sum, s, idx) => sum + s.evStepCostExalted * (idx === 0 ? cascadeEvMult : 1),
    0
  );
  const p90StepsTotal = stepMetrics.reduce(
    (sum, s, idx) => sum + s.p90StepCostExalted * (idx === 0 ? cascadeP90Mult : 1),
    0
  );

  const evCostExalted = Number((evBaseComponent + evStepsTotal).toFixed(2));
  const p90BudgetExalted = Number((p90BaseComponent + p90StepsTotal).toFixed(2));

  const hasManualOverride =
    typeof manualSellPriceOverrideExalted === 'number' &&
    Number.isFinite(manualSellPriceOverrideExalted) &&
    manualSellPriceOverrideExalted >= 0;

  let sellPriceExalted: number | null = null;
  let priceSourceKind: PriceSourceKind = 'unset';

  if (hasManualOverride) {
    sellPriceExalted = manualSellPriceOverrideExalted;
    priceSourceKind = 'manual_override';
  } else if (
    typeof blueprint.manualSellPriceExalted === 'number' &&
    blueprint.manualSellPriceExalted >= 0
  ) {
    sellPriceExalted = blueprint.manualSellPriceExalted;
    priceSourceKind = 'manual_override';
  } else if (
    syncedPriceEntry &&
    typeof syncedPriceEntry.sellPriceExalted === 'number' &&
    syncedPriceEntry.sellPriceExalted >= 0
  ) {
    sellPriceExalted = syncedPriceEntry.sellPriceExalted;
    priceSourceKind =
      syncedPriceEntry.sampleSize > 0 ? 'live_trade' : 'estimated_baseline';
  }

  const netProfitExalted =
    sellPriceExalted !== null ? Number((sellPriceExalted - evCostExalted).toFixed(2)) : null;

  const roiPercent =
    netProfitExalted !== null && evCostExalted > 0
      ? Number(((netProfitExalted / evCostExalted) * 100).toFixed(1))
      : null;

  return {
    blueprint,
    baseCostExalted,
    baseConsumedOnStep1Fail,
    evCostExalted,
    p90BudgetExalted,
    sellPriceExalted,
    isManualPriceOverride: hasManualOverride,
    priceSourceKind,
    netProfitExalted,
    roiPercent,
    stepMetrics,
    sampleSize: syncedPriceEntry?.sampleSize ?? null,
    priceUpdatedAt: syncedPriceEntry?.updatedAt ?? null,
  };
}
