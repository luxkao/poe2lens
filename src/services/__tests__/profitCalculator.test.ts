import { describe, expect, it } from 'vitest';
import type {
  LeagueProfitPricesDataset,
  ProfitBlueprint,
} from '../../features/profit/types';
import type { CraftingDataset, LeagueEconomyData } from '../../types/poe2';
import {
  calculateBlueprintProfit,
  computeExpectedTries,
  computeNetBasesNeeded,
  computeP50Tries,
  computeP90Tries,
} from '../profit/profitCalculator';

const mockEconomy: LeagueEconomyData = {
  game: 'Path of Exile 2',
  patch: '1.0.0',
  league: 'Conquerors of Wraeclast',
  leagueSlug: 'conquerors-of-wraeclast',
  updatedAt: '2026-12-19T10:00:00.000Z',
  source: 'test',
  rates: {
    divineInExalted: 300,
    divineInChaos: 20,
    exaltedInChaos: 1 / 15,
  },
  items: [
    {
      id: 'curr-exalted-orb',
      en: 'Exalted Orb',
      pt: 'Orbe Exaltado',
      category: 'currency',
      priceExalted: 1,
      priceDivine: 1 / 300,
      change7d: 0,
      sparkline7d: [1, 1, 1],
    },
    {
      id: 'curr-chaos-orb',
      en: 'Chaos Orb',
      pt: 'Orbe do Caos',
      category: 'currency',
      priceExalted: 15,
      priceDivine: 0.05,
      change7d: 2,
      sparkline7d: [14, 15, 15],
    },
    {
      id: 'omen-whittling',
      en: 'Omen of Whittling',
      pt: 'Presságio do Entalhe',
      category: 'omen',
      priceExalted: 800,
      priceDivine: 2.67,
      change7d: 5,
      sparkline7d: [750, 780, 800],
    },
  ],
};

const mockCrafting: CraftingDataset = {
  game: 'Path of Exile 2',
  patch: '1.0.0',
  updatedAt: '2026-12-19T10:00:00.000Z',
  availableTags: ['Caster', 'Speed'],
  itemClasses: [
    {
      id: 'wand',
      en: 'Wand',
      pt: 'Varinha',
      slotGroup: 'weapon',
      bases: [
        {
          id: 'b-attuned-wand',
          en: 'Attuned Wand',
          pt: 'Varinha Ajustada',
          dropLevel: 2,
          tags: ['wand'],
        },
      ],
    },
  ],
  modGroups: [
    {
      id: 'm-prefix-spell',
      modGroup: 'GlobalSpellGemsLevel',
      slot: 'prefix',
      labelEn: '+# to Level of all Spell Skills',
      labelPt: '+# Nível de Magias',
      tags: ['Caster'],
      applicableClasses: ['wand'],
      spawnTags: ['wand'],
      tiers: [
        { tier: 1, nameEn: 'T1', namePt: 'T1', minIlvl: 81, weight: 100, statEn: '+5', statPt: '+5' },
      ],
    },
    {
      id: 'm-prefix-other',
      modGroup: 'OtherPrefix',
      slot: 'prefix',
      labelEn: 'Other Prefix',
      labelPt: 'Outro Prefixo',
      tags: ['Caster'],
      applicableClasses: ['wand'],
      spawnTags: ['wand'],
      tiers: [
        { tier: 1, nameEn: 'T1', namePt: 'T1', minIlvl: 1, weight: 900, statEn: 'x', statPt: 'x' },
      ],
    },
  ],
  specialModifiers: [],
};

describe('PoE 2 Profit Crafting Financial Calculator (EV / P90 / ROI)', () => {
  it('computes geometric expected tries E[N] and P90 tries accurately', () => {
    expect(computeExpectedTries(0.25)).toBe(4);
    expect(computeExpectedTries(0.04)).toBe(25);

    // p >= 0.9 => N_90 = 1
    expect(computeP90Tries(0.9)).toBe(1);
    expect(computeP90Tries(0.95)).toBe(1);

    // p = 0.25 => ceil(ln(0.1) / ln(0.75)) = ceil(8.0039) = 9
    expect(computeP90Tries(0.25)).toBe(9);
    // p = 0.10 => ceil(ln(0.1) / ln(0.9)) = ceil(21.854) = 22
    expect(computeP90Tries(0.1)).toBe(22);
    // p = 0.04 => ceil(ln(0.1) / ln(0.96)) = ceil(56.405) = 57
    expect(computeP90Tries(0.04)).toBe(57);
  });

  it('calculates dynamic weight probability, EV Cost, P90 Budget, Net Profit and ROI', () => {
    const bp: ProfitBlueprint = {
      id: 'test-wand',
      patch: '1.0.0',
      titleEn: 'Test Wand',
      titlePt: 'Varinha Teste',
      tier: 'intermediate',
      itemClassId: 'wand',
      baseId: 'b-attuned-wand',
      baseItemEn: 'Attuned Wand',
      baseItemPt: 'Varinha Ajustada',
      minIlvl: 81,
      baseCostExaltedFallback: 5,
      targetModsEn: ['+5 Spell Skills'],
      tradeQueryUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard',
      steps: [
        {
          order: 1,
          action: 'Roll +5 Spell',
          currencyId: 'curr-chaos-orb', // 15 Ex
          currencyQtyPerTry: 1,
          consumesBaseOnFail: false,
          targetModGroup: 'GlobalSpellGemsLevel', // weight 100 / 1000 = 0.10 -> E[N]=10, P90=22
          fallbackHitChance: 0.04,
          instructionPt: 'Passo 1',
          stopConditionPt: 'Parar',
        },
        {
          order: 2,
          action: 'Finish Exalted',
          currencyId: 'curr-exalted-orb', // 1 Ex * 2 = 2 Ex
          currencyQtyPerTry: 2,
          fallbackHitChance: 0.25, // E[N]=4, P90=9
          instructionPt: 'Passo 2',
          stopConditionPt: 'Parar',
        },
      ],
    };

    const syncedPrices: LeagueProfitPricesDataset = {
      league: 'Conquerors of Wraeclast',
      leagueSlug: 'conquerors-of-wraeclast',
      updatedAt: '2026-12-19T10:00:00.000Z',
      prices: {
        'test-wand': {
          blueprintId: 'test-wand',
          sellPriceExalted: 326,
          sampleSize: 6,
          updatedAt: '2026-12-19T10:00:00.000Z',
        },
      },
    };

    const res = calculateBlueprintProfit({
      blueprint: bp,
      economy: mockEconomy,
      crafting: mockCrafting,
      leagueProfitPrices: syncedPrices,
    });

    // Step 1 dynamic probability = 100 / 1000 = 0.10
    expect(res.stepMetrics[0].probabilitySource).toBe('dynamic_weight');
    expect(res.stepMetrics[0].hitChance).toBeCloseTo(0.1, 4);
    expect(res.stepMetrics[0].expectedTries).toBeCloseTo(10, 4);
    expect(res.stepMetrics[0].p90Tries).toBe(22);

    // Step 2 fallback probability = 0.25 -> E[N] = 4, P90 = 9
    expect(res.stepMetrics[1].probabilitySource).toBe('fallback');
    expect(res.stepMetrics[1].expectedTries).toBe(4);
    expect(res.stepMetrics[1].p90Tries).toBe(9);

    // EV Cost = 5 (base) + 10*15 (step1) + 4*2 (step2) = 163 Ex
    expect(res.evCostExalted).toBe(163);
    // True convolved P90 Budget is strictly tighter than naive sum of marginal P90s (5 + 22*15 + 9*2 = 353 Ex)
    expect(res.p90BudgetExalted).toBeLessThan(353);
    expect(res.p90BudgetExalted).toBeGreaterThan(330);
    // Net Profit = 326 - 163 = 163 Ex => ROI = 100%
    expect(res.netProfitExalted).toBe(163);
    expect(res.roiPercent).toBe(100);
  });

  it('multiplies base cost on Step 1 when consumesBaseOnFail is true and supports null prices + manual overrides', () => {
    const discardBp: ProfitBlueprint = {
      id: 'discard-base-bp',
      patch: '1.0.0',
      titleEn: 'Base Cycling Craft',
      titlePt: 'Craft Descarte de Base',
      tier: 'entry',
      baseItemEn: 'Daggerfoot Shoes',
      baseItemPt: 'Sapatos Ponta de Adaga',
      minIlvl: 82,
      baseCostExaltedFallback: 10,
      targetModsEn: ['35% MS'],
      tradeQueryUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard',
      steps: [
        {
          order: 1,
          action: 'Transmute + Augment',
          currencyId: 'curr-exalted-orb', // 1 Ex
          currencyQtyPerTry: 1,
          consumesBaseOnFail: true,
          fallbackHitChance: 0.25, // E[N] = 4, P90 = 9
          instructionPt: 'Descartar se falhar',
          stopConditionPt: 'Descartar',
        },
      ],
    };

    // Missing price dataset -> graceful null profit/ROI
    const noPrice = calculateBlueprintProfit({
      blueprint: discardBp,
      economy: mockEconomy,
      crafting: null,
      leagueProfitPrices: null,
    });

    // EV = 4 * 10 (base) + 4 * 1 (curr) = 44 Ex
    // P90 = 9 * 10 (base) + 9 * 1 (curr) = 99 Ex
    expect(noPrice.evCostExalted).toBe(44);
    expect(noPrice.p90BudgetExalted).toBe(99);
    expect(noPrice.sellPriceExalted).toBeNull();
    expect(noPrice.netProfitExalted).toBeNull();
    expect(noPrice.roiPercent).toBeNull();

    // With manual sell price override = 88 Ex -> Net Profit = 44 Ex, ROI = 100%
    const withOverride = calculateBlueprintProfit({
      blueprint: discardBp,
      economy: mockEconomy,
      crafting: null,
      leagueProfitPrices: null,
      manualSellPriceOverrideExalted: 88,
    });
    expect(withOverride.isManualPriceOverride).toBe(true);
    expect(withOverride.priceSourceKind).toBe('manual_override');
    expect(withOverride.netProfitExalted).toBe(44);
    expect(withOverride.roiPercent).toBe(100);
  });

  it('supports targetMaxTier, pipe-separated targetModLabelContains, resetsToStep1OnFail, and priceSourceKind', () => {
    const multiVariantCrafting: CraftingDataset = {
      ...mockCrafting,
      modGroups: [
        {
          id: 'm-light',
          modGroup: 'IncreaseSocketedGemLevel',
          slot: 'prefix',
          labelEn: '+# to Level of all Lightning Spell Skills',
          labelPt: '+# Raio',
          tags: ['Caster'],
          applicableClasses: ['wand'],
          spawnTags: ['wand'],
          tiers: [
            { tier: 1, nameEn: 'T1', namePt: 'T1', minIlvl: 75, weight: 100, statEn: '+4', statPt: '+4' },
            { tier: 2, nameEn: 'T2', namePt: 'T2', minIlvl: 55, weight: 400, statEn: '+3', statPt: '+3' },
          ],
        },
        {
          id: 'm-fire',
          modGroup: 'IncreaseSocketedGemLevel',
          slot: 'prefix',
          labelEn: '+# to Level of all Fire Spell Skills',
          labelPt: '+# Fogo',
          tags: ['Caster'],
          applicableClasses: ['wand'],
          spawnTags: ['wand'],
          tiers: [
            { tier: 1, nameEn: 'T1', namePt: 'T1', minIlvl: 75, weight: 100, statEn: '+4', statPt: '+4' },
            { tier: 2, nameEn: 'T2', namePt: 'T2', minIlvl: 55, weight: 400, statEn: '+3', statPt: '+3' },
          ],
        },
        {
          id: 'm-filler',
          modGroup: 'Filler',
          slot: 'prefix',
          labelEn: 'Filler',
          labelPt: 'Filler',
          tags: ['Caster'],
          applicableClasses: ['wand'],
          spawnTags: ['wand'],
          tiers: [
            { tier: 1, nameEn: 'T1', namePt: 'T1', minIlvl: 1, weight: 1000, statEn: 'x', statPt: 'x' },
          ],
        },
      ],
    };

    const bp: ProfitBlueprint = {
      id: 'wand-cascade',
      patch: '1.0.0',
      titleEn: 'Wand Cascade Test',
      titlePt: 'Teste Cascata',
      tier: 'intermediate',
      itemClassId: 'wand',
      baseId: 'b-attuned-wand',
      baseItemEn: 'Attuned Wand',
      baseItemPt: 'Varinha Ajustada',
      minIlvl: 80,
      baseCostExaltedFallback: 10,
      targetModsEn: ['+4 Lightning or Fire'],
      tradeQueryUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard',
      steps: [
        {
          order: 1,
          action: 'Roll T1 +4 Lightning/Fire',
          currencyId: 'curr-exalted-orb', // 1 Ex
          currencyQtyPerTry: 0,
          consumesBaseOnFail: true,
          targetModGroup: 'IncreaseSocketedGemLevel',
          targetModLabelContains: 'Lightning Spell Skills|Fire Spell Skills',
          targetMaxTier: 1, // 100 + 100 = 200 out of (500 + 500 + 1000 = 2000) => 0.10 (E[N]=10)
          fallbackHitChance: 0.05,
          instructionPt: 'P1',
          stopConditionPt: 'S1',
        },
        {
          order: 2,
          action: 'Regal (resets on fail)',
          currencyId: 'curr-chaos-orb', // 15 Ex
          currencyQtyPerTry: 1,
          resetsToStep1OnFail: true,
          fallbackHitChance: 0.5, // E[N]=2, P90=4 -> multiplies Step 1 base+curr cost by 2 (EV) / 4 (P90)
          instructionPt: 'P2',
          stopConditionPt: 'S2',
        },
      ],
    };

    const seedPrices: LeagueProfitPricesDataset = {
      league: 'Conquerors of Wraeclast',
      leagueSlug: 'conquerors-of-wraeclast',
      updatedAt: '2026-12-19T10:00:00.000Z',
      prices: {
        'wand-cascade': {
          blueprintId: 'wand-cascade',
          sellPriceExalted: 500,
          sampleSize: 0,
          updatedAt: '2026-12-19T10:00:00.000Z',
        },
      },
    };

    const res = calculateBlueprintProfit({
      blueprint: bp,
      economy: mockEconomy,
      crafting: multiVariantCrafting,
      leagueProfitPrices: seedPrices,
    });

    // Dynamic T1-only multi-variant probability: 200 / 2000 = 0.10
    expect(res.stepMetrics[0].probabilitySource).toBe('dynamic_weight');
    expect(res.stepMetrics[0].hitChance).toBeCloseTo(0.1, 4);
    expect(res.stepMetrics[0].targetWeightUsed).toBe(200);
    expect(res.stepMetrics[0].poolWeightUsed).toBe(2000);
    expect(res.stepMetrics[0].matchedTierSummary).toContain('2 mod variants');

    // Step 1 single cycle EV = 10 * 10 Ex = 100 Ex; cascaded by Step 2 E[N]=2 => 200 Ex + Step 2 (2 * 15 Ex = 30 Ex) = 230 Ex
    expect(res.evCostExalted).toBe(230);
    // sampleSize === 0 => classified honestly as estimated_baseline
    expect(res.priceSourceKind).toBe('estimated_baseline');
  });

  it('computes P50 median, 3:1 Reforge base savings, and exact single-run profit probability', () => {
    expect(computeP50Tries(0.5)).toBe(1);
    // p = 0.25 => ceil(ln(0.5)/ln(0.75)) = ceil(2.409) = 3
    expect(computeP50Tries(0.25)).toBe(3);

    // 3:1 Reforge recovers 1/3 of failed bases: N=4 => 1 + (2/3)*3 = 3 bases (instead of 4)
    expect(computeNetBasesNeeded(1, true)).toBe(1);
    expect(computeNetBasesNeeded(4, true)).toBeCloseTo(3, 5);
    expect(computeNetBasesNeeded(4, false)).toBe(4);

    // Single-step exact probability check: p=0.25, cost/try=10 Ex, sell=35 Ex -> profitable on N<=3 tries
    // P(N <= 3) = 1 - (0.75)^3 = 57.8125% => 57.8%
    const bp: ProfitBlueprint = {
      id: 'exact-prob-test',
      patch: '1.0.0',
      titleEn: 'Exact Prob',
      titlePt: 'Prob Exata',
      tier: 'entry',
      baseItemEn: 'Heavy Belt',
      baseItemPt: 'Cinto Pesado',
      minIlvl: 80,
      baseCostExaltedFallback: 10,
      targetModsEn: ['Life'],
      tradeQueryUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard',
      steps: [
        {
          order: 1,
          action: 'Roll',
          currencyId: 'curr-exalted-orb',
          currencyQtyPerTry: 0,
          consumesBaseOnFail: true,
          reforgeThreeToOne: false,
          fallbackHitChance: 0.25,
          instructionPt: 'P1',
          stopConditionPt: 'S1',
        },
      ],
    };

    const res = calculateBlueprintProfit({
      blueprint: bp,
      economy: mockEconomy,
      crafting: null,
      manualSellPriceOverrideExalted: 35,
    });
    expect(res.p50CostExalted).toBe(30); // 3 * 10 Ex
    expect(res.evCostExalted).toBe(40); // 4 * 10 Ex
    expect(res.p90BudgetExalted).toBe(90); // 9 * 10 Ex
    expect(res.profitProbabilityPercent).toBeCloseTo(57.8, 1);

    // With 3:1 Reforge enabled, EV drops from 40 Ex -> 30 Ex (1 + 2/3*3 = 3 bases)
    const reforgeBp: ProfitBlueprint = {
      ...bp,
      steps: [{ ...bp.steps[0], reforgeThreeToOne: true }],
    };
    const reforgeRes = calculateBlueprintProfit({
      blueprint: reforgeBp,
      economy: mockEconomy,
      crafting: null,
      manualSellPriceOverrideExalted: 35,
    });
    expect(reforgeRes.usesReforgeRecycling).toBe(true);
    expect(reforgeRes.evCostExalted).toBe(30);
    expect(reforgeRes.profitProbabilityPercent!).toBeGreaterThan(res.profitProbabilityPercent!);

    // Manual Base Cost Override overrides fallback cleanly and exposes EV breakdown
    const baseOverrideRes = calculateBlueprintProfit({
      blueprint: bp,
      economy: mockEconomy,
      crafting: null,
      manualBaseCostOverrideExalted: 20,
      manualSellPriceOverrideExalted: 100,
    });
    expect(baseOverrideRes.isManualBaseOverride).toBe(true);
    expect(baseOverrideRes.baseCostExalted).toBe(20);
    expect(baseOverrideRes.evBaseComponentExalted).toBe(80);
    expect(baseOverrideRes.evStepsComponentExalted).toBe(0);
    expect(baseOverrideRes.evCostExalted).toBe(80);
  });

  it('handles paired extraCurrencies, salvage recovery credit, rollsPerTry, and low-p tail without maxK=400 truncation', () => {
    // 1. Low-p craft (p = 0.0028, cost/try = 10 Ex): exact P(N * 10 < 5000) = 1 - (1 - 0.0028)^499 = 75.3%
    // With the old maxK=400 cap, 32% of mass was dumped at one tail point, distorting P90 & Win Chance!
    const lowPBp: ProfitBlueprint = {
      id: 'low-p-tail-test',
      patch: '1.0.0',
      titleEn: 'Low-P Tail',
      titlePt: 'Cauda Baixa',
      tier: 'high-end',
      baseItemEn: 'Rattling Sceptre',
      baseItemPt: 'Cetro Chocalhante',
      minIlvl: 82,
      baseCostExaltedFallback: 10,
      targetModsEn: ['+4 Minion'],
      tradeQueryUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard',
      steps: [
        {
          order: 1,
          action: 'Roll Low-P',
          currencyId: 'curr-exalted-orb',
          currencyQtyPerTry: 0,
          consumesBaseOnFail: true,
          fallbackHitChance: 0.0028,
          instructionPt: 'P1',
          stopConditionPt: 'S1',
        },
      ],
    };
    const lowPRes = calculateBlueprintProfit({
      blueprint: lowPBp,
      economy: mockEconomy,
      crafting: null,
      manualSellPriceOverrideExalted: 5000,
    });
    const exactWinPct = (1 - Math.pow(1 - 0.0028, 499)) * 100;
    const exactP90 = Math.ceil(Math.log(0.1) / Math.log(1 - 0.0028)) * 10;
    expect(lowPRes.profitProbabilityPercent!).toBeCloseTo(exactWinPct, 0);
    expect(Math.abs(lowPRes.p90BudgetExalted - exactP90) / exactP90).toBeLessThan(0.02);

    // 2. Paired currencies (Omen of Whittling 800 Ex + Chaos Orb 15 Ex = 815 Ex/try) + Cascade with Salvage Credit
    const pairedBp: ProfitBlueprint = {
      id: 'paired-salvage-test',
      patch: '1.0.0',
      titleEn: 'Paired & Salvage',
      titlePt: 'Pareado & Salvage',
      tier: 'high-end',
      itemClassId: 'wand',
      baseId: 'b-attuned-wand',
      baseItemEn: 'Attuned Wand',
      baseItemPt: 'Varinha Ajustada',
      minIlvl: 81,
      baseCostExaltedFallback: 100,
      targetModsEn: ['+4 Spell'],
      tradeQueryUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard',
      steps: [
        {
          order: 1,
          action: 'Deterministic Essence',
          currencyId: 'curr-exalted-orb', // 1 Ex * 10 = 10 Ex
          currencyQtyPerTry: 10,
          consumesBaseOnFail: false,
          fallbackHitChance: 1.0,
          instructionPt: 'P1',
          stopConditionPt: 'S1',
        },
        {
          order: 2,
          action: 'Non-Retryable Slam w/ 50% Salvage',
          currencyId: 'curr-chaos-orb', // 15 Ex
          currencyQtyPerTry: 1,
          extraCurrencies: [{ currencyId: 'curr-exalted-orb', qtyPerTry: 5 }], // +5 Ex -> 20 Ex/try
          resetsToStep1OnFail: true,
          salvageRecoveryRate: 0.5, // Recovers 50% of 110 Ex = 55 Ex on each failed cycle
          fallbackHitChance: 0.5, // E[N] = 2 cycles (1 fail + 1 success)
          instructionPt: 'P2',
          stopConditionPt: 'S2',
        },
        {
          order: 3,
          action: 'Whittling Polish',
          currencyId: 'omen-whittling', // 800 Ex
          currencyQtyPerTry: 1,
          extraCurrencies: [{ currencyId: 'curr-chaos-orb', qtyPerTry: 1 }], // +15 Ex -> 815 Ex/try
          fallbackHitChance: 1.0,
          instructionPt: 'P3',
          stopConditionPt: 'S3',
        },
      ],
    };

    const pairedRes = calculateBlueprintProfit({
      blueprint: pairedBp,
      economy: mockEconomy,
      crafting: mockCrafting,
    });
    expect(pairedRes.stepMetrics[1].costPerTryExalted).toBe(20);
    expect(pairedRes.stepMetrics[2].costPerTryExalted).toBe(815);
    expect(pairedRes.stepMetrics[2].currencyBreakdown).toHaveLength(2);
    // Exact EV: 2*(100 base + 10 S1 + 20 S2) - 1*(55 salvage) + 815 S3 = 260 - 55 + 815 = 1020 Ex
    expect(pairedRes.evBaseComponentExalted).toBe(200);
    expect(pairedRes.evStepsComponentExalted).toBe(875);
    expect(pairedRes.evSalvageCreditExalted).toBe(55);
    expect(pairedRes.evCostExalted).toBe(1020);
    expect(
      Number(
        (
          pairedRes.evBaseComponentExalted +
          pairedRes.evStepsComponentExalted -
          pairedRes.evSalvageCreditExalted
        ).toFixed(2)
      )
    ).toBe(pairedRes.evCostExalted);

    // 3. Multi-roll rollsPerTry > 1 applies 1 - (1 - p)^q
    const multiRollBp: ProfitBlueprint = {
      ...pairedBp,
      id: 'multi-roll-test',
      steps: [
        {
          order: 1,
          action: 'Triple Slam',
          currencyId: 'curr-exalted-orb',
          currencyQtyPerTry: 3,
          rollsPerTry: 3,
          targetModGroup: 'GlobalSpellGemsLevel', // single-roll p = 0.10 -> 3 rolls = 1 - 0.9^3 = 0.271
          fallbackHitChance: 0.1,
          instructionPt: 'P1',
          stopConditionPt: 'S1',
        },
      ],
    };
    const multiRes = calculateBlueprintProfit({
      blueprint: multiRollBp,
      economy: mockEconomy,
      crafting: mockCrafting,
    });
    expect(multiRes.stepMetrics[0].hitChance).toBeCloseTo(1 - Math.pow(0.9, 3), 5);
  });

  it('compares multiple crafting routes + Buy Direct automatically and opens on the mathematically optimal route', () => {
    const multiRouteBp: ProfitBlueprint = {
      id: 'multi-route-test',
      patch: '1.0.0',
      titleEn: 'Multi-Route Boots',
      titlePt: 'Botas Multi-Rota',
      tier: 'entry',
      baseItemEn: 'Drakeskin Boots',
      baseItemPt: 'Botas',
      minIlvl: 82,
      baseCostExaltedFallback: 2,
      targetModsEn: ['35% MS', 'Life', 'Res'],
      tradeQueryUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard',
      steps: [],
      routes: [
        {
          id: 'white-base',
          kind: 'white-base',
          labelEn: 'White Base (3:1 Reforge)',
          labelPt: 'Base Branca',
          entryRarity: 'normal',
          baseCostExaltedFallback: 10,
          steps: [
            {
              order: 1,
              action: 'Transmute + Augment',
              currencyId: 'curr-exalted-orb',
              currencyQtyPerTry: 1,
              consumesBaseOnFail: true,
              reforgeThreeToOne: false,
              fallbackHitChance: 0.05, // E[N] = 20 -> 20 * 11 = 220 Ex
              instructionPt: 'P1',
              stopConditionPt: 'S1',
            },
          ],
        },
        {
          id: 'magic-essence',
          kind: 'magic-essence',
          labelEn: 'Magic Base + Essence',
          labelPt: 'Base Mágica + Essência',
          entryRarity: 'magic',
          baseCostExaltedFallback: 80,
          steps: [
            {
              order: 1,
              action: 'Apply Essence',
              currencyId: 'curr-exalted-orb',
              currencyQtyPerTry: 10,
              consumesBaseOnFail: false,
              fallbackHitChance: 1.0, // 80 + 10 = 90 Ex (BEST!)
              instructionPt: 'P1',
              stopConditionPt: 'S1',
            },
          ],
        },
      ],
    };

    // Case 1: Live sell = 250 Ex -> Magic + Essence (90 Ex) beats White Base (220 Ex) AND beats Buy Direct (250 Ex)
    const craftOptimal = calculateBlueprintProfit({
      blueprint: multiRouteBp,
      economy: mockEconomy,
      crafting: null,
      manualSellPriceOverrideExalted: 250,
    });
    expect(craftOptimal.activeRouteId).toBe('magic-essence');
    expect(craftOptimal.optimalRouteKind).toBe('magic-essence');
    expect(craftOptimal.buyDirectBeatsCrafting).toBe(false);
    expect(craftOptimal.evCostExalted).toBe(90);
    expect(craftOptimal.evaluatedRoutes).toHaveLength(3); // white-base, magic-essence, buy-direct

    // Case 2: Live Buy Direct ask drops to 60 Ex -> flags Buy Direct as optimal!
    const buyOptimal = calculateBlueprintProfit({
      blueprint: multiRouteBp,
      economy: mockEconomy,
      crafting: null,
      manualSellPriceOverrideExalted: 54,
      liveBuyDirectAskExalted: 60,
    });
    expect(buyOptimal.buyDirectBeatsCrafting).toBe(true);
    expect(buyOptimal.optimalRouteKind).toBe('buy-direct');
    // Still exposes best crafting route steps so user can see why crafting loses (90 Ex vs 60 Ex)
    expect(buyOptimal.activeRouteId).toBe('magic-essence');

    // Case 3: User can explicitly inspect the alternative White Base route
    const inspectedAlt = calculateBlueprintProfit({
      blueprint: multiRouteBp,
      economy: mockEconomy,
      crafting: null,
      manualSellPriceOverrideExalted: 250,
      selectedRouteId: 'white-base',
    });
    expect(inspectedAlt.activeRouteId).toBe('white-base');
    expect(inspectedAlt.evCostExalted).toBe(220);
    expect(inspectedAlt.optimalRouteKind).toBe('magic-essence');
  });

  it('prevents unverified fallback Magic bases from fabricating astronomical ROI over verified routes (Massive Mitts guardrail)', () => {
    const bp: ProfitBlueprint = {
      id: 'gloves-guardrail-test',
      patch: '1.0.0',
      titleEn: 'Magic +2 Melee Gauntlets',
      titlePt: 'Luvas +2 Melee',
      tier: 'entry',
      baseItemEn: 'Massive Mitts',
      baseItemPt: 'Luvas Maciças',
      minIlvl: 75,
      baseCostExaltedFallback: 28,
      targetModsEn: ['+2 Melee Skills', 'Life', 'Res'],
      tradeQueryUrl: 'https://www.pathofexile.com/trade2/search/poe2/Standard',
      steps: [],
      routes: [
        {
          id: 'magic-essence',
          kind: 'magic-essence',
          labelEn: 'Magic Base + Essence',
          labelPt: 'Base Mágica + Essência',
          entryRarity: 'magic',
          baseCostExaltedFallback: 28, // Stale fallback (real market is ~2500 Ex!)
          steps: [
            {
              order: 1,
              action: 'Essence',
              currencyId: 'curr-exalted-orb',
              currencyQtyPerTry: 10,
              consumesBaseOnFail: false,
              fallbackHitChance: 1.0,
              instructionPt: 'P1',
              stopConditionPt: 'S1',
            },
          ],
        },
        {
          id: 'white-base',
          kind: 'white-base',
          labelEn: 'White Base (3:1 Reforge)',
          labelPt: 'Base Branca (Reforja 3:1)',
          entryRarity: 'normal',
          baseCostExaltedFallback: 2,
          steps: [
            {
              order: 1,
              action: 'Roll White Base',
              currencyId: 'curr-exalted-orb',
              currencyQtyPerTry: 1,
              consumesBaseOnFail: true,
              fallbackHitChance: 0.01,
              instructionPt: 'P1',
              stopConditionPt: 'S1',
            },
          ],
        },
      ],
    };

    // Live sell = 5744 Ex (18.1 Div), but NO synced Magic base price yet -> must NOT crown unverified 28 Ex Magic Base!
    const unsyncedBases: LeagueProfitPricesDataset = {
      league: 'Conquerors of Wraeclast',
      leagueSlug: 'conquerors-of-wraeclast',
      updatedAt: '2026-12-20T05:00:00.000Z',
      prices: {
        'gloves-guardrail-test': {
          blueprintId: 'gloves-guardrail-test',
          sellPriceExalted: 5744,
          medianSellExalted: 6382,
          sampleSize: 10,
          updatedAt: '2026-12-20T05:00:00.000Z',
        },
      },
    };

    const guarded = calculateBlueprintProfit({
      blueprint: bp,
      economy: mockEconomy,
      crafting: null,
      leagueProfitPrices: unsyncedBases,
    });
    expect(guarded.optimalRouteKind).toBe('white-base');
    expect(guarded.hasUnverifiedBaseWarning).toBe(false);

    // If user manually clicks the unverified Magic Base tab, warning flag is raised
    const inspectingMagic = calculateBlueprintProfit({
      blueprint: bp,
      economy: mockEconomy,
      crafting: null,
      leagueProfitPrices: unsyncedBases,
      selectedRouteId: 'magic-essence',
    });
    expect(inspectingMagic.hasUnverifiedBaseWarning).toBe(true);

    // Once real Magic base price (2500 Ex) IS synced, warning clears and real cost (~2510 Ex) is used
    const syncedWithBases: LeagueProfitPricesDataset = {
      ...unsyncedBases,
      prices: {
        'gloves-guardrail-test': {
          ...unsyncedBases.prices['gloves-guardrail-test'],
          routeBasePricesExalted: {
            'magic-essence': 2500,
            'white-base': 1,
          },
        },
      },
    };
    const verified = calculateBlueprintProfit({
      blueprint: bp,
      economy: mockEconomy,
      crafting: null,
      leagueProfitPrices: syncedWithBases,
      selectedRouteId: 'magic-essence',
    });
    expect(verified.hasUnverifiedBaseWarning).toBe(false);
    expect(verified.baseCostExalted).toBe(2500);
    expect(verified.evCostExalted).toBe(2510);
  });
});
