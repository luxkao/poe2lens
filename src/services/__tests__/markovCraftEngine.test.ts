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
});
