import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CraftingDataset, LeagueEconomyData } from '../../types/poe2';
import {
  computeExactJointSlotOdds,
  computeSlotJointProbability,
  solveMarkovCraftingPlan,
  type SlottedTargetMod,
} from '../crafting/markovCraftEngine';
import { getAvailableModsForClass } from '../crafting/oddsCalculator';

const DATA_DIR = path.resolve(process.cwd(), 'public/data');
const crafting = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, 'crafting-mods.json'), 'utf8')
) as CraftingDataset;

const mockEconomy: LeagueEconomyData = {
  game: 'Path of Exile 2',
  patch: '1.0.0',
  league: 'Conquerors of Wraeclast',
  leagueSlug: 'conquerors-of-wraeclast',
  updatedAt: '2026-12-20T10:00:00.000Z',
  source: 'test',
  rates: { divineInExalted: 316, divineInChaos: 22, exaltedInChaos: 1 / 14 },
  items: [
    { id: 'curr-exalted-orb', en: 'Exalted Orb', pt: 'Orbe Exaltado', category: 'currency', priceExalted: 1, priceDivine: 1 / 316, change7d: 0, sparkline7d: [1, 1] },
    { id: 'curr-regal-orb', en: 'Regal Orb', pt: 'Orbe Régio', category: 'currency', priceExalted: 1.2, priceDivine: 0.004, change7d: 0, sparkline7d: [1, 1] },
    { id: 'curr-chaos-orb', en: 'Chaos Orb', pt: 'Orbe do Caos', category: 'currency', priceExalted: 14, priceDivine: 0.044, change7d: 0, sparkline7d: [14, 14] },
    { id: 'curr-orb-of-annulment', en: 'Orb of Annulment', pt: 'Orbe da Anulação', category: 'currency', priceExalted: 65, priceDivine: 0.2, change7d: 0, sparkline7d: [65, 65] },
    { id: 'omen-sinistral-exaltation', en: 'Omen of Sinistral Exaltation', pt: 'Presságio Sinistral', category: 'omen', priceExalted: 10, priceDivine: 0.03, change7d: 0, sparkline7d: [10, 10] },
    { id: 'omen-dextral-exaltation', en: 'Omen of Dextral Exaltation', pt: 'Presságio Dextral', category: 'omen', priceExalted: 12, priceDivine: 0.04, change7d: 0, sparkline7d: [12, 12] },
    { id: 'omen-whittling', en: 'Omen of Whittling', pt: 'Presságio do Entalhe', category: 'omen', priceExalted: 750, priceDivine: 2.37, change7d: 0, sparkline7d: [750, 750] },
    { id: 'essence-greater-enhancement', en: 'Greater Essence of Enhancement', pt: 'Essência Maior do Aprimoramento', category: 'currency', priceExalted: 9, priceDivine: 0.03, change7d: 0, sparkline7d: [9, 9] },
    { id: 'essence-greater-haste', en: 'Greater Essence of Haste', pt: 'Essência Maior da Pressa', category: 'currency', priceExalted: 12, priceDivine: 0.04, change7d: 0, sparkline7d: [12, 12] },
  ],
};

describe('Absorbing Markov Chain & Exact Multi-Mod Forge Engine (PoE 2)', () => {
  it('strictly decreases joint probability as more mods are slotted (fixing 4-mod Evasion Boots case)', () => {
    const bootsCls = crafting.itemClasses.find((c) => c.id === 'boots')!;
    const evBase = bootsCls.bases.find((b) => (b.tags ?? []).includes('dex_armour'))!;
    const allMods = getAvailableModsForClass(crafting.modGroups, 'boots', 82, undefined, evBase.tags);

    const msMod = allMods.find((m) => m.group.modGroup === 'MovementVelocity')!;
    const pctEvMod = allMods.find(
      (m) => m.group.modGroup === 'DefencesPercent' && /evasion/i.test(m.group.labelEn)
    )!;
    const flatEvMod = allMods.find(
      (m) => m.group.modGroup === 'BaseLocalDefences' && /evasion/i.test(m.group.labelEn)
    )!;
    const fireResMod = allMods.find((m) => /fire resistance/i.test(m.group.labelEn))!;

    const toTarget = (m: (typeof allMods)[number]): SlottedTargetMod => ({
      groupId: m.group.id,
      modGroup: m.group.modGroup,
      slot: m.group.slot,
      labelEn: m.group.labelEn,
      targetWeight: m.totalGroupWeight,
      groupWeight: m.totalGroupWeight,
      minIlvl: 1,
      tierNum: null,
    });

    const oneMod = computeExactJointSlotOdds({
      allClassMods: allMods,
      slottedTargets: [toTarget(msMod)],
      rarity: 'rare',
    });
    const twoMods = computeExactJointSlotOdds({
      allClassMods: allMods,
      slottedTargets: [toTarget(msMod), toTarget(pctEvMod)],
      rarity: 'rare',
    });
    const fourMods = computeExactJointSlotOdds({
      allClassMods: allMods,
      slottedTargets: [
        toTarget(msMod),
        toTarget(pctEvMod),
        toTarget(flatEvMod),
        toTarget(fireResMod),
      ],
      rarity: 'rare',
    });

    // Adding more desired mods MUST strictly reduce joint probability!
    expect(oneMod.allTogetherProbability).toBeGreaterThan(twoMods.allTogetherProbability);
    expect(twoMods.allTogetherProbability).toBeGreaterThan(fourMods.allTogetherProbability);
    // 4-mod joint odds must be realistically small (< 1% even on pure-DEX base) and far below single-roll "any 1" sum!
    expect(fourMods.allTogetherPercent).toBeGreaterThan(0);
    expect(fourMods.allTogetherPercent).toBeLessThan(1);
    expect(fourMods.allTogetherPercent).toBeLessThan(fourMods.anyOneSingleRollPercent / 10);
    expect(fourMods.allTogetherAvgTries!).toBeGreaterThan(100);
  });

  it('accounts for tier-blocking failure when a specific T1 tier is targeted', () => {
    const pAny = computeSlotJointProbability(
      [{ targetWeight: 1000, groupWeight: 1000 }],
      10000,
      3
    );
    const pT1Only = computeSlotJointProbability(
      [{ targetWeight: 100, groupWeight: 1000 }],
      10000,
      3
    );
    expect(pT1Only).toBeLessThan(pAny);
    expect(pT1Only).toBeGreaterThan(0.02);
    expect(pT1Only).toBeLessThan(0.04);
  });

  it('solves the Absorbing Markov Chain + MDP policy fast, detects compatible Essence, and gives valid Recovery Advice', () => {
    const bootsCls = crafting.itemClasses.find((c) => c.id === 'boots')!;
    const evBase = bootsCls.bases.find((b) => (b.tags ?? []).includes('dex_armour'))!;
    const allMods = getAvailableModsForClass(crafting.modGroups, 'boots', 82, undefined, evBase.tags);

    const msMod = allMods.find((m) => m.group.modGroup === 'MovementVelocity')!;
    const pctEvMod = allMods.find(
      (m) => m.group.modGroup === 'DefencesPercent' && /evasion/i.test(m.group.labelEn)
    )!;
    const fireResMod = allMods.find((m) => /fire resistance/i.test(m.group.labelEn))!;

    const t0 = performance.now();
    const plan = solveMarkovCraftingPlan({
      itemClassId: 'boots',
      allClassMods: allMods,
      slottedTargets: [
        {
          groupId: msMod.group.id,
          modGroup: msMod.group.modGroup,
          slot: msMod.group.slot,
          labelEn: msMod.group.labelEn,
          targetWeight: msMod.availableTiers[0].weight,
          groupWeight: msMod.totalGroupWeight,
          minIlvl: msMod.availableTiers[0].minIlvl,
          tierNum: 1,
        },
        {
          groupId: pctEvMod.group.id,
          modGroup: pctEvMod.group.modGroup,
          slot: pctEvMod.group.slot,
          labelEn: pctEvMod.group.labelEn,
          targetWeight: pctEvMod.totalGroupWeight,
          groupWeight: pctEvMod.totalGroupWeight,
          minIlvl: 1,
          tierNum: null,
        },
        {
          groupId: fireResMod.group.id,
          modGroup: fireResMod.group.modGroup,
          slot: fireResMod.group.slot,
          labelEn: fireResMod.group.labelEn,
          targetWeight: fireResMod.totalGroupWeight,
          groupWeight: fireResMod.totalGroupWeight,
          minIlvl: 1,
          tierNum: null,
        },
      ],
      economy: mockEconomy,
      baseCostExalted: 3,
    });
    const elapsedMs = performance.now() - t0;

    expect(plan.feasible).toBe(true);
    expect(elapsedMs).toBeLessThan(100); // Blazing fast even on cold JIT / busy CI runners
    expect(plan.optimalEvCostExalted).toBeGreaterThan(0);
    expect(plan.p90CostExalted).toBeGreaterThanOrEqual(plan.p50CostExalted);
    expect(plan.compatibleEssenceName).toBeTruthy();
    expect(plan.recommendedSteps.length).toBeGreaterThanOrEqual(2);
    expect(plan.recoveryAdvice).not.toBeNull();
    expect(['restart', 'annul', 'whittling']).toContain(plan.recoveryAdvice!.bestAction);
  });

  it('honors Magic-only Forge mode, gates Greater Essence on T1-only lock, and applies forceTag & doubleRoll', () => {
    const bootsCls = crafting.itemClasses.find((c) => c.id === 'boots')!;
    const evBase = bootsCls.bases.find((b) => (b.tags ?? []).includes('dex_armour'))!;
    const allMods = getAvailableModsForClass(crafting.modGroups, 'boots', 82, undefined, evBase.tags);

    const msMod = allMods.find((m) => m.group.modGroup === 'MovementVelocity')!;
    const pctEvMod = allMods.find(
      (m) => m.group.modGroup === 'DefencesPercent' && /evasion/i.test(m.group.labelEn)
    )!;
    const lifeMod = allMods.find((m) => m.group.modGroup === 'IncreasedLife')!;

    // 1. Magic-only mode must never suggest Regal, Essence, or Exalted orbs
    const magicPlan = solveMarkovCraftingPlan({
      itemClassId: 'boots',
      allClassMods: allMods,
      slottedTargets: [
        {
          groupId: msMod.group.id,
          modGroup: msMod.group.modGroup,
          slot: msMod.group.slot,
          labelEn: msMod.group.labelEn,
          targetWeight: msMod.totalGroupWeight,
          groupWeight: msMod.totalGroupWeight,
          minIlvl: 1,
          tierNum: null,
        },
      ],
      economy: mockEconomy,
      rarity: 'magic',
    });
    expect(magicPlan.feasible).toBe(true);
    expect(magicPlan.recommendedSteps.every((s) => s.actionId === 'transmute-augment')).toBe(true);
    expect(magicPlan.recoveryAdvice).toBeNull();

    // 2. Greater Essence is gated when the user explicitly locks T1 only
    const t1OnlyPlan = solveMarkovCraftingPlan({
      itemClassId: 'boots',
      allClassMods: allMods,
      slottedTargets: [
        {
          groupId: pctEvMod.group.id,
          modGroup: pctEvMod.group.modGroup,
          slot: pctEvMod.group.slot,
          labelEn: pctEvMod.group.labelEn,
          targetWeight: pctEvMod.availableTiers[0].weight,
          groupWeight: pctEvMod.totalGroupWeight,
          minIlvl: pctEvMod.availableTiers[0].minIlvl,
          tierNum: 1,
        },
      ],
      economy: mockEconomy,
    });
    expect(t1OnlyPlan.compatibleEssenceId).toBeUndefined();

    // 3. forceTag (Life Essence) boosts probability of rolling Life mod in joint odds
    const lifeTarget: SlottedTargetMod = {
      groupId: lifeMod.group.id,
      modGroup: lifeMod.group.modGroup,
      slot: lifeMod.group.slot,
      labelEn: lifeMod.group.labelEn,
      targetWeight: lifeMod.totalGroupWeight,
      groupWeight: lifeMod.totalGroupWeight,
      minIlvl: 1,
      tierNum: null,
    };
    const plainLife = computeExactJointSlotOdds({
      allClassMods: allMods,
      slottedTargets: [lifeTarget],
      rarity: 'rare',
    });
    const forcedLife = computeExactJointSlotOdds({
      allClassMods: allMods,
      slottedTargets: [lifeTarget],
      rarity: 'rare',
      specialModifier: {
        id: 'sim-ess-body',
        kind: 'essence',
        en: 'Greater Essence of the Body',
        pt: 'Essência Maior do Corpo',
        descriptionEn: 'Guarantees a Life-tagged modifier.',
        effect: { forceTag: 'Life' },
      },
    });
    expect(forcedLife.allTogetherProbability).toBeGreaterThan(plainLife.allTogetherProbability);
    expect(forcedLife.anyOneSingleRollPercent).toBeGreaterThan(plainLife.anyOneSingleRollPercent);

    // 4. restrictSlot: 'prefix' with only a Suffix target slotted must return 0%
    const fireRes = allMods.find((m) => m.group.modGroup === 'FireResistance')!;
    const suffixOnlyTarget: SlottedTargetMod = {
      groupId: fireRes.group.id,
      modGroup: fireRes.group.modGroup,
      slot: fireRes.group.slot,
      labelEn: fireRes.group.labelEn,
      targetWeight: fireRes.totalGroupWeight,
      groupWeight: fireRes.totalGroupWeight,
      minIlvl: 1,
      tierNum: null,
    };
    const impossibleSinistral = computeExactJointSlotOdds({
      allClassMods: allMods,
      slottedTargets: [suffixOnlyTarget],
      rarity: 'rare',
      specialModifier: {
        id: 'sim-sinistral',
        kind: 'omen',
        en: 'Omen of Sinistral Exaltation',
        pt: 'Presságio da Exaltação Sinistral',
        descriptionEn: 'Prefixes only',
        effect: { restrictSlot: 'prefix' },
      },
    });
    expect(impossibleSinistral.anyOneSingleRollPercent).toBe(0);
    expect(impossibleSinistral.allTogetherProbability).toBe(0);
  });

  it('converges accurately on 4-mod T1-locked crafts via renewal-eliminated Howard Policy Iteration', () => {
    const bootsCls = crafting.itemClasses.find((c) => c.id === 'boots')!;
    const evBase = bootsCls.bases.find((b) => (b.tags ?? []).includes('dex_armour'))!;
    const allMods = getAvailableModsForClass(crafting.modGroups, 'boots', 82, undefined, evBase.tags);

    const msMod = allMods.find((m) => m.group.modGroup === 'MovementVelocity')!;
    const pctEvMod = allMods.find(
      (m) => m.group.modGroup === 'DefencesPercent' && /evasion/i.test(m.group.labelEn)
    )!;
    const fireResMod = allMods.find((m) => m.group.modGroup === 'FireResistance')!;
    const coldResMod = allMods.find((m) => m.group.modGroup === 'ColdResistance')!;

    const makeT1 = (m: (typeof allMods)[number]): SlottedTargetMod => ({
      groupId: m.group.id,
      modGroup: m.group.modGroup,
      slot: m.group.slot,
      labelEn: m.group.labelEn,
      targetWeight: m.availableTiers[0].weight,
      groupWeight: m.totalGroupWeight,
      minIlvl: m.availableTiers[0].minIlvl,
      tierNum: 1,
    });

    const threeTargets = [makeT1(msMod), makeT1(pctEvMod), makeT1(fireResMod)];
    const fourTargets = [...threeTargets, makeT1(coldResMod)];

    const plan3 = solveMarkovCraftingPlan({
      itemClassId: 'boots',
      allClassMods: allMods,
      slottedTargets: threeTargets,
      economy: mockEconomy,
      baseCostExalted: 3,
    });
    const plan4 = solveMarkovCraftingPlan({
      itemClassId: 'boots',
      allClassMods: allMods,
      slottedTargets: fourTargets,
      economy: mockEconomy,
      baseCostExalted: 3,
    });

    expect(plan3.feasible).toBe(true);
    expect(plan4.feasible).toBe(true);
    expect(plan4.stateCount).toBeGreaterThan(115);
    // Strict monotonicity: adding a 4th T1 target must dramatically increase EV (no early-iteration truncation!)
    expect(plan4.optimalEvCostExalted).toBeGreaterThan(plan3.optimalEvCostExalted);
    expect(plan4.optimalEvCostExalted).toBeGreaterThan(100_000);
    expect(plan4.expectedClicks).toBeGreaterThan(10_000);
  });
});
