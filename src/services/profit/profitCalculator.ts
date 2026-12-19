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
  'essence-greater-body': { nameEn: 'Greater Essence of the Body', priceEx: 12 },
  'essence-greater-haste': { nameEn: 'Greater Essence of Haste', priceEx: 12 },
  'essence-greater-abrasion': { nameEn: 'Greater Essence of Abrasion', priceEx: 10 },
  'essence-greater-sorcery': { nameEn: 'Greater Essence of Sorcery', priceEx: 10 },
  'essence-greater-enhancement': { nameEn: 'Greater Essence of Enhancement', priceEx: 9 },
  'essence-greater-electricity': { nameEn: 'Greater Essence of Electricity', priceEx: 8 },
  'essence-greater-flames': { nameEn: 'Greater Essence of Flames', priceEx: 8 },
  'essence-greater-ice': { nameEn: 'Greater Essence of Ice', priceEx: 8 },
  'essence-greater-ruin': { nameEn: 'Greater Essence of Ruin', priceEx: 10 },
  'essence-greater-battle': { nameEn: 'Greater Essence of Battle', priceEx: 14 },
  'essence-perfect-battle': { nameEn: 'Perfect Essence of Battle', priceEx: 58 },
  'essence-perfect-haste': { nameEn: 'Perfect Essence of Haste', priceEx: 10 },
  'essence-perfect-abrasion': { nameEn: 'Perfect Essence of Abrasion', priceEx: 7 },
  'essence-perfect-enhancement': { nameEn: 'Perfect Essence of Enhancement', priceEx: 7 },
  'essence-perfect-sorcery': { nameEn: 'Perfect Essence of Sorcery', priceEx: 9 },
  'essence-horror': { nameEn: 'Essence of Horror', priceEx: 74 },
  'essence-breach': { nameEn: 'Essence of the Breach', priceEx: 52 },
};

/**
 * Expected attempts under a geometric distribution: E[N] = 1 / p
 */
export function computeExpectedTries(hitChance: number): number {
  const p = Math.min(1, Math.max(0.001, hitChance));
  return 1 / p;
}

/**
 * Median attempts (50th percentile — P50) under a geometric distribution:
 *   N_50 = 1                                      if p >= 0.5
 *   N_50 = ceil(ln(0.50) / ln(1 - p))             if p < 0.5
 */
export function computeP50Tries(hitChance: number): number {
  const p = Math.min(1, Math.max(0.001, hitChance));
  if (p >= 0.5) return 1;
  return Math.max(1, Math.ceil(Math.log(0.5) / Math.log(1 - p)));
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
 * Effective bases purchased for N attempts when using the PoE 2 Reforging Bench (3-to-1).
 * Failed bases (N - 1) recycle 1/3 back into fresh bases, reducing failed-base consumption by 1/3.
 */
export function computeNetBasesNeeded(tries: number, reforgeThreeToOne: boolean): number {
  const n = Math.max(1, tries);
  if (!reforgeThreeToOne) return n;
  return 1 + (2 / 3) * (n - 1);
}

interface CostProbPoint {
  cost: number;
  prob: number;
}

function buildGeometricCostPmf(
  hitChance: number,
  unitCost: number,
  fixedCost: number,
  maxBins = 64
): CostProbPoint[] {
  const p = Math.min(1, Math.max(0.001, hitChance));
  if (p >= 0.999 || unitCost <= 0) {
    return [{ cost: fixedCost + unitCost, prob: 1 }];
  }

  // Exact probabilities up to 99.5% CDF (capped at 400 tries for speed)
  const maxK = Math.min(400, Math.max(1, Math.ceil(Math.log(0.005) / Math.log(1 - p))));
  const raw: CostProbPoint[] = [];
  let surv = 1;
  for (let k = 1; k <= maxK; k++) {
    const prob = surv * p;
    raw.push({ cost: fixedCost + k * unitCost, prob });
    surv *= 1 - p;
  }
  if (surv > 1e-6) {
    // Place remaining tail mass at expected conditional tail cost (maxK + 1/p)
    raw.push({ cost: fixedCost + (maxK + 1 / p) * unitCost, prob: surv });
  }

  if (raw.length <= maxBins) return raw;

  // Compress into maxBins probability-weighted cost buckets
  const step = raw.length / maxBins;
  const compressed: CostProbPoint[] = [];
  for (let i = 0; i < maxBins; i++) {
    const start = Math.floor(i * step);
    const end = Math.min(raw.length, Math.floor((i + 1) * step));
    let pSum = 0;
    let cWeighted = 0;
    for (let j = start; j < end; j++) {
      pSum += raw[j].prob;
      cWeighted += raw[j].cost * raw[j].prob;
    }
    if (pSum > 0) {
      compressed.push({ cost: cWeighted / pSum, prob: pSum });
    }
  }
  return compressed;
}

function convolveCostPmfs(a: CostProbPoint[], b: CostProbPoint[], maxBins = 80): CostProbPoint[] {
  const combined: CostProbPoint[] = [];
  for (const pa of a) {
    for (const pb of b) {
      const prob = pa.prob * pb.prob;
      if (prob > 1e-9) {
        combined.push({ cost: pa.cost + pb.cost, prob });
      }
    }
  }
  if (combined.length <= maxBins) return combined;

  combined.sort((x, y) => x.cost - y.cost);
  const minC = combined[0].cost;
  const maxC = combined[combined.length - 1].cost;
  const span = Math.max(1e-6, maxC - minC);
  const buckets = Array.from({ length: maxBins }, () => ({ costSum: 0, prob: 0 }));

  for (const pt of combined) {
    const idx = Math.min(maxBins - 1, Math.floor(((pt.cost - minC) / span) * maxBins));
    buckets[idx].prob += pt.prob;
    buckets[idx].costSum += pt.cost * pt.prob;
  }

  const out: CostProbPoint[] = [];
  for (const bk of buckets) {
    if (bk.prob > 0) {
      out.push({ cost: bk.costSum / bk.prob, prob: bk.prob });
    }
  }
  return out;
}

/**
 * Computes P(Total Craft Cost < Sell Price) as a percentage (0..100) for a single run,
 * using deterministic discrete convolution over the geometric attempt distributions.
 */
export function computeProfitProbabilityPercent(params: {
  stepMetrics: CraftStepMetrics[];
  baseCostExalted: number;
  baseConsumedOnStep1Fail: boolean;
  usesReforgeRecycling: boolean;
  sellPriceExalted: number | null;
}): number | null {
  const {
    stepMetrics,
    baseCostExalted,
    baseConsumedOnStep1Fail,
    usesReforgeRecycling,
    sellPriceExalted,
  } = params;

  if (sellPriceExalted === null || !Number.isFinite(sellPriceExalted) || sellPriceExalted <= 0) {
    return null;
  }

  const firstStep = stepMetrics[0];
  const secondStep = stepMetrics[1];
  const resetsOnStep2Fail = Boolean(secondStep?.step.resetsToStep1OnFail);

  // Build Step 1 single-cycle cost PMF
  const s1UnitBase = baseConsumedOnStep1Fail
    ? baseCostExalted * (usesReforgeRecycling ? 2 / 3 : 1)
    : 0;
  const s1FixedBase = baseConsumedOnStep1Fail
    ? baseCostExalted * (usesReforgeRecycling ? 1 / 3 : 0)
    : baseCostExalted;

  let totalPmf: CostProbPoint[] = firstStep
    ? buildGeometricCostPmf(
        firstStep.hitChance,
        firstStep.costPerTryExalted + s1UnitBase,
        s1FixedBase
      )
    : [{ cost: baseCostExalted, prob: 1 }];

  if (resetsOnStep2Fail && secondStep) {
    // Each failed Step 2 attempt forces a fresh Step 1 cycle + Step 2 currency cost
    const s1MeanCycle = totalPmf.reduce((acc, pt) => acc + pt.cost * pt.prob, 0);
    const cycleUnit = s1MeanCycle + secondStep.costPerTryExalted;
    // Exact Step 2 geometric retries of (Step 1 + Step 2)
    totalPmf = buildGeometricCostPmf(secondStep.hitChance, cycleUnit, 0);
    for (let i = 2; i < stepMetrics.length; i++) {
      const sm = stepMetrics[i];
      const stepPmf = buildGeometricCostPmf(sm.hitChance, sm.costPerTryExalted, 0);
      totalPmf = convolveCostPmfs(totalPmf, stepPmf);
    }
  } else {
    for (let i = 1; i < stepMetrics.length; i++) {
      const sm = stepMetrics[i];
      const stepPmf = buildGeometricCostPmf(sm.hitChance, sm.costPerTryExalted, 0);
      totalPmf = convolveCostPmfs(totalPmf, stepPmf);
    }
  }

  let winProb = 0;
  for (const pt of totalPmf) {
    if (pt.cost < sellPriceExalted) {
      winProb += pt.prob;
    }
  }

  return Number((Math.min(1, Math.max(0, winProb)) * 100).toFixed(1));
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
  manualBaseCostOverrideExalted?: number | null;
}): ProfitBlueprintMetrics {
  const {
    blueprint,
    economy,
    crafting,
    leagueProfitPrices,
    manualSellPriceOverrideExalted,
    manualBaseCostOverrideExalted,
  } = params;

  const syncedPriceEntry = leagueProfitPrices?.prices[blueprint.id] ?? null;

  const hasManualBaseOverride =
    typeof manualBaseCostOverrideExalted === 'number' &&
    Number.isFinite(manualBaseCostOverrideExalted) &&
    manualBaseCostOverrideExalted >= 0;

  const baseCostExalted = hasManualBaseOverride
    ? manualBaseCostOverrideExalted
    : typeof syncedPriceEntry?.baseCostExalted === 'number' && syncedPriceEntry.baseCostExalted >= 0
    ? syncedPriceEntry.baseCostExalted
    : Math.max(0, blueprint.baseCostExaltedFallback);

  const orderedSteps = [...blueprint.steps].sort((a, b) => a.order - b.order);

  const stepMetrics: CraftStepMetrics[] = orderedSteps.map((step) => {
    const resolved = resolveDynamicStepProbability(blueprint, step, crafting);
    const expectedTries = computeExpectedTries(resolved.hitChance);
    const p50Tries = computeP50Tries(resolved.hitChance);
    const p90Tries = computeP90Tries(resolved.hitChance);
    const currency = resolveCurrencyCost(step.currencyId, economy);
    const qty = Math.max(0, step.currencyQtyPerTry);
    const costPerTryExalted = currency.unitCostExalted * qty;

    return {
      step,
      hitChance: resolved.hitChance,
      probabilitySource: resolved.source,
      expectedTries,
      p50Tries,
      p90Tries,
      currencyUnitCostExalted: currency.unitCostExalted,
      currencyNameEn: currency.nameEn,
      currencyIconUrl: currency.iconUrl,
      costPerTryExalted,
      evStepCostExalted: expectedTries * costPerTryExalted,
      p50StepCostExalted: p50Tries * costPerTryExalted,
      p90StepCostExalted: p90Tries * costPerTryExalted,
      targetWeightUsed: resolved.targetWeightUsed,
      poolWeightUsed: resolved.poolWeightUsed,
      matchedModLabel: resolved.matchedModLabel,
      matchedTierSummary: resolved.matchedTierSummary,
    };
  });

  const firstStep = stepMetrics[0];
  const baseConsumedOnStep1Fail = Boolean(firstStep?.step.consumesBaseOnFail);
  const usesReforgeRecycling = Boolean(
    baseConsumedOnStep1Fail && firstStep?.step.reforgeThreeToOne
  );

  // If Step 2 explicitly resets back to Step 1 on fail (without salvage resale), cascade Step 1's cost
  const secondStep = stepMetrics[1];
  const cascadeEvMult =
    secondStep?.step.resetsToStep1OnFail ? secondStep.expectedTries : 1;
  const cascadeP50Mult =
    secondStep?.step.resetsToStep1OnFail ? secondStep.p50Tries : 1;
  const cascadeP90Mult =
    secondStep?.step.resetsToStep1OnFail ? secondStep.p90Tries : 1;

  const evBaseComponent =
    (baseConsumedOnStep1Fail && firstStep
      ? baseCostExalted * computeNetBasesNeeded(firstStep.expectedTries, usesReforgeRecycling)
      : baseCostExalted) * cascadeEvMult;

  const p50BaseComponent =
    (baseConsumedOnStep1Fail && firstStep
      ? baseCostExalted * computeNetBasesNeeded(firstStep.p50Tries, usesReforgeRecycling)
      : baseCostExalted) * cascadeP50Mult;

  const p90BaseComponent =
    (baseConsumedOnStep1Fail && firstStep
      ? baseCostExalted * computeNetBasesNeeded(firstStep.p90Tries, usesReforgeRecycling)
      : baseCostExalted) * cascadeP90Mult;

  const evStepsTotal = stepMetrics.reduce(
    (sum, s, idx) => sum + s.evStepCostExalted * (idx === 0 ? cascadeEvMult : 1),
    0
  );
  const p50StepsTotal = stepMetrics.reduce(
    (sum, s, idx) => sum + s.p50StepCostExalted * (idx === 0 ? cascadeP50Mult : 1),
    0
  );
  const p90StepsTotal = stepMetrics.reduce(
    (sum, s, idx) => sum + s.p90StepCostExalted * (idx === 0 ? cascadeP90Mult : 1),
    0
  );

  const evCostExalted = Number((evBaseComponent + evStepsTotal).toFixed(2));
  const p50CostExalted = Number((p50BaseComponent + p50StepsTotal).toFixed(2));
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

  const profitProbabilityPercent = computeProfitProbabilityPercent({
    stepMetrics,
    baseCostExalted,
    baseConsumedOnStep1Fail,
    usesReforgeRecycling,
    sellPriceExalted,
  });

  return {
    blueprint,
    baseCostExalted,
    isManualBaseOverride: hasManualBaseOverride,
    baseConsumedOnStep1Fail,
    usesReforgeRecycling,
    cascadesOnStep2Fail: Boolean(secondStep?.step.resetsToStep1OnFail),
    cascadeMultiplierEv: Number(cascadeEvMult.toFixed(2)),
    evBaseComponentExalted: Number(evBaseComponent.toFixed(2)),
    evStepsComponentExalted: Number(evStepsTotal.toFixed(2)),
    evCostExalted,
    p50CostExalted,
    p90BudgetExalted,
    sellPriceExalted,
    isManualPriceOverride: hasManualOverride,
    priceSourceKind,
    netProfitExalted,
    roiPercent,
    profitProbabilityPercent,
    stepMetrics,
    sampleSize: syncedPriceEntry?.sampleSize ?? null,
    priceUpdatedAt: syncedPriceEntry?.updatedAt ?? null,
  };
}
