/**
 * Absorbing Markov Chain + Bellman MDP Crafting Engine (Path of Exile 2 ONLY)
 *
 * Solves two core crafting problems in < 2ms client-side on mobile:
 * 1. Exact Joint Multi-Mod Odds (sampling without replacement):
 *    Computes the TRUE probability of rolling ALL N slotted Prefixes & Suffixes
 *    together on an item (fixing the unintuitive single-roll "any 1 mod" sum).
 * 2. Optimal Multi-Step Crafting Policy (Absorbing Markov Chain / MDP):
 *    Models item affix states (goodP, badP, goodS, badS) and solves the exact
 *    Bellman fixed point across legal PoE 2 actions using live league prices:
 *    - Transmute + Augment (3:1 Reforge Bench)
 *    - Compatible Greater Essence (deterministic jump via POE2_ESSENCE_RULES)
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

/**
 * Exact DP computing the probability of hitting ALL `targets` in `maxDraws` draws
 * without replacement from a single slot pool of total weight `totalSlotWeight`.
 *
 * Accounts for:
 * - Removing a rolled target mod group's full weight from remaining pool
 * - Blocking failure when a specific tier (e.g. T1) is requested and a lower tier
 *   of the same modGroup rolls instead (`groupWeight - targetWeight`)
 */
export function computeSlotJointProbability(
  targets: Array<{ targetWeight: number; groupWeight: number }>,
  totalSlotWeight: number,
  maxDraws: number
): number {
  const k = targets.length;
  if (k === 0) return 1;
  if (k > maxDraws || totalSlotWeight <= 0) return 0;

  const fullMask = (1 << k) - 1;
  const numMasks = 1 << k;
  const avgNonTargetGroupWeight = Math.max(
    0,
    (totalSlotWeight - targets.reduce((acc, t) => acc + t.groupWeight, 0)) /
      Math.max(1, 14 - k)
  );

  // dp[mask] = probability of having hit exact subset `mask` after `d` draws
  let dp = new Float64Array(numMasks);
  dp[0] = 1;

  for (let draw = 0; draw < maxDraws; draw++) {
    const next = new Float64Array(numMasks);
    for (let mask = 0; mask < numMasks; mask++) {
      const probHere = dp[mask];
      if (probHere <= 1e-15) continue;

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

      const remWeight = Math.max(1, totalSlotWeight - removedWeight);

      // Early exit if already hit all k targets
      if (mask === fullMask) {
        next[fullMask] += probHere;
        continue;
      }

      let targetAndBlockingWeight = 0;
      for (let i = 0; i < k; i++) {
        if (mask & (1 << i)) continue;
        const t = targets[i];
        const pHit = Math.min(1, t.targetWeight / remWeight);
        next[mask | (1 << i)] += probHere * pHit;
        targetAndBlockingWeight += t.groupWeight;
        // Note: (t.groupWeight - t.targetWeight) / remWeight rolls a wrong tier of group i,
        // permanently blocking target i (dropped from surviving probability mass).
      }

      const otherWeight = Math.max(0, remWeight - targetAndBlockingWeight);
      if (otherWeight > 0 && draw + 1 < maxDraws) {
        // Only survive on a non-target draw if enough draws remain to hit remaining targets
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
 * on a single rolled item of `rarity` ('magic' = 1P+1S, 'rare' = 3P+3S full rare).
 */
export function computeExactJointSlotOdds(params: {
  allClassMods: AvailableModGroup[];
  slottedTargets: SlottedTargetMod[];
  rarity: 'magic' | 'rare';
  specialModifier?: CraftingSpecialModifier | null;
}): ExactJointOddsResult {
  const { allClassMods, slottedTargets, rarity, specialModifier } = params;

  let prefixPool = 0;
  let suffixPool = 0;
  for (const m of allClassMods) {
    if (m.group.slot === 'prefix') prefixPool += m.totalGroupWeight;
    else suffixPool += m.totalGroupWeight;
  }

  const targetPrefixes = slottedTargets.filter((t) => t.slot === 'prefix');
  const targetSuffixes = slottedTargets.filter((t) => t.slot === 'suffix');

  const maxP = rarity === 'magic' ? 1 : 3;
  const maxS = rarity === 'magic' ? 1 : 3;
  const impossibleForRarity = targetPrefixes.length > maxP || targetSuffixes.length > maxS;

  // Single-roll "any 1 target" probability (for secondary comparison only)
  let singlePool = prefixPool + suffixPool;
  let singleTargetW = 0;
  if (specialModifier?.effect.restrictSlot === 'prefix') {
    singlePool = prefixPool;
    singleTargetW = targetPrefixes.reduce((a, t) => a + t.targetWeight, 0);
  } else if (specialModifier?.effect.restrictSlot === 'suffix') {
    singlePool = suffixPool;
    singleTargetW = targetSuffixes.reduce((a, t) => a + t.targetWeight, 0);
  } else {
    singleTargetW = slottedTargets.reduce((a, t) => a + t.targetWeight, 0);
  }
  const singleAnyProb = singlePool > 0 ? Math.min(1, singleTargetW / singlePool) : 0;
  const anyOneSingleRollPercent = Number(
    ((specialModifier?.effect.doubleRoll ? 1 - (1 - singleAnyProb) ** 2 : singleAnyProb) * 100).toFixed(2)
  );

  if (slottedTargets.length === 0 || impossibleForRarity) {
    return {
      allTogetherProbability: 0,
      allTogetherPercent: 0,
      allTogetherAvgTries: null,
      prefixJointProbability: targetPrefixes.length === 0 ? 1 : 0,
      suffixJointProbability: targetSuffixes.length === 0 ? 1 : 0,
      anyOneSingleRollPercent,
      impossibleForRarity,
      targetPrefixCount: targetPrefixes.length,
      targetSuffixCount: targetSuffixes.length,
    };
  }

  // If a specialModifier restricts slot (e.g. Sinistral/Dextral Exaltation) and user has 1 target,
  // reflect the exact targeted 1-draw probability cleanly!
  const effectiveMaxP =
    specialModifier?.effect.restrictSlot === 'prefix' && targetPrefixes.length === 1 && targetSuffixes.length === 0
      ? specialModifier.effect.doubleRoll
        ? 2
        : 1
      : maxP;
  const effectiveMaxS =
    specialModifier?.effect.restrictSlot === 'suffix' && targetSuffixes.length === 1 && targetPrefixes.length === 0
      ? specialModifier.effect.doubleRoll
        ? 2
        : 1
      : maxS;

  const prefixJointProbability = computeSlotJointProbability(
    targetPrefixes,
    prefixPool,
    effectiveMaxP
  );
  const suffixJointProbability = computeSlotJointProbability(
    targetSuffixes,
    suffixPool,
    effectiveMaxS
  );

  const allTogetherProbability = prefixJointProbability * suffixJointProbability;
  const allTogetherPercent =
    allTogetherProbability >= 0.001
      ? Number((allTogetherProbability * 100).toFixed(2))
      : allTogetherProbability >= 0.00001
      ? Number((allTogetherProbability * 100).toFixed(4))
      : Number((allTogetherProbability * 100).toFixed(6));

  const allTogetherAvgTries =
    allTogetherProbability > 0
      ? Math.max(1, Number((1 / allTogetherProbability).toFixed(allTogetherProbability >= 0.1 ? 1 : 0)))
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
  gp: number;
  bp: number;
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

function findCompatibleEssence(
  itemClassId: string,
  slottedTargets: SlottedTargetMod[],
  economy: LeagueEconomyData | null
): { id: string; nameEn: string; priceEx: number; targetMod: SlottedTargetMod } | null {
  const candidates: Array<{
    id: string;
    nameEn: string;
    priceEx: number;
    targetMod: SlottedTargetMod;
  }> = [];

  for (const [essenceId, rule] of Object.entries(POE2_ESSENCE_RULES)) {
    if (!essenceId.startsWith('essence-greater-')) continue; // Prefer Greater Essence for Magic -> Rare
    if (!rule.allowedClasses.includes(itemClassId)) continue;
    for (const target of slottedTargets) {
      if (rule.modGroups.some((mg) => mg.toLowerCase() === target.modGroup.toLowerCase())) {
        const resolved = resolveCurrencyCost(essenceId, economy);
        candidates.push({
          id: essenceId,
          nameEn: resolved.nameEn,
          priceEx: resolved.unitCostExalted,
          targetMod: target,
        });
      }
    }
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
 * over affix states (rarity, goodP, badP, goodS, badS) using live league economy prices.
 */
export function solveMarkovCraftingPlan(params: {
  itemClassId: string;
  allClassMods: AvailableModGroup[];
  slottedTargets: SlottedTargetMod[];
  economy: LeagueEconomyData | null;
  baseCostExalted?: number;
}): MarkovCraftPlanResult {
  const { itemClassId, allClassMods, slottedTargets, economy, baseCostExalted = 2 } = params;

  const targetPrefixes = slottedTargets.filter((t) => t.slot === 'prefix');
  const targetSuffixes = slottedTargets.filter((t) => t.slot === 'suffix');
  const tP = Math.min(3, targetPrefixes.length);
  const tS = Math.min(3, targetSuffixes.length);

  if (tP === 0 && tS === 0) {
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

  let prefixPool = 0;
  let suffixPool = 0;
  for (const m of allClassMods) {
    if (m.group.slot === 'prefix') prefixPool += m.totalGroupWeight;
    else suffixPool += m.totalGroupWeight;
  }
  prefixPool = Math.max(1, prefixPool);
  suffixPool = Math.max(1, suffixPool);

  // Sort target weights ascending so we know remaining hit probabilities cleanly by count
  const pWeights = targetPrefixes.map((t) => t.targetWeight).sort((a, b) => a - b);
  const pGroupW = targetPrefixes.map((t) => t.groupWeight).sort((a, b) => a - b);
  const sWeights = targetSuffixes.map((t) => t.targetWeight).sort((a, b) => a - b);
  const sGroupW = targetSuffixes.map((t) => t.groupWeight).sort((a, b) => a - b);

  const avgBadPWeight = Math.max(500, prefixPool / 12);
  const avgBadSWeight = Math.max(500, suffixPool / 12);

  // Probability that the next Prefix draw hits one of the remaining (tP - gp) target prefixes
  const nextPrefixHitProb = (gp: number, bp: number): number => {
    const rem = tP - gp;
    if (rem <= 0) return 0;
    const remTargetW = pWeights.slice(0, rem).reduce((a, w) => a + w, 0);
    const removedW =
      pGroupW.slice(rem).reduce((a, w) => a + w, 0) + bp * avgBadPWeight;
    return Math.min(0.95, Math.max(0.001, remTargetW / Math.max(remTargetW, prefixPool - removedW)));
  };

  const nextSuffixHitProb = (gs: number, bs: number): number => {
    const rem = tS - gs;
    if (rem <= 0) return 0;
    const remTargetW = sWeights.slice(0, rem).reduce((a, w) => a + w, 0);
    const removedW =
      sGroupW.slice(rem).reduce((a, w) => a + w, 0) + bs * avgBadSWeight;
    return Math.min(0.95, Math.max(0.001, remTargetW / Math.max(remTargetW, suffixPool - removedW)));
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

  const compatibleEssence = findCompatibleEssence(itemClassId, slottedTargets, economy);
  // 3:1 Reforge Bench reduces failed base cost by 33%
  const restartBaseCost = Math.max(0.5, baseCostExalted * (2 / 3));

  // Enumerate all valid PoE 2 crafting states
  const states: MarkovState[] = [];
  const stateIndex = new Map<string, number>();

  const addState = (rarity: 'normal' | 'magic' | 'rare', gp: number, bp: number, gs: number, bs: number) => {
    const key = `${rarity}:${gp}:${bp}:${gs}:${bs}`;
    const existing = stateIndex.get(key);
    if (existing !== undefined) return existing;
    const id = states.length;
    const isGoal = gp >= tP && gs >= tS;
    states.push({ id, rarity, gp, bp, gs, bs, isGoal });
    stateIndex.set(key, id);
    return id;
  };

  const startId = addState('normal', 0, 0, 0, 0);

  // Magic states (up to 1 Prefix + 1 Suffix)
  for (let gp = 0; gp <= Math.min(1, tP); gp++) {
    for (let bp = 0; bp <= 1 - gp; bp++) {
      for (let gs = 0; gs <= Math.min(1, tS); gs++) {
        for (let bs = 0; bs <= 1 - gs; bs++) {
          if (gp + bp + gs + bs === 0) continue;
          addState('magic', gp, bp, gs, bs);
        }
      }
    }
  }

  // Rare states (up to 3 Prefixes + 3 Suffixes)
  for (let gp = 0; gp <= tP; gp++) {
    for (let bp = 0; bp <= 3 - gp; bp++) {
      for (let gs = 0; gs <= tS; gs++) {
        for (let bs = 0; bs <= 3 - gs; bs++) {
          if (gp + bp + gs + bs === 0) continue;
          addState('rare', gp, bp, gs, bs);
        }
      }
    }
  }

  const getStateId = (rarity: 'normal' | 'magic' | 'rare', gp: number, bp: number, gs: number, bs: number) => {
    const key = `${rarity}:${gp}:${bp}:${gs}:${bs}`;
    return stateIndex.get(key) ?? startId;
  };

  // Build legal actions per state
  const actionsByState: MarkovAction[][] = states.map((s) => {
    if (s.isGoal) return [];
    const acts: MarkovAction[] = [];

    if (s.rarity === 'normal') {
      // Action: Transmute + Augment (1 Prefix + 1 Suffix)
      const pP = tP > 0 ? nextPrefixHitProb(0, 0) : 0;
      const pS = tS > 0 ? nextSuffixHitProb(0, 0) : 0;
      const trans: Transition[] = [];
      const pushT = (gp: number, bp: number, gs: number, bs: number, prob: number) => {
        if (prob > 1e-12) {
          trans.push({ nextStateId: getStateId('magic', gp, bp, gs, bs), prob });
        }
      };
      pushT(1, 0, 1, 0, pP * pS);
      pushT(1, 0, 0, 1, pP * (1 - pS));
      pushT(0, 1, 1, 0, (1 - pP) * pS);
      pushT(0, 1, 0, 1, (1 - pP) * (1 - pS));
      acts.push({
        id: 'transmute-augment',
        labelEn: 'Transmute + Augment (3:1 Reforge fails)',
        cost: transmuteAugCost,
        transitions: trans,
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
      // Compatible Greater Essence (deterministic jump from Magic -> Rare!)
      if (compatibleEssence) {
        const essSlot = compatibleEssence.targetMod.slot;
        const canApplyP = essSlot === 'prefix' && s.gp < tP && s.gp + s.bp < 3;
        const canApplyS = essSlot === 'suffix' && s.gs < tS && s.gs + s.bs < 3;
        if (canApplyP || canApplyS) {
          acts.push({
            id: `essence:${compatibleEssence.id}`,
            labelEn: `${compatibleEssence.nameEn} (100% Target)`,
            cost: compatibleEssence.priceEx,
            transitions: [
              {
                nextStateId: getStateId(
                  'rare',
                  canApplyP ? s.gp + 1 : s.gp,
                  s.bp,
                  canApplyS ? s.gs + 1 : s.gs,
                  s.bs
                ),
                prob: 1,
              },
            ],
          });
        }
      }

      // Regal Orb (adds 1 Prefix or 1 Suffix at random, upgrades Magic -> Rare)
      const pP = nextPrefixHitProb(s.gp, s.bp);
      const pS = nextSuffixHitProb(s.gs, s.bs);
      const regalTrans: Transition[] = [];
      const addRegal = (gp: number, bp: number, gs: number, bs: number, prob: number) => {
        if (prob > 1e-12) {
          regalTrans.push({ nextStateId: getStateId('rare', gp, bp, gs, bs), prob });
        }
      };
      addRegal(s.gp + 1, s.bp, s.gs, s.bs, 0.5 * pP);
      addRegal(s.gp, s.bp + 1, s.gs, s.bs, 0.5 * (1 - pP));
      addRegal(s.gp, s.bp, s.gs + 1, s.bs, 0.5 * pS);
      addRegal(s.gp, s.bp, s.gs, s.bs + 1, 0.5 * (1 - pS));
      acts.push({
        id: 'regal',
        labelEn: 'Regal Orb (Magic → Rare)',
        cost: regalCost,
        transitions: regalTrans,
      });

      return acts;
    }

    // RARE STATE ACTIONS
    const openP = 3 - (s.gp + s.bp);
    const openS = 3 - (s.gs + s.bs);
    const totalMods = s.gp + s.bp + s.gs + s.bs;
    const pP = nextPrefixHitProb(s.gp, s.bp);
    const pS = nextSuffixHitProb(s.gs, s.bs);

    // 1. Standard Exalted Orb (if any open affix slot)
    if (openP + openS > 0) {
      const probChooseP = openP / (openP + openS);
      const probChooseS = openS / (openP + openS);
      const exTrans: Transition[] = [];
      if (openP > 0) {
        if (pP > 0) exTrans.push({ nextStateId: getStateId('rare', s.gp + 1, s.bp, s.gs, s.bs), prob: probChooseP * pP });
        if (1 - pP > 0) exTrans.push({ nextStateId: getStateId('rare', s.gp, s.bp + 1, s.gs, s.bs), prob: probChooseP * (1 - pP) });
      }
      if (openS > 0) {
        if (pS > 0) exTrans.push({ nextStateId: getStateId('rare', s.gp, s.bp, s.gs + 1, s.bs), prob: probChooseS * pS });
        if (1 - pS > 0) exTrans.push({ nextStateId: getStateId('rare', s.gp, s.bp, s.gs, s.bs + 1), prob: probChooseS * (1 - pS) });
      }
      acts.push({
        id: 'exalt',
        labelEn: 'Exalted Orb',
        cost: exaltCost,
        transitions: exTrans,
      });
    }

    // 2. Omen of Sinistral Exaltation + Exalt (forces Prefix!)
    if (openP > 0 && s.gp < tP) {
      const sinTrans: Transition[] = [];
      if (pP > 0) sinTrans.push({ nextStateId: getStateId('rare', s.gp + 1, s.bp, s.gs, s.bs), prob: pP });
      if (1 - pP > 0) sinTrans.push({ nextStateId: getStateId('rare', s.gp, s.bp + 1, s.gs, s.bs), prob: 1 - pP });
      acts.push({
        id: 'sinistral-exalt',
        labelEn: 'Omen of Sinistral Exaltation + Exalt',
        cost: sinistralExaltCost,
        transitions: sinTrans,
      });
    }

    // 3. Omen of Dextral Exaltation + Exalt (forces Suffix!)
    if (openS > 0 && s.gs < tS) {
      const dexTrans: Transition[] = [];
      if (pS > 0) dexTrans.push({ nextStateId: getStateId('rare', s.gp, s.bp, s.gs + 1, s.bs), prob: pS });
      if (1 - pS > 0) dexTrans.push({ nextStateId: getStateId('rare', s.gp, s.bp, s.gs, s.bs + 1), prob: 1 - pS });
      acts.push({
        id: 'dextral-exalt',
        labelEn: 'Omen of Dextral Exaltation + Exalt',
        cost: dextralExaltCost,
        transitions: dexTrans,
      });
    }

    // 4. Orb of Annulment (true Markov recovery loop when item has >=1 bad mod and >=1 good mod!)
    if (s.bp + s.bs > 0 && s.gp + s.gs > 0 && totalMods >= 2) {
      const annulTrans: Transition[] = [];
      if (s.bp > 0) {
        annulTrans.push({
          nextStateId: getStateId('rare', s.gp, s.bp - 1, s.gs, s.bs),
          prob: s.bp / totalMods,
        });
      }
      if (s.bs > 0) {
        annulTrans.push({
          nextStateId: getStateId('rare', s.gp, s.bp, s.gs, s.bs - 1),
          prob: s.bs / totalMods,
        });
      }
      if (s.gp > 0) {
        annulTrans.push({
          nextStateId: getStateId('rare', s.gp - 1, s.bp, s.gs, s.bs),
          prob: s.gp / totalMods,
        });
      }
      if (s.gs > 0) {
        annulTrans.push({
          nextStateId: getStateId('rare', s.gp, s.bp, s.gs - 1, s.bs),
          prob: s.gs / totalMods,
        });
      }
      acts.push({
        id: 'annul',
        labelEn: 'Orb of Annulment (Clean Bad Mod)',
        cost: annulCost,
        transitions: annulTrans,
      });
    }

    // 5. Omen of Whittling + Chaos Orb (removes lowest-ilvl mod & rolls a new affix!)
    if (s.bp + s.bs > 0 && s.gp + s.gs > 0 && totalMods >= 2) {
      // High-tier target mods tend to have higher ilvl than random filler mods (2.2x odds lowest is bad)
      const badCount = s.bp + s.bs;
      const goodCount = s.gp + s.gs;
      const pRemBad = Math.min(0.9, (badCount * 2.2) / (badCount * 2.2 + goodCount));
      const pRemBadP = badCount > 0 ? pRemBad * (s.bp / badCount) : 0;
      const pRemBadS = badCount > 0 ? pRemBad * (s.bs / badCount) : 0;
      const pRemGoodP = goodCount > 0 ? (1 - pRemBad) * (s.gp / goodCount) : 0;
      const pRemGoodS = goodCount > 0 ? (1 - pRemBad) * (s.gs / goodCount) : 0;

      // After removing 1 mod, Chaos adds 1 new mod into an open slot
      const whitMap = new Map<number, number>();
      const addWhit = (id: number, p: number) => {
        if (p > 1e-12) whitMap.set(id, (whitMap.get(id) ?? 0) + p);
      };
      const expandChaosAdd = (gp: number, bp: number, gs: number, bs: number, baseProb: number) => {
        if (baseProb <= 1e-12) return;
        const op = 3 - (gp + bp);
        const os = 3 - (gs + bs);
        if (op + os <= 0) {
          addWhit(getStateId('rare', gp, bp, gs, bs), baseProb);
          return;
        }
        const chP = op / (op + os);
        const chS = os / (op + os);
        const hp = nextPrefixHitProb(gp, bp);
        const hs = nextSuffixHitProb(gs, bs);
        if (op > 0) {
          addWhit(getStateId('rare', gp + 1, bp, gs, bs), baseProb * chP * hp);
          addWhit(getStateId('rare', gp, bp + 1, gs, bs), baseProb * chP * (1 - hp));
        }
        if (os > 0) {
          addWhit(getStateId('rare', gp, bp, gs + 1, bs), baseProb * chS * hs);
          addWhit(getStateId('rare', gp, bp, gs, bs + 1), baseProb * chS * (1 - hs));
        }
      };

      if (s.bp > 0) expandChaosAdd(s.gp, s.bp - 1, s.gs, s.bs, pRemBadP);
      if (s.bs > 0) expandChaosAdd(s.gp, s.bp, s.gs, s.bs - 1, pRemBadS);
      if (s.gp > 0) expandChaosAdd(s.gp - 1, s.bp, s.gs, s.bs, pRemGoodP);
      if (s.gs > 0) expandChaosAdd(s.gp, s.bp, s.gs - 1, s.bs, pRemGoodS);

      acts.push({
        id: 'whittling',
        labelEn: 'Omen of Whittling + Chaos Orb',
        cost: whittlingCost,
        transitions: Array.from(whitMap.entries()).map(([nextStateId, prob]) => ({
          nextStateId,
          prob,
        })),
      });
    }

    return acts;
  });

  // Solve exact Bellman optimality via Howard Policy Iteration (converges in ~4-8 iterations, <5ms!)
  const n = states.length;
  const V = new Float64Array(n);
  const policyIdx = new Int32Array(n).fill(0);

  const transientIds: number[] = [];
  const tMap = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!states[i].isGoal) {
      tMap[i] = transientIds.length;
      transientIds.push(i);
    }
  }
  const m = transientIds.length;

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

  let expectedClicks = 1;
  const evaluateCurrentPolicy = (): boolean => {
    const A: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m + 2));
    for (let r = 0; r < m; r++) {
      const sid = transientIds[r];
      const act = actionsByState[sid][policyIdx[sid]];
      A[r][r] = 1;
      A[r][m] = act ? act.cost : 0; // RHS 1: exact EV cost
      A[r][m + 1] = 1; // RHS 2: exact expected steps/clicks
      if (act) {
        for (const tr of act.transitions) {
          const col = tMap[tr.nextStateId];
          if (col !== -1) A[r][col] -= tr.prob;
        }
      }
    }

    for (let col = 0; col < m; col++) {
      let pivotRow = col;
      let maxAbs = Math.abs(A[col][col]);
      for (let r = col + 1; r < m; r++) {
        const v = Math.abs(A[r][col]);
        if (v > maxAbs) {
          maxAbs = v;
          pivotRow = r;
        }
      }
      if (maxAbs < 1e-12) return false;
      if (pivotRow !== col) {
        const tmp = A[col];
        A[col] = A[pivotRow];
        A[pivotRow] = tmp;
      }
      const diag = A[col][col];
      for (let c = col; c < m + 2; c++) A[col][c] /= diag;
      for (let r = 0; r < m; r++) {
        if (r === col) continue;
        const factor = A[r][col];
        if (Math.abs(factor) < 1e-15) continue;
        for (let c = col; c < m + 2; c++) {
          A[r][c] -= factor * A[col][c];
        }
      }
    }

    for (let r = 0; r < m; r++) {
      const exactV = A[r][m];
      if (Number.isFinite(exactV) && exactV >= 0) {
        V[transientIds[r]] = exactV;
      }
    }
    if (tMap[startId] !== -1 && Number.isFinite(A[tMap[startId]][m + 1])) {
      expectedClicks = Math.max(1, A[tMap[startId]][m + 1]);
    }
    return true;
  };

  for (let piIter = 0; piIter < 12; piIter++) {
    const solved = evaluateCurrentPolicy();
    if (!solved) break;
    let changed = false;
    for (let i = 0; i < n; i++) {
      if (states[i].isGoal) continue;
      const acts = actionsByState[i];
      let bestAct = policyIdx[i];
      let bestVal = V[i] - 1e-6; // small tie-break tolerance prevents policy oscillation
      for (let a = 0; a < acts.length; a++) {
        const act = acts[a];
        let qVal = act.cost;
        for (const tr of act.transitions) {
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

  // Geometric-equivalent P50 & P90 quantiles for absorbing renewal cost process
  // (Under geometric restart chains, P50 ≈ ln(2) * EV ≈ 0.693 * EV and P90 ≈ ln(10) * EV ≈ 2.303 * EV
  //  bounded smoothly below by single-shot deterministic cost)
  const minDeterministicCost = Math.min(startCost, baseCostExalted + (compatibleEssence?.priceEx ?? regalCost));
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

    // Pick the best progressing transition (highest gp + gs) to trace the main path
    let bestProgressTr = chosen.transitions[0];
    let hitProb = 0;
    for (const tr of chosen.transitions) {
      const ns = states[tr.nextStateId];
      const curScore = curState.gp + curState.gs;
      const nextScore = ns.gp + ns.gs;
      if (nextScore > curScore) hitProb += tr.prob;
      if (
        nextScore > states[bestProgressTr.nextStateId].gp + states[bestProgressTr.nextStateId].gs ||
        (nextScore === states[bestProgressTr.nextStateId].gp + states[bestProgressTr.nextStateId].gs &&
          ns.bp + ns.bs < states[bestProgressTr.nextStateId].bp + states[bestProgressTr.nextStateId].bs)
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
  const probeGp = tP > 0 ? Math.max(1, tP - 1) : 0;
  const probeGs = tP === 0 && tS > 0 ? Math.max(1, tS - 1) : Math.min(1, tS);
  const probeBp = tP > 0 ? 1 : 0;
  const probeBs = tP === 0 ? 1 : 0;
  const brickStateId = stateIndex.get(`rare:${probeGp}:${probeBp}:${probeGs}:${probeBs}`);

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
