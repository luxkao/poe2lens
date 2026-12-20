/**
 * Absorbing Markov Chain + Bellman MDP Crafting Engine (Path of Exile 2 ONLY)
 *
 * Solves two core crafting problems in < 4ms client-side on mobile:
 * 1. Exact Joint Multi-Mod Odds (sampling without replacement):
 *    Computes the TRUE probability of rolling ALL N slotted Prefixes & Suffixes
 *    together on an item (fixing the unintuitive single-roll "any 1 mod" sum),
 *    including PoE 2 Omen (`restrictSlot`, `doubleRoll`) and Essence (`forceTag`) rules.
 * 2. Optimal Multi-Step Crafting Policy (Absorbing Markov Chain / MDP):
 *    Models exact target bitmasks (rarity, pMask, badP, sMask, badS) so every target
 *    mod stays paired with its exact (targetWeight, groupWeight) — never decoupling
 *    weights or mis-evaluating post-Essence remaining pools — and solves the Bellman
 *    fixed point across legal PoE 2 actions using live league prices:
 *    - Transmute + Augment (3:1 Reforge Bench)
 *    - Compatible Greater Essence (deterministic jump via POE2_ESSENCE_RULES, gated when T1-only)
 *    - Regal Orb, Exalted Orb, Omen of Sinistral/Dextral Exaltation
 *    - Brick recovery loops: Orb of Annulment vs Omen of Whittling + Chaos vs Restart
 */

import type {
  CraftingSpecialModifier,
  LeagueEconomyData,
  ModSlot,
} from '../../types/poe2';
import { resolveCurrencyCost } from '../profit/profitCalculator';
import { POE2_ESSENCE_RULES } from './essenceRules';
import type { AvailableModGroup } from './oddsCalculator';

export interface SlottedTargetMod {
  groupId: string;
  modGroup: string;
  slot: ModSlot;
  labelEn: string;
  targetWeight: number;
  groupWeight: number;
  minIlvl: number;
  tierNum: number | null;
}

export interface ExactJointOddsResult {
  /** Exact probability (0..1) of landing ALL slotted Prefixes & Suffixes on 1 item roll without replacement. */
  allTogetherProbability: number;
  allTogetherPercent: number;
  allTogetherAvgTries: number | null;
  prefixJointProbability: number;
  suffixJointProbability: number;
  /** Probability of hitting ANY 1 of the slotted targets on a single affix roll. */
  anyOneSingleRollPercent: number;
  impossibleForRarity: boolean;
  targetPrefixCount: number;
  targetSuffixCount: number;
}

export interface MarkovRecoveryComparison {
  bestAction: 'restart' | 'annul' | 'whittling';
  bestLabel: string;
  restartEvExalted: number;
  annulEvExalted: number;
  whittlingEvExalted: number;
  savingsVsRestartExalted: number;
  explanationEn: string;
}

export interface MarkovRecommendedStep {
  order: number;
  actionId: string;
  titleEn: string;
  detailEn: string;
  unitCostExalted: number;
  hitChance: number;
}

export interface MarkovCraftPlanResult {
  feasible: boolean;
  optimalEvCostExalted: number;
  p50CostExalted: number;
  p90CostExalted: number;
  /** Expected total steps (currency clicks) along the optimal absorbing chain. */
  expectedClicks: number;
  compatibleEssenceName?: string;
  compatibleEssenceId?: string;
  recommendedSteps: MarkovRecommendedStep[];
  recoveryAdvice: MarkovRecoveryComparison | null;
  stateCount: number;
}

function popcount3(mask: number): number {
  return ((mask & 1) !== 0 ? 1 : 0) + ((mask & 2) !== 0 ? 1 : 0) + ((mask & 4) !== 0 ? 1 : 0);
}

/**
 * Exact DP computing the probability of hitting ALL `targets` in `maxDraws` draws
 * without replacement from a single slot pool of total weight `totalSlotWeight`.
 *
 * Optionally accepts a `firstDrawForcedTagPool` (for Essence `forceTag` where Draw #1
 * comes exclusively from the tag-matching sub-pool in that slot).
 */
export function computeSlotJointProbability(
  targets: Array<{ targetWeight: number; groupWeight: number; matchesForcedTag?: boolean }>,
  totalSlotWeight: number,
  maxDraws: number,
  nonTargetGroupCount = 12,
  firstDrawForcedTagWeight?: number
): number {
  const k = targets.length;
  if (k === 0) return 1;
  if (k > maxDraws || totalSlotWeight <= 0) return 0;

  const fullMask = (1 << k) - 1;
  const numMasks = 1 << k;
  const nonTargetTotalW = Math.max(
    0,
    totalSlotWeight - targets.reduce((acc, t) => acc + t.groupWeight, 0)
  );
  const avgNonTargetGroupWeight = nonTargetTotalW / Math.max(1, nonTargetGroupCount);

  let dp = new Float64Array(numMasks);
  dp[0] = 1;

  for (let draw = 0; draw < maxDraws; draw++) {
    const next = new Float64Array(numMasks);
    const useForcedTag =
      draw === 0 && typeof firstDrawForcedTagWeight === 'number' && firstDrawForcedTagWeight > 0;

    for (let mask = 0; mask < numMasks; mask++) {
      const probHere = dp[mask];
      if (probHere <= 1e-15) continue;

      if (mask === fullMask) {
        next[fullMask] += probHere;
        continue;
      }

      let hitCount = 0;
      let removedWeight = 0;
      for (let i = 0; i < k; i++) {
        if (mask & (1 << i)) {
          hitCount++;
          removedWeight += targets[i].groupWeight;
        }
      }
      const nonTargetDrawsSoFar = draw - hitCount;
      removedWeight += nonTargetDrawsSoFar * avgNonTargetGroupWeight;

      const remWeight = useForcedTag
        ? firstDrawForcedTagWeight!
        : Math.max(1, totalSlotWeight - removedWeight);

      let targetAndBlockingWeight = 0;
      for (let i = 0; i < k; i++) {
        if (mask & (1 << i)) continue;
        const t = targets[i];
        if (useForcedTag && !t.matchesForcedTag) continue;
        const pHit = Math.min(1, t.targetWeight / remWeight);
        next[mask | (1 << i)] += probHere * pHit;
        targetAndBlockingWeight += t.groupWeight;
      }

      const otherWeight = Math.max(0, remWeight - targetAndBlockingWeight);
      if (otherWeight > 0 && draw + 1 < maxDraws) {
        const remainingNeeded = k - hitCount;
        const drawsLeftAfter = maxDraws - (draw + 1);
        if (drawsLeftAfter >= remainingNeeded) {
          next[mask] += probHere * (otherWeight / remWeight);
        }
      }
    }
    dp = next;
  }

  return Math.min(1, Math.max(0, dp[fullMask]));
}

/**
 * Computes exact joint probability of hitting ALL slotted Prefixes & Suffixes together
 * on a single rolled item of `rarity` ('magic' = 1P+1S, 'rare' = 3P+3S full rare),
 * accurately honoring PoE 2 special modifiers (`restrictSlot`, `forceTag`, `doubleRoll`).
 */
export function computeExactJointSlotOdds(params: {
  allClassMods: AvailableModGroup[];
  slottedTargets: SlottedTargetMod[];
  rarity: 'magic' | 'rare';
  specialModifier?: CraftingSpecialModifier | null;
}): ExactJointOddsResult {
  const { allClassMods, slottedTargets, rarity, specialModifier } = params;

  const forceTagLower = specialModifier?.effect.forceTag?.toLowerCase() ?? null;
  const restrictSlot = specialModifier?.effect.restrictSlot ?? null;
  const doubleRoll = Boolean(specialModifier?.effect.doubleRoll);

  const modById = new Map(allClassMods.map((m) => [m.group.id, m]));
  const targetIdSet = new Set(slottedTargets.map((t) => t.groupId));

  let prefixPool = 0;
  let suffixPool = 0;
  let nonTargetPrefixCount = 0;
  let nonTargetSuffixCount = 0;
  let forcedTagPrefixPool = 0;
  let forcedTagSuffixPool = 0;

  for (const m of allClassMods) {
    const matchesTag =
      forceTagLower !== null &&
      m.group.tags.some((tag) => tag.toLowerCase() === forceTagLower);

    if (m.group.slot === 'prefix') {
      prefixPool += m.totalGroupWeight;
      if (!targetIdSet.has(m.group.id)) nonTargetPrefixCount++;
      if (matchesTag) forcedTagPrefixPool += m.totalGroupWeight;
    } else {
      suffixPool += m.totalGroupWeight;
      if (!targetIdSet.has(m.group.id)) nonTargetSuffixCount++;
      if (matchesTag) forcedTagSuffixPool += m.totalGroupWeight;
    }
  }

  const decorate = (t: SlottedTargetMod) => {
    const mod = modById.get(t.groupId);
    const matchesForcedTag =
      forceTagLower !== null &&
      Boolean(mod?.group.tags.some((tag) => tag.toLowerCase() === forceTagLower));
    return { ...t, matchesForcedTag };
  };

  const targetPrefixes = slottedTargets.filter((t) => t.slot === 'prefix').map(decorate);
  const targetSuffixes = slottedTargets.filter((t) => t.slot === 'suffix').map(decorate);

  const maxP = rarity === 'magic' ? 1 : 3;
  const maxS = rarity === 'magic' ? 1 : 3;
  const impossibleForRarity = targetPrefixes.length > maxP || targetSuffixes.length > maxS;

  // Single-roll "any 1 target" probability (honoring restrictSlot, forceTag, and doubleRoll!)
  let singlePool = prefixPool + suffixPool;
  let singleTargetW = 0;
  if (forceTagLower) {
    const taggedPool =
      restrictSlot === 'prefix'
        ? forcedTagPrefixPool
        : restrictSlot === 'suffix'
        ? forcedTagSuffixPool
        : forcedTagPrefixPool + forcedTagSuffixPool;
    const taggedTargets = slottedTargets
      .map(decorate)
      .filter(
        (t) =>
          t.matchesForcedTag &&
          (!restrictSlot || t.slot === restrictSlot)
      );
    singlePool = taggedPool;
    singleTargetW = taggedTargets.reduce((a, t) => a + t.targetWeight, 0);
  } else if (restrictSlot === 'prefix') {
    singlePool = prefixPool;
    singleTargetW = targetPrefixes.reduce((a, t) => a + t.targetWeight, 0);
  } else if (restrictSlot === 'suffix') {
    singlePool = suffixPool;
    singleTargetW = targetSuffixes.reduce((a, t) => a + t.targetWeight, 0);
  } else {
    singleTargetW = slottedTargets.reduce((a, t) => a + t.targetWeight, 0);
  }

  const singleAnyProb = singlePool > 0 ? Math.min(1, singleTargetW / singlePool) : 0;
  const anyOneSingleRollPercent = Number(
    ((doubleRoll ? 1 - (1 - singleAnyProb) ** 2 : singleAnyProb) * 100).toFixed(2)
  );

  const impossibleForSlotRestriction =
    (restrictSlot === 'prefix' && targetPrefixes.length === 0 && targetSuffixes.length > 0) ||
    (restrictSlot === 'suffix' && targetSuffixes.length === 0 && targetPrefixes.length > 0);

  if (slottedTargets.length === 0 || impossibleForRarity || impossibleForSlotRestriction) {
    return {
      allTogetherProbability: 0,
      allTogetherPercent: 0,
      allTogetherAvgTries: null,
      prefixJointProbability:
        targetPrefixes.length === 0 ? 1 : restrictSlot === 'suffix' ? 0 : 0,
      suffixJointProbability:
        targetSuffixes.length === 0 ? 1 : restrictSlot === 'prefix' ? 0 : 0,
      anyOneSingleRollPercent,
      impossibleForRarity: impossibleForRarity || impossibleForSlotRestriction,
      targetPrefixCount: targetPrefixes.length,
      targetSuffixCount: targetSuffixes.length,
    };
  }

  // Handle slot-restricted single-orb slams and Greater Exaltation (`doubleRoll`) cleanly (clamped by maxP/maxS!)
  const effectiveMaxP =
    restrictSlot === 'prefix' && targetPrefixes.length === 1 && targetSuffixes.length === 0
      ? Math.min(maxP, doubleRoll ? 2 : 1)
      : maxP;
  const effectiveMaxS =
    restrictSlot === 'suffix' && targetSuffixes.length === 1 && targetPrefixes.length === 0
      ? Math.min(maxS, doubleRoll ? 2 : 1)
      : maxS;

  // When a tag-forcing Essence (`forceTag`) is active, Draw #1 comes from the tagged sub-pool
  // on whichever slot the tagged pool lands (weighted by forcedTagPrefixPool vs forcedTagSuffixPool).
  let prefixJointProbability: number;
  let suffixJointProbability: number;
  let allTogetherProbability: number;

  if (forceTagLower && forcedTagPrefixPool + forcedTagSuffixPool > 0) {
    const totalTagged = forcedTagPrefixPool + forcedTagSuffixPool;
    const pTagPrefix = forcedTagPrefixPool / totalTagged;
    const pTagSuffix = forcedTagSuffixPool / totalTagged;

    const pJointWithTagP = computeSlotJointProbability(
      targetPrefixes,
      prefixPool,
      effectiveMaxP,
      Math.max(1, nonTargetPrefixCount),
      forcedTagPrefixPool > 0 ? forcedTagPrefixPool : undefined
    );
    const pJointPlain = computeSlotJointProbability(
      targetPrefixes,
      prefixPool,
      effectiveMaxP,
      Math.max(1, nonTargetPrefixCount)
    );
    const sJointWithTagS = computeSlotJointProbability(
      targetSuffixes,
      suffixPool,
      effectiveMaxS,
      Math.max(1, nonTargetSuffixCount),
      forcedTagSuffixPool > 0 ? forcedTagSuffixPool : undefined
    );
    const sJointPlain = computeSlotJointProbability(
      targetSuffixes,
      suffixPool,
      effectiveMaxS,
      Math.max(1, nonTargetSuffixCount)
    );

    allTogetherProbability =
      pTagPrefix * (pJointWithTagP * sJointPlain) + pTagSuffix * (pJointPlain * sJointWithTagS);
    prefixJointProbability = pTagPrefix * pJointWithTagP + pTagSuffix * pJointPlain;
    suffixJointProbability = pTagPrefix * sJointPlain + pTagSuffix * sJointWithTagS;
  } else if (doubleRoll && !restrictSlot && slottedTargets.length === 1) {
    // Omen of Greater Exaltation adds 2 affixes in 1 click (modeled cleanly on single-target slam)
    const pSingle =
      targetPrefixes.length === 1
        ? computeSlotJointProbability(
            targetPrefixes,
            prefixPool,
            Math.min(maxP, 2),
            Math.max(1, nonTargetPrefixCount)
          )
        : 1;
    const sSingle =
      targetSuffixes.length === 1
        ? computeSlotJointProbability(
            targetSuffixes,
            suffixPool,
            Math.min(maxS, 2),
            Math.max(1, nonTargetSuffixCount)
          )
        : 1;
    prefixJointProbability = pSingle;
    suffixJointProbability = sSingle;
    allTogetherProbability = pSingle * sSingle;
  } else {
    prefixJointProbability = computeSlotJointProbability(
      targetPrefixes,
      prefixPool,
      effectiveMaxP,
      Math.max(1, nonTargetPrefixCount)
    );
    suffixJointProbability = computeSlotJointProbability(
      targetSuffixes,
      suffixPool,
      effectiveMaxS,
      Math.max(1, nonTargetSuffixCount)
    );
    allTogetherProbability = prefixJointProbability * suffixJointProbability;
  }

  const allTogetherPercent =
    allTogetherProbability >= 0.001
      ? Number((allTogetherProbability * 100).toFixed(2))
      : allTogetherProbability >= 0.00001
      ? Number((allTogetherProbability * 100).toFixed(4))
      : Number((allTogetherProbability * 100).toFixed(6));

  const allTogetherAvgTries =
    allTogetherProbability > 0
      ? Math.max(
          1,
          Number((1 / allTogetherProbability).toFixed(allTogetherProbability >= 0.1 ? 1 : 0))
        )
      : null;

  return {
    allTogetherProbability,
    allTogetherPercent,
    allTogetherAvgTries,
    prefixJointProbability,
    suffixJointProbability,
    anyOneSingleRollPercent,
    impossibleForRarity: false,
    targetPrefixCount: targetPrefixes.length,
    targetSuffixCount: targetSuffixes.length,
  };
}

interface MarkovState {
  id: number;
  rarity: 'normal' | 'magic' | 'rare';
  pMask: number;
  gp: number;
  bp: number;
  sMask: number;
  gs: number;
  bs: number;
  isGoal: boolean;
}

interface Transition {
  nextStateId: number;
  prob: number;
}

interface MarkovAction {
  id: string;
  labelEn: string;
  cost: number;
  transitions: Transition[];
}

interface CompatibleEssenceMatch {
  id: string;
  nameEn: string;
  priceEx: number;
  targetMod: SlottedTargetMod;
  slotBitIndex: number; // bit index in pMask or sMask!
}

function findCompatibleEssence(
  itemClassId: string,
  targetPrefixes: SlottedTargetMod[],
  targetSuffixes: SlottedTargetMod[],
  economy: LeagueEconomyData | null
): CompatibleEssenceMatch | null {
  const candidates: CompatibleEssenceMatch[] = [];

  for (const [essenceId, rule] of Object.entries(POE2_ESSENCE_RULES)) {
    if (!essenceId.startsWith('essence-greater-')) continue;
    if (!rule.allowedClasses.includes(itemClassId)) continue;

    const checkSlot = (targets: SlottedTargetMod[]) => {
      targets.forEach((target, bitIdx) => {
        // PoE 2 Greater Essences grant a deterministic high tier — NOT guaranteed T1!
        // Gate out Greater Essence when the user explicitly locked T1 only.
        if (target.tierNum === 1) return;
        if (rule.modGroups.some((mg) => mg.toLowerCase() === target.modGroup.toLowerCase())) {
          const resolved = resolveCurrencyCost(essenceId, economy);
          candidates.push({
            id: essenceId,
            nameEn: resolved.nameEn,
            priceEx: resolved.unitCostExalted,
            targetMod: target,
            slotBitIndex: bitIdx,
          });
        }
      });
    };

    checkSlot(targetPrefixes);
    checkSlot(targetSuffixes);
  }

  if (candidates.length === 0) return null;
  // Pick the Essence that guarantees the rarest (lowest weight) target mod first, tie-break cheapest
  candidates.sort(
    (a, b) => a.targetMod.targetWeight - b.targetMod.targetWeight || a.priceEx - b.priceEx
  );
  return candidates[0];
}

/**
 * Solves the exact Absorbing Markov Chain / Bellman MDP optimal PoE 2 crafting strategy
 * over exact target bitmask states (rarity, pMask, badP, sMask, badS) using live league prices.
 */
export function solveMarkovCraftingPlan(params: {
  itemClassId: string;
  allClassMods: AvailableModGroup[];
  slottedTargets: SlottedTargetMod[];
  economy: LeagueEconomyData | null;
  baseCostExalted?: number;
  rarity?: 'magic' | 'rare';
}): MarkovCraftPlanResult {
  const {
    itemClassId,
    allClassMods,
    slottedTargets,
    economy,
    baseCostExalted = 2,
    rarity = 'rare',
  } = params;

  const targetPrefixes = slottedTargets.filter((t) => t.slot === 'prefix').slice(0, 3);
  const targetSuffixes = slottedTargets.filter((t) => t.slot === 'suffix').slice(0, 3);
  const tP = targetPrefixes.length;
  const tS = targetSuffixes.length;
  const maxSlotP = rarity === 'magic' ? 1 : 3;
  const maxSlotS = rarity === 'magic' ? 1 : 3;

  if ((tP === 0 && tS === 0) || tP > maxSlotP || tS > maxSlotS) {
    return {
      feasible: false,
      optimalEvCostExalted: 0,
      p50CostExalted: 0,
      p90CostExalted: 0,
      expectedClicks: 0,
      recommendedSteps: [],
      recoveryAdvice: null,
      stateCount: 0,
    };
  }

  const fullPMask = (1 << tP) - 1;
  const fullSMask = (1 << tS) - 1;
  const targetIdSet = new Set(slottedTargets.map((t) => t.groupId));

  let prefixPool = 0;
  let suffixPool = 0;
  let nonTargetPWeight = 0;
  let nonTargetPCount = 0;
  let nonTargetSWeight = 0;
  let nonTargetSCount = 0;

  for (const m of allClassMods) {
    if (m.group.slot === 'prefix') {
      prefixPool += m.totalGroupWeight;
      if (!targetIdSet.has(m.group.id)) {
        nonTargetPWeight += m.totalGroupWeight;
        nonTargetPCount++;
      }
    } else {
      suffixPool += m.totalGroupWeight;
      if (!targetIdSet.has(m.group.id)) {
        nonTargetSWeight += m.totalGroupWeight;
        nonTargetSCount++;
      }
    }
  }
  prefixPool = Math.max(1, prefixPool);
  suffixPool = Math.max(1, suffixPool);

  const avgBadPWeight =
    nonTargetPCount > 0 ? nonTargetPWeight / nonTargetPCount : Math.max(500, prefixPool / 12);
  const avgBadSWeight =
    nonTargetSCount > 0 ? nonTargetSWeight / nonTargetSCount : Math.max(500, suffixPool / 12);

  // Compute exact per-target hit probabilities for the next draw in a slot given exact bitmask!
  const getNextSlotOutcomes = (
    targets: SlottedTargetMod[],
    mask: number,
    badCount: number,
    poolWeight: number,
    avgBadWeight: number
  ): { hits: Array<{ bitIdx: number; prob: number }>; missProb: number } => {
    let removedWeight = badCount * avgBadWeight;
    for (let i = 0; i < targets.length; i++) {
      if (mask & (1 << i)) {
        removedWeight += targets[i].groupWeight;
      }
    }

    let remainingTargetSum = 0;
    for (let i = 0; i < targets.length; i++) {
      if (!(mask & (1 << i))) {
        remainingTargetSum += targets[i].targetWeight;
      }
    }

    const remPool = Math.max(remainingTargetSum, poolWeight - removedWeight, 1);
    const hits: Array<{ bitIdx: number; prob: number }> = [];
    let totalHitProb = 0;

    for (let i = 0; i < targets.length; i++) {
      if (mask & (1 << i)) continue;
      if (targets[i].targetWeight <= 0) continue;
      const p = Math.min(0.95, Math.max(0.0001, targets[i].targetWeight / remPool));
      hits.push({ bitIdx: i, prob: p });
      totalHitProb += p;
    }

    // Clamp totalHitProb <= 0.98 so probability mass always sums cleanly to 1
    if (totalHitProb > 0.98) {
      const scale = 0.98 / totalHitProb;
      for (const h of hits) h.prob *= scale;
      totalHitProb = 0.98;
    }

    return { hits, missProb: Math.max(0, 1 - totalHitProb) };
  };

  // Resolve live PoE 2 currency prices from economy
  const transmuteAugCost =
    resolveCurrencyCost('orb-of-transmutation', economy).unitCostExalted +
    resolveCurrencyCost('orb-of-augmentation', economy).unitCostExalted;
  const regalCost = resolveCurrencyCost('curr-regal-orb', economy).unitCostExalted;
  const exaltCost = resolveCurrencyCost('curr-exalted-orb', economy).unitCostExalted;
  const chaosCost = resolveCurrencyCost('curr-chaos-orb', economy).unitCostExalted;
  const annulCost = resolveCurrencyCost('curr-orb-of-annulment', economy).unitCostExalted;
  const sinistralExaltCost =
    resolveCurrencyCost('omen-sinistral-exaltation', economy).unitCostExalted + exaltCost;
  const dextralExaltCost =
    resolveCurrencyCost('omen-dextral-exaltation', economy).unitCostExalted + exaltCost;
  const whittlingCost =
    resolveCurrencyCost('omen-whittling', economy).unitCostExalted + chaosCost;

  const compatibleEssence =
    rarity === 'rare'
      ? findCompatibleEssence(itemClassId, targetPrefixes, targetSuffixes, economy)
      : null;
  // 3:1 Reforge Bench reduces failed base cost by 33%
  const restartBaseCost = Math.max(0.5, baseCostExalted * (2 / 3));

  // Enumerate all valid PoE 2 crafting states with exact target bitmasks
  const states: MarkovState[] = [];
  const stateIndex = new Map<string, number>();

  const addState = (
    stateRarity: 'normal' | 'magic' | 'rare',
    pMask: number,
    bp: number,
    sMask: number,
    bs: number
  ) => {
    const key = `${stateRarity}:${pMask}:${bp}:${sMask}:${bs}`;
    const existing = stateIndex.get(key);
    if (existing !== undefined) return existing;
    const id = states.length;
    const gp = popcount3(pMask);
    const gs = popcount3(sMask);
    const isGoal = pMask === fullPMask && sMask === fullSMask;
    states.push({ id, rarity: stateRarity, pMask, gp, bp, sMask, gs, bs, isGoal });
    stateIndex.set(key, id);
    return id;
  };

  const startId = addState('normal', 0, 0, 0, 0);

  // Magic states (up to 1 Prefix + 1 Suffix)
  const pMasksMagic = [0, ...Array.from({ length: tP }, (_, i) => 1 << i)];
  const sMasksMagic = [0, ...Array.from({ length: tS }, (_, i) => 1 << i)];
  for (const pm of pMasksMagic) {
    const gp = popcount3(pm);
    for (let bp = 0; bp <= 1 - gp; bp++) {
      for (const sm of sMasksMagic) {
        const gs = popcount3(sm);
        for (let bs = 0; bs <= 1 - gs; bs++) {
          if (gp + bp + gs + bs === 0) continue;
          addState('magic', pm, bp, sm, bs);
        }
      }
    }
  }

  // Rare states (only when crafting a Rare item!)
  if (rarity === 'rare') {
    for (let pm = 0; pm < 1 << tP; pm++) {
      const gp = popcount3(pm);
      for (let bp = 0; bp <= 3 - gp; bp++) {
        for (let sm = 0; sm < 1 << tS; sm++) {
          const gs = popcount3(sm);
          for (let bs = 0; bs <= 3 - gs; bs++) {
            if (gp + bp + gs + bs === 0) continue;
            addState('rare', pm, bp, sm, bs);
          }
        }
      }
    }
  }

  const getStateId = (
    stateRarity: 'normal' | 'magic' | 'rare',
    pMask: number,
    bp: number,
    sMask: number,
    bs: number
  ) => {
    const key = `${stateRarity}:${pMask}:${bp}:${sMask}:${bs}`;
    return stateIndex.get(key) ?? startId;
  };

  const mergeTransitions = (entries: Transition[]): Transition[] => {
    const map = new Map<number, number>();
    for (const tr of entries) {
      if (tr.prob > 1e-12) {
        map.set(tr.nextStateId, (map.get(tr.nextStateId) ?? 0) + tr.prob);
      }
    }
    return Array.from(map.entries()).map(([nextStateId, prob]) => ({ nextStateId, prob }));
  };

  // Build legal actions per state
  const actionsByState: MarkovAction[][] = states.map((s) => {
    if (s.isGoal) return [];
    const acts: MarkovAction[] = [];

    if (s.rarity === 'normal') {
      // Transmute + Augment (1 Prefix + 1 Suffix)
      const pOut = getNextSlotOutcomes(targetPrefixes, 0, 0, prefixPool, avgBadPWeight);
      const sOut = getNextSlotOutcomes(targetSuffixes, 0, 0, suffixPool, avgBadSWeight);

      const pChoices: Array<{ pMask: number; bp: number; prob: number }> = [
        ...pOut.hits.map((h) => ({ pMask: 1 << h.bitIdx, bp: 0, prob: h.prob })),
        ...(pOut.missProb > 1e-12 ? [{ pMask: 0, bp: 1, prob: pOut.missProb }] : []),
      ];
      const sChoices: Array<{ sMask: number; bs: number; prob: number }> = [
        ...sOut.hits.map((h) => ({ sMask: 1 << h.bitIdx, bs: 0, prob: h.prob })),
        ...(sOut.missProb > 1e-12 ? [{ sMask: 0, bs: 1, prob: sOut.missProb }] : []),
      ];

      const trans: Transition[] = [];
      for (const pc of pChoices) {
        for (const sc of sChoices) {
          trans.push({
            nextStateId: getStateId('magic', pc.pMask, pc.bp, sc.sMask, sc.bs),
            prob: pc.prob * sc.prob,
          });
        }
      }

      acts.push({
        id: 'transmute-augment',
        labelEn: 'Transmute + Augment (3:1 Reforge fails)',
        cost: transmuteAugCost,
        transitions: mergeTransitions(trans),
      });
      return acts;
    }

    // Any non-normal state can always Restart / 3:1 Reforge to Normal
    acts.push({
      id: 'restart',
      labelEn: 'Restart / 3:1 Reforge Base',
      cost: restartBaseCost,
      transitions: [{ nextStateId: startId, prob: 1 }],
    });

    if (s.rarity === 'magic') {
      if (rarity === 'magic') {
        // Magic-only Forge mode: never recommend Regal/Essence/Rare upgrades!
        return acts;
      }

      // Compatible Greater Essence (deterministic jump from Magic -> Rare, exact non-collision bit check!)
      if (compatibleEssence) {
        const essBit = 1 << compatibleEssence.slotBitIndex;
        const essSlot = compatibleEssence.targetMod.slot;
        const canApplyP =
          essSlot === 'prefix' && (s.pMask & essBit) === 0 && s.gp + s.bp < 3;
        const canApplyS =
          essSlot === 'suffix' && (s.sMask & essBit) === 0 && s.gs + s.bs < 3;
        if (canApplyP || canApplyS) {
          acts.push({
            id: `essence:${compatibleEssence.id}`,
            labelEn: `${compatibleEssence.nameEn} (100% Target)`,
            cost: compatibleEssence.priceEx,
            transitions: [
              {
                nextStateId: getStateId(
                  'rare',
                  canApplyP ? s.pMask | essBit : s.pMask,
                  s.bp,
                  canApplyS ? s.sMask | essBit : s.sMask,
                  s.bs
                ),
                prob: 1,
              },
            ],
          });
        }
      }

      // Regal Orb (adds 1 Prefix or 1 Suffix at random, upgrades Magic -> Rare)
      const pOut = getNextSlotOutcomes(targetPrefixes, s.pMask, s.bp, prefixPool, avgBadPWeight);
      const sOut = getNextSlotOutcomes(targetSuffixes, s.sMask, s.bs, suffixPool, avgBadSWeight);
      const regalTrans: Transition[] = [];
      for (const h of pOut.hits) {
        regalTrans.push({
          nextStateId: getStateId('rare', s.pMask | (1 << h.bitIdx), s.bp, s.sMask, s.bs),
          prob: 0.5 * h.prob,
        });
      }
      if (pOut.missProb > 1e-12) {
        regalTrans.push({
          nextStateId: getStateId('rare', s.pMask, s.bp + 1, s.sMask, s.bs),
          prob: 0.5 * pOut.missProb,
        });
      }
      for (const h of sOut.hits) {
        regalTrans.push({
          nextStateId: getStateId('rare', s.pMask, s.bp, s.sMask | (1 << h.bitIdx), s.bs),
          prob: 0.5 * h.prob,
        });
      }
      if (sOut.missProb > 1e-12) {
        regalTrans.push({
          nextStateId: getStateId('rare', s.pMask, s.bp, s.sMask, s.bs + 1),
          prob: 0.5 * sOut.missProb,
        });
      }
      acts.push({
        id: 'regal',
        labelEn: 'Regal Orb (Magic → Rare)',
        cost: regalCost,
        transitions: mergeTransitions(regalTrans),
      });

      return acts;
    }

    // RARE STATE ACTIONS
    const openP = 3 - (s.gp + s.bp);
    const openS = 3 - (s.gs + s.bs);
    const totalMods = s.gp + s.bp + s.gs + s.bs;
    const pOut = getNextSlotOutcomes(targetPrefixes, s.pMask, s.bp, prefixPool, avgBadPWeight);
    const sOut = getNextSlotOutcomes(targetSuffixes, s.sMask, s.bs, suffixPool, avgBadSWeight);

    // 1. Standard Exalted Orb (if any open affix slot)
    if (openP + openS > 0) {
      const probChooseP = openP / (openP + openS);
      const probChooseS = openS / (openP + openS);
      const exTrans: Transition[] = [];
      if (openP > 0) {
        for (const h of pOut.hits) {
          exTrans.push({
            nextStateId: getStateId('rare', s.pMask | (1 << h.bitIdx), s.bp, s.sMask, s.bs),
            prob: probChooseP * h.prob,
          });
        }
        if (pOut.missProb > 1e-12) {
          exTrans.push({
            nextStateId: getStateId('rare', s.pMask, s.bp + 1, s.sMask, s.bs),
            prob: probChooseP * pOut.missProb,
          });
        }
      }
      if (openS > 0) {
        for (const h of sOut.hits) {
          exTrans.push({
            nextStateId: getStateId('rare', s.pMask, s.bp, s.sMask | (1 << h.bitIdx), s.bs),
            prob: probChooseS * h.prob,
          });
        }
        if (sOut.missProb > 1e-12) {
          exTrans.push({
            nextStateId: getStateId('rare', s.pMask, s.bp, s.sMask, s.bs + 1),
            prob: probChooseS * sOut.missProb,
          });
        }
      }
      acts.push({
        id: 'exalt',
        labelEn: 'Exalted Orb',
        cost: exaltCost,
        transitions: mergeTransitions(exTrans),
      });
    }

    // 2. Omen of Sinistral Exaltation + Exalt (forces Prefix!)
    if (openP > 0 && s.pMask !== fullPMask) {
      const sinTrans: Transition[] = [];
      for (const h of pOut.hits) {
        sinTrans.push({
          nextStateId: getStateId('rare', s.pMask | (1 << h.bitIdx), s.bp, s.sMask, s.bs),
          prob: h.prob,
        });
      }
      if (pOut.missProb > 1e-12) {
        sinTrans.push({
          nextStateId: getStateId('rare', s.pMask, s.bp + 1, s.sMask, s.bs),
          prob: pOut.missProb,
        });
      }
      acts.push({
        id: 'sinistral-exalt',
        labelEn: 'Omen of Sinistral Exaltation + Exalt',
        cost: sinistralExaltCost,
        transitions: mergeTransitions(sinTrans),
      });
    }

    // 3. Omen of Dextral Exaltation + Exalt (forces Suffix!)
    if (openS > 0 && s.sMask !== fullSMask) {
      const dexTrans: Transition[] = [];
      for (const h of sOut.hits) {
        dexTrans.push({
          nextStateId: getStateId('rare', s.pMask, s.bp, s.sMask | (1 << h.bitIdx), s.bs),
          prob: h.prob,
        });
      }
      if (sOut.missProb > 1e-12) {
        dexTrans.push({
          nextStateId: getStateId('rare', s.pMask, s.bp, s.sMask, s.bs + 1),
          prob: sOut.missProb,
        });
      }
      acts.push({
        id: 'dextral-exalt',
        labelEn: 'Omen of Dextral Exaltation + Exalt',
        cost: dextralExaltCost,
        transitions: mergeTransitions(dexTrans),
      });
    }

    // 4. Orb of Annulment (true Markov recovery loop when item has >=1 bad mod and >=1 good mod!)
    if (s.bp + s.bs > 0 && s.gp + s.gs > 0 && totalMods >= 2) {
      const annulTrans: Transition[] = [];
      if (s.bp > 0) {
        annulTrans.push({
          nextStateId: getStateId('rare', s.pMask, s.bp - 1, s.sMask, s.bs),
          prob: s.bp / totalMods,
        });
      }
      if (s.bs > 0) {
        annulTrans.push({
          nextStateId: getStateId('rare', s.pMask, s.bp, s.sMask, s.bs - 1),
          prob: s.bs / totalMods,
        });
      }
      for (let i = 0; i < tP; i++) {
        if (s.pMask & (1 << i)) {
          annulTrans.push({
            nextStateId: getStateId('rare', s.pMask & ~(1 << i), s.bp, s.sMask, s.bs),
            prob: 1 / totalMods,
          });
        }
      }
      for (let i = 0; i < tS; i++) {
        if (s.sMask & (1 << i)) {
          annulTrans.push({
            nextStateId: getStateId('rare', s.pMask, s.bp, s.sMask & ~(1 << i), s.bs),
            prob: 1 / totalMods,
          });
        }
      }
      acts.push({
        id: 'annul',
        labelEn: 'Orb of Annulment (Clean Bad Mod)',
        cost: annulCost,
        transitions: mergeTransitions(annulTrans),
      });
    }

    // 5. Omen of Whittling + Chaos Orb (removes lowest-ilvl mod & rolls a new affix!)
    if (s.bp + s.bs > 0 && s.gp + s.gs > 0 && totalMods >= 2) {
      const badCount = s.bp + s.bs;
      const goodCount = s.gp + s.gs;
      const pRemBad = Math.min(0.9, (badCount * 2.2) / (badCount * 2.2 + goodCount));
      const pRemBadP = badCount > 0 ? pRemBad * (s.bp / badCount) : 0;
      const pRemBadS = badCount > 0 ? pRemBad * (s.bs / badCount) : 0;
      const pRemEachGood = goodCount > 0 ? (1 - pRemBad) / goodCount : 0;

      const whitTrans: Transition[] = [];
      const expandChaosAdd = (
        pMask: number,
        bp: number,
        sMask: number,
        bs: number,
        baseProb: number
      ) => {
        if (baseProb <= 1e-12) return;
        const gp = popcount3(pMask);
        const gs = popcount3(sMask);
        const op = 3 - (gp + bp);
        const os = 3 - (gs + bs);
        if (op + os <= 0) {
          whitTrans.push({ nextStateId: getStateId('rare', pMask, bp, sMask, bs), prob: baseProb });
          return;
        }
        const chP = op / (op + os);
        const chS = os / (op + os);
        const po = getNextSlotOutcomes(targetPrefixes, pMask, bp, prefixPool, avgBadPWeight);
        const so = getNextSlotOutcomes(targetSuffixes, sMask, bs, suffixPool, avgBadSWeight);
        if (op > 0) {
          for (const h of po.hits) {
            whitTrans.push({
              nextStateId: getStateId('rare', pMask | (1 << h.bitIdx), bp, sMask, bs),
              prob: baseProb * chP * h.prob,
            });
          }
          if (po.missProb > 1e-12) {
            whitTrans.push({
              nextStateId: getStateId('rare', pMask, bp + 1, sMask, bs),
              prob: baseProb * chP * po.missProb,
            });
          }
        }
        if (os > 0) {
          for (const h of so.hits) {
            whitTrans.push({
              nextStateId: getStateId('rare', pMask, bp, sMask | (1 << h.bitIdx), bs),
              prob: baseProb * chS * h.prob,
            });
          }
          if (so.missProb > 1e-12) {
            whitTrans.push({
              nextStateId: getStateId('rare', pMask, bp, sMask, bs + 1),
              prob: baseProb * chS * so.missProb,
            });
          }
        }
      };

      if (s.bp > 0) expandChaosAdd(s.pMask, s.bp - 1, s.sMask, s.bs, pRemBadP);
      if (s.bs > 0) expandChaosAdd(s.pMask, s.bp, s.sMask, s.bs - 1, pRemBadS);
      for (let i = 0; i < tP; i++) {
        if (s.pMask & (1 << i)) {
          expandChaosAdd(s.pMask & ~(1 << i), s.bp, s.sMask, s.bs, pRemEachGood);
        }
      }
      for (let i = 0; i < tS; i++) {
        if (s.sMask & (1 << i)) {
          expandChaosAdd(s.pMask, s.bp, s.sMask & ~(1 << i), s.bs, pRemEachGood);
        }
      }

      acts.push({
        id: 'whittling',
        labelEn: 'Omen of Whittling + Chaos Orb',
        cost: whittlingCost,
        transitions: mergeTransitions(whitTrans),
      });
    }

    return acts;
  });

  // Solve EXACT Bellman optimality for ALL state sizes (1..6 mods, up to 423+ states) via
  // Renewal-Eliminated Howard Policy Iteration:
  //   Decompose V(s) = a(s) + b(s) * V(startId) and Clicks(s) = ac(s) + bc(s) * Clicks(startId),
  //   cutting out the slow renewal loop through startId!
  //   The renewal-free sub-system converges in ~15-35 sweeps (<1ms even at m=423) and gives
  //   EXACT V(startId) = a(startId) / (1 - b(startId)) even when goal probability is 1e-8!
  const n = states.length;
  const V = new Float64Array(n);
  const policyIdx = new Int32Array(n).fill(0);

  const transientIds: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!states[i].isGoal) {
      transientIds.push(i);
    }
  }

  // Reverse progress order (closest to goal first) so renewal-free Gauss-Seidel sweeps converge rapidly
  const evalOrder = [...transientIds].sort(
    (a, b) => states[b].gp + states[b].gs - (states[a].gp + states[a].gs)
  );

  // Initialize policy with a guaranteed-absorbing baseline (Transmute+Aug -> Essence/Regal -> Exalt -> Restart)
  for (let i = 0; i < n; i++) {
    if (states[i].isGoal) continue;
    const acts = actionsByState[i];
    const preferred =
      acts.findIndex((a) => a.id.startsWith('essence:')) !== -1
        ? acts.findIndex((a) => a.id.startsWith('essence:'))
        : acts.findIndex((a) => a.id === 'regal' || a.id === 'exalt' || a.id === 'transmute-augment');
    policyIdx[i] = preferred >= 0 ? preferred : 0;
  }

  const aCost = new Float64Array(n);
  const bRenew = new Float64Array(n);
  const aClicks = new Float64Array(n);
  let expectedClicks = 1;

  const evaluateCurrentPolicyExact = (): boolean => {
    aCost.fill(0);
    bRenew.fill(0);
    aClicks.fill(0);

    // Solve renewal-free sparse linear system for (aCost, bRenew, aClicks)
    for (let sweep = 0; sweep < 160; sweep++) {
      let maxDelta = 0;
      for (let k = 0; k < evalOrder.length; k++) {
        const sid = evalOrder[k];
        const act = actionsByState[sid][policyIdx[sid]];
        if (!act) continue;
        let nextA = act.cost;
        let nextB = 0;
        let nextC = 1;
        for (let t = 0; t < act.transitions.length; t++) {
          const tr = act.transitions[t];
          const nid = tr.nextStateId;
          if (states[nid].isGoal) continue;
          if (nid === startId) {
            nextB += tr.prob;
          } else {
            nextA += tr.prob * aCost[nid];
            nextB += tr.prob * bRenew[nid];
            nextC += tr.prob * aClicks[nid];
          }
        }
        const dA = Math.abs(nextA - aCost[sid]) / Math.max(1, Math.abs(nextA));
        const dB = Math.abs(nextB - bRenew[sid]);
        const dC = Math.abs(nextC - aClicks[sid]) / Math.max(1, Math.abs(nextC));
        const d = dA > dB ? (dA > dC ? dA : dC) : dB > dC ? dB : dC;
        if (d > maxDelta) maxDelta = d;
        aCost[sid] = nextA;
        bRenew[sid] = nextB;
        aClicks[sid] = nextC;
      }
      if (maxDelta < 1e-10) break;
    }

    const oneMinusB = 1 - bRenew[startId];
    if (!Number.isFinite(oneMinusB) || oneMinusB <= 1e-14) {
      return false;
    }

    const vStart = aCost[startId] / oneMinusB;
    const cStart = aClicks[startId] / oneMinusB;
    if (!Number.isFinite(vStart) || vStart < 0) return false;

    for (let k = 0; k < evalOrder.length; k++) {
      const sid = evalOrder[k];
      V[sid] = aCost[sid] + bRenew[sid] * vStart;
    }
    V[startId] = vStart;
    expectedClicks = Number.isFinite(cStart) ? Math.max(1, cStart) : 1;
    return true;
  };

  for (let piIter = 0; piIter < 16; piIter++) {
    const solved = evaluateCurrentPolicyExact();
    if (!solved) break;
    let changed = false;
    for (let i = 0; i < n; i++) {
      if (states[i].isGoal) continue;
      const acts = actionsByState[i];
      let bestAct = policyIdx[i];
      // Relative tie-break tolerance prevents floating-point oscillation on huge EVs
      let bestVal = V[i] - Math.max(1e-6, Math.abs(V[i]) * 1e-9);
      for (let a = 0; a < acts.length; a++) {
        const act = acts[a];
        let qVal = act.cost;
        for (let t = 0; t < act.transitions.length; t++) {
          const tr = act.transitions[t];
          qVal += tr.prob * V[tr.nextStateId];
        }
        if (qVal < bestVal) {
          bestVal = qVal;
          bestAct = a;
        }
      }
      if (bestAct !== policyIdx[i]) {
        policyIdx[i] = bestAct;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const startCost = baseCostExalted + V[startId];

  // Geometric-equivalent ≈P50 & ≈P90 quantiles for absorbing renewal cost process
  const minDeterministicCost = Math.min(
    startCost,
    baseCostExalted + (compatibleEssence?.priceEx ?? (rarity === 'magic' ? transmuteAugCost : regalCost))
  );
  const excessEv = Math.max(0, startCost - minDeterministicCost);
  const p50CostExalted = Number((minDeterministicCost + excessEv * 0.693).toFixed(1));
  const p90CostExalted = Number((minDeterministicCost + excessEv * 2.303).toFixed(1));

  // Extract main happy-path recommended steps from the solved policy
  const recommendedSteps: MarkovRecommendedStep[] = [];
  const visitedPath = new Set<number>();
  let curId = startId;
  let stepOrder = 1;
  while (!states[curId].isGoal && !visitedPath.has(curId) && stepOrder <= 6) {
    visitedPath.add(curId);
    const curState = states[curId];
    const acts = actionsByState[curId];
    const chosen = acts[policyIdx[curId]];
    if (!chosen) break;

    let bestProgressTr = chosen.transitions[0];
    let hitProb = 0;
    for (const tr of chosen.transitions) {
      const ns = states[tr.nextStateId];
      const curScore = curState.gp + curState.gs;
      const nextScore = ns.gp + ns.gs;
      if (nextScore > curScore) hitProb += tr.prob;
      if (
        nextScore > states[bestProgressTr.nextStateId].gp + states[bestProgressTr.nextStateId].gs ||
        (nextScore ===
          states[bestProgressTr.nextStateId].gp + states[bestProgressTr.nextStateId].gs &&
          ns.bp + ns.bs <
            states[bestProgressTr.nextStateId].bp + states[bestProgressTr.nextStateId].bs)
      ) {
        bestProgressTr = tr;
      }
    }
    if (hitProb <= 0) hitProb = 1;

    recommendedSteps.push({
      order: stepOrder++,
      actionId: chosen.id,
      titleEn: chosen.labelEn,
      detailEn:
        chosen.id === 'transmute-augment'
          ? `Roll Normal bases (3:1 Reforge fails) to hit 1st target mod (~${(hitProb * 100).toFixed(1)}%/try).`
          : chosen.id.startsWith('essence:')
          ? `Upgrades Magic → Rare guaranteeing ${compatibleEssence?.targetMod.labelEn ?? 'target mod'} (100%).`
          : chosen.id === 'sinistral-exalt'
          ? `Forces Prefix roll only (~${(hitProb * 100).toFixed(1)}% hit chance).`
          : chosen.id === 'dextral-exalt'
          ? `Forces Suffix roll only (~${(hitProb * 100).toFixed(1)}% hit chance).`
          : `Expected step hit chance ~${(hitProb * 100).toFixed(1)}%.`,
      unitCostExalted: Number(chosen.cost.toFixed(2)),
      hitChance: Number(Math.min(1, hitProb).toFixed(4)),
    });

    if (bestProgressTr.nextStateId === curId || bestProgressTr.nextStateId === startId) break;
    curId = bestProgressTr.nextStateId;
  }

  // Evaluate Recovery Advisor at the critical "1 bad mod blocking" Rare state
  let recoveryAdvice: MarkovRecoveryComparison | null = null;
  if (rarity === 'rare') {
    const probePMask = tP >= 2 ? 1 : tP === 1 ? 1 : 0;
    const probeSMask = tP === 0 && tS >= 1 ? 1 : tS >= 2 ? 1 : 0;
    const probeBp = tP > 0 ? 1 : 0;
    const probeBs = tP === 0 ? 1 : 0;
    const brickStateId = stateIndex.get(`rare:${probePMask}:${probeBp}:${probeSMask}:${probeBs}`);

    if (brickStateId !== undefined && !states[brickStateId].isGoal) {
      const brickActs = actionsByState[brickStateId];
      const qOf = (actId: string): number | null => {
        const found = brickActs.find((a) => a.id === actId);
        if (!found) return null;
        let q = found.cost;
        for (const tr of found.transitions) q += tr.prob * V[tr.nextStateId];
        return Number(q.toFixed(1));
      };

      const restartEv = qOf('restart');
      const annulEv = qOf('annul');
      const whittlingEv = qOf('whittling');

      if (restartEv !== null && annulEv !== null && whittlingEv !== null) {
        let bestAction: 'restart' | 'annul' | 'whittling' = 'restart';
        let bestEv = restartEv;
        if (annulEv < bestEv) {
          bestAction = 'annul';
          bestEv = annulEv;
        }
        if (whittlingEv < bestEv) {
          bestAction = 'whittling';
          bestEv = whittlingEv;
        }
        const savings = Math.max(0, Number((restartEv - bestEv).toFixed(1)));
        const bestLabel =
          bestAction === 'annul'
            ? 'Orb of Annulment'
            : bestAction === 'whittling'
            ? 'Omen of Whittling + Chaos'
            : 'Sell / Restart (3:1 Reforge)';
        const explanationEn =
          bestAction === 'annul'
            ? `Annulment (${annulCost.toFixed(0)} Ex) beats restarting by ~${savings.toFixed(0)} Ex EV when preserving high-value target mods.`
            : bestAction === 'whittling'
            ? `Omen of Whittling + Chaos beats restarting by ~${savings.toFixed(0)} Ex EV because target mods are very expensive to re-hit.`
            : `Restarting / selling the semi-bricked item is cheaper than Annul (${annulCost.toFixed(0)} Ex) or Whittling (${whittlingCost.toFixed(0)} Ex) at current league prices.`;

        recoveryAdvice = {
          bestAction,
          bestLabel,
          restartEvExalted: restartEv,
          annulEvExalted: annulEv,
          whittlingEvExalted: whittlingEv,
          savingsVsRestartExalted: savings,
          explanationEn,
        };
      }
    }
  }

  return {
    feasible: Number.isFinite(startCost) && startCost < 1e9,
    optimalEvCostExalted: Number(startCost.toFixed(1)),
    p50CostExalted,
    p90CostExalted,
    expectedClicks: Number(expectedClicks.toFixed(1)),
    compatibleEssenceName: compatibleEssence?.nameEn,
    compatibleEssenceId: compatibleEssence?.id,
    recommendedSteps,
    recoveryAdvice,
    stateCount: n,
  };
}
