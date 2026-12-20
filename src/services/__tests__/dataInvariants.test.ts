import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  LeagueProfitPricesDataset,
  ProfitBlueprint,
} from '../../features/profit/types';
import type {
  CraftingDataset,
  DictionaryDataset,
  LeagueEconomyData,
  MetaData,
} from '../../types/poe2';
import {
  POE2_ESSENCE_RULES,
  normalizePoE2TradeLeagueName,
} from '../crafting/essenceRules';
import { getAvailableModsForClass } from '../crafting/oddsCalculator';
import {
  calculateBlueprintProfit,
  resolveDynamicStepProbability,
} from '../profit/profitCalculator';
import { buildPoE2Trade2QueryPayload } from '../trade/tradeUrl';

const DATA_DIR = path.resolve(process.cwd(), 'public/data');

const meta = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'meta.json'), 'utf8')) as MetaData;
const dictionary = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, 'dictionary-pt-en.json'), 'utf8')
) as DictionaryDataset;
const crafting = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, 'crafting-mods.json'), 'utf8')
) as CraftingDataset;
const blueprints = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, 'profit-blueprints.json'), 'utf8')
) as ProfitBlueprint[];

const primaryLeagueSlug = meta.availableLeagues[0]?.slug ?? 'conquerors-of-wraeclast';
const economy = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, 'economy', `${primaryLeagueSlug}.json`), 'utf8')
) as LeagueEconomyData;
const profitPrices = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, 'profit-prices', `${primaryLeagueSlug}.json`), 'utf8')
) as LeagueProfitPricesDataset;

const POE1_FORBIDDEN_TERMS = [
  'Orb of Alteration',
  'Orb of Scouring',
  'Orb of Fusing',
  'Chromatic Orb',
  "Cartographer's Chisel",
  'Blessed Orb',
];

const BASIC_VENDOR_ORBS = new Set([
  'orb-of-transmutation',
  'curr-orb-of-transmutation',
  'orb-of-augmentation',
  'curr-orb-of-augmentation',
]);

describe('Universal PoE 2 Dataset Invariants (All Classes, Bases, Mods & Blueprints)', () => {
  it('contains zero [DNT-UNUSED] placeholders and zero PoE 1 contamination across datasets', () => {
    for (const cls of crafting.itemClasses) {
      for (const base of cls.bases) {
        expect(base.en, `Placeholder base found in ${cls.id}`).not.toMatch(/\[dnt|unused/i);
      }
    }

    const blueprintsRaw = JSON.stringify(blueprints);
    const economyRaw = JSON.stringify(economy);
    for (const term of POE1_FORBIDDEN_TERMS) {
      expect(blueprintsRaw).not.toContain(term);
      expect(economyRaw).not.toContain(term);
    }

    for (const bp of blueprints) {
      expect(bp.tradeQueryUrl).toContain('pathofexile.com/trade2/search/poe2/');
      expect(bp.tradeQueryUrl).not.toMatch(/pathofexile\.com\/trade\/search\//);
    }
  });

  it('enforces spawnTags, blockedTags, tier uniqueness, and local defense coherence on ALL 1,000+ bases', () => {
    const armourClasses = new Set([
      'body_armour',
      'helmet',
      'gloves',
      'boots',
      'focus',
      'buckler',
      'tower_shield',
      'crest_shield',
      'targe',
    ]);

    let checkedBases = 0;
    const violations: string[] = [];

    for (const cls of crafting.itemClasses) {
      for (const base of cls.bases) {
        checkedBases++;
        const tags = base.tags ?? [];
        const tagSet = new Set(tags);
        const mods = getAvailableModsForClass(crafting.modGroups, cls.id, 84, undefined, tags);

        for (const m of mods) {
          // 1. No blocked tag may ever appear on this base
          for (const bt of m.group.blockedTags ?? []) {
            if (tagSet.has(bt)) {
              violations.push(
                `Blocked tag "${bt}" leaked mod "${m.group.labelEn}" onto ${cls.id}:${base.en}`
              );
            }
          }

          // 2. If spawnTags exist and base has tags, at least one spawnTag must match
          if (m.group.spawnTags && m.group.spawnTags.length > 0 && tagSet.size > 0) {
            if (!m.group.spawnTags.some((t) => tagSet.has(t))) {
              violations.push(
                `Unmatched spawnTags on "${m.group.labelEn}" for ${cls.id}:${base.en}`
              );
            }
          }

          // 3. No duplicate tiers, no tier explosion, all weights > 0
          if (m.availableTiers.length > 15) {
            violations.push(
              `Suspicious tier explosion (${m.availableTiers.length}) for "${m.group.labelEn}" on ${base.en}`
            );
          }

          const seenTierKeys = new Set<string>();
          for (const t of m.availableTiers) {
            if (t.weight <= 0 || t.minIlvl < 1) {
              violations.push(`Invalid tier weight/ilvl on ${base.en}: ${m.group.labelEn}`);
            }
            const k = `${t.minIlvl}:${t.statEn}`;
            if (seenTierKeys.has(k)) {
              violations.push(`Duplicate tier "${k}" on ${base.en}`);
            }
            seenTierKeys.add(k);
          }

          // 4. Local defense coherence on typed armour/shield/focus bases
          if (
            armourClasses.has(cls.id) &&
            (m.group.modGroup === 'DefencesPercent' || m.group.modGroup === 'BaseLocalDefences')
          ) {
            const lbl = m.group.labelEn.toLowerCase();
            const hasInt =
              tagSet.has('int_armour') ||
              tagSet.has('str_int_armour') ||
              tagSet.has('dex_int_armour') ||
              tagSet.has('str_dex_int_armour') ||
              tagSet.has('focus');
            const hasStr =
              tagSet.has('str_armour') ||
              tagSet.has('str_dex_armour') ||
              tagSet.has('str_int_armour') ||
              tagSet.has('str_dex_int_armour');
            const hasDex =
              tagSet.has('dex_armour') ||
              tagSet.has('str_dex_armour') ||
              tagSet.has('dex_int_armour') ||
              tagSet.has('str_dex_int_armour');

            if (hasInt || hasStr || hasDex) {
              if (lbl.includes('energy shield') && !hasInt) {
                violations.push(
                  `Local ES mod "${m.group.labelEn}" leaked onto non-INT base ${base.en} (${tags.join(',')})`
                );
              }
              if (lbl.includes('armour') && !hasStr) {
                violations.push(
                  `Local Armour mod "${m.group.labelEn}" leaked onto non-STR base ${base.en} (${tags.join(',')})`
                );
              }
              if (lbl.includes('evasion') && !hasDex) {
                violations.push(
                  `Local Evasion mod "${m.group.labelEn}" leaked onto non-DEX base ${base.en} (${tags.join(',')})`
                );
              }
            }
          }
        }
      }
    }

    expect(checkedBases).toBeGreaterThan(900);
    expect(violations).toEqual([]);
  });

  it('validates 100% of profit blueprints against real bases, dynamic mod pools, skill caps, defense tags, and live economy currencies', () => {
    expect(blueprints.length).toBeGreaterThanOrEqual(20);

    const seenIds = new Set<string>();
    const economyIds = new Set(economy.items.map((i) => i.id.toLowerCase()));
    const armourDefenseClasses = new Set([
      'body_armour',
      'helmet',
      'gloves',
      'boots',
      'focus',
      'tower_shield',
      'crest_shield',
      'buckler',
      'targe',
    ]);

    const evByTier: Record<'entry' | 'intermediate' | 'high-end', number[]> = {
      entry: [],
      intermediate: [],
      'high-end': [],
    };

    for (const bp of blueprints) {
      expect(seenIds.has(bp.id), `Duplicate blueprint id "${bp.id}"`).toBe(false);
      seenIds.add(bp.id);

      // Patch alignment
      expect(bp.patch, `Blueprint "${bp.id}" patch mismatch`).toBe(crafting.patch);

      // Base exists in crafting-mods.json
      const cls = crafting.itemClasses.find((c) => c.id === bp.itemClassId);
      expect(cls, `Missing itemClassId "${bp.itemClassId}" on blueprint "${bp.id}"`).toBeDefined();
      const base = cls!.bases.find(
        (b) => b.id === bp.baseId && b.en.toLowerCase() === bp.baseItemEn.toLowerCase()
      );
      expect(
        base,
        `Base "${bp.baseItemEn}" (${bp.baseId}) not found in class "${bp.itemClassId}" for blueprint "${bp.id}"`
      ).toBeDefined();

      const baseMods = getAvailableModsForClass(
        crafting.modGroups,
        cls!.id,
        bp.minIlvl,
        undefined,
        base!.tags
      );

      const checkCurrencyId = (rawCid: string, label: string, stepOrder?: number) => {
        const cid = rawCid.toLowerCase();
        const isKnownCurrency =
          BASIC_VENDOR_ORBS.has(cid) ||
          economyIds.has(cid) ||
          economyIds.has(`curr-${cid}`);
        expect(
          isKnownCurrency,
          `Unknown ${label} "${rawCid}" on blueprint "${bp.id}"${stepOrder ? ` step ${stepOrder}` : ''}`
        ).toBe(true);
      };

      // Every step with targetModGroup MUST resolve dynamically (never silently fallback)
      for (const step of bp.steps) {
        expect(step.salvageKind, `Missing salvageKind on ${bp.id} step ${step.order}`).toBeDefined();
        expect(
          step.salvageNoteEn || step.salvageNotePt,
          `Missing salvage note on ${bp.id} step ${step.order}`
        ).toBeTruthy();

        checkCurrencyId(step.currencyId, 'currencyId', step.order);
        for (const extra of step.extraCurrencies ?? []) {
          checkCurrencyId(extra.currencyId, 'extraCurrency', step.order);
        }

        if (step.targetModGroup) {
          const resolved = resolveDynamicStepProbability(bp, step, crafting);
          expect(
            resolved.source,
            `Blueprint "${bp.id}" step ${step.order} targetModGroup="${step.targetModGroup}" fell back to static estimate!`
          ).toBe('dynamic_weight');
        }
      }

      // Universal semantic local defense check for armour/shield/focus blueprints
      if (armourDefenseClasses.has(cls!.id)) {
        const claimsText = `${bp.titleEn} ${bp.targetModsEn.join(' ')}`;
        const localDefenceLabels = baseMods
          .filter(
            (m) => m.group.modGroup === 'DefencesPercent' || m.group.modGroup === 'BaseLocalDefences'
          )
          .map((m) => m.group.labelEn.toLowerCase());

        if (/\benergy shield\b/i.test(claimsText)) {
          expect(
            localDefenceLabels.some((l) => l.includes('energy shield')),
            `Blueprint "${bp.id}" mentions Energy Shield, but base "${bp.baseItemEn}" cannot roll local ES!`
          ).toBe(true);
        }
        if (/\barmour\b/i.test(claimsText)) {
          expect(
            localDefenceLabels.some((l) => l.includes('armour')),
            `Blueprint "${bp.id}" mentions Armour, but base "${bp.baseItemEn}" cannot roll local Armour!`
          ).toBe(true);
        }
        if (/\bevasion\b/i.test(claimsText)) {
          expect(
            localDefenceLabels.some((l) => l.includes('evasion')),
            `Blueprint "${bp.id}" mentions Evasion, but base "${bp.baseItemEn}" cannot roll local Evasion!`
          ).toBe(true);
        }
      }

      // Universal semantic "+N to Level of all ... Skills" cap check against live RePoE pool
      const skillModRegex = /\+(\d+)\s+(?:to Level of all\s+)?(?:(?:Lightning|Fire|Cold|Chaos|Physical)[/\w\s]*?)?(Spell|Minion|Melee|Projectile)\s+Skills/gi;
      const skillText = `${bp.titleEn} | ${bp.targetModsEn.join(' | ')}`;
      let m: RegExpExecArray | null;
      while ((m = skillModRegex.exec(skillText)) !== null) {
        const claimedPlus = Number(m[1]);
        const skillType = m[2].toLowerCase(); // spell | minion | melee | projectile
        const matchingGemMods = baseMods.filter(
          (bm) =>
            bm.group.modGroup === 'IncreaseSocketedGemLevel' &&
            bm.group.labelEn.toLowerCase().includes(`${skillType} skills`)
        );
        let maxActualPlus = 0;
        for (const gm of matchingGemMods) {
          for (const t of gm.availableTiers) {
            const numMatch = t.statEn.match(/\+(\d+)/);
            if (numMatch) {
              maxActualPlus = Math.max(maxActualPlus, Number(numMatch[1]));
            }
          }
        }
        expect(
          maxActualPlus,
          `Blueprint "${bp.id}" claims +${claimedPlus} ${skillType} Skills on "${bp.baseItemEn}" (ilvl ${bp.minIlvl}), but Patch ${crafting.patch} max on this base is +${maxActualPlus}!`
        ).toBeGreaterThanOrEqual(claimedPlus);
      }

      // Universal PoE 2 Essence mechanics & anti-collision invariant for magic-essence blueprints:
      // 1) The Step 1 Essence MUST be legally usable on this itemClassId in PoE 2
      // 2) The modGroup already bought on the Magic base MUST NOT collide with the Step 1 Essence modGroup
      if (bp.entryStrategy === 'magic-essence') {
        expect(
          bp.boughtMagicModGroup,
          `Magic+Essence blueprint "${bp.id}" must declare boughtMagicModGroup for collision validation`
        ).toBeTruthy();

        const step1 = bp.steps[0];
        const essenceId = step1?.currencyId?.toLowerCase() ?? '';
        const rule = POE2_ESSENCE_RULES[essenceId];
        expect(
          rule,
          `Undocumented Essence "${essenceId}" on blueprint "${bp.id}" — register in POE2_ESSENCE_RULES`
        ).toBeDefined();
        expect(
          rule.allowedClasses.includes(cls!.id),
          `Invalid PoE 2 mechanic on "${bp.id}": "${essenceId}" CANNOT be applied to class "${cls!.id}"!`
        ).toBe(true);
        expect(
          rule.modGroups.includes(bp.boughtMagicModGroup!),
          `Essence collision on "${bp.id}": Magic base modGroup "${bp.boughtMagicModGroup}" collides with Step 1 "${essenceId}" (${rule.modGroups.join(',')})!`
        ).toBe(false);
      }

      // Every route's Essence rules + dynamic targetModGroup MUST be valid
      for (const route of bp.routes ?? []) {
        if (route.kind === 'magic-essence') {
          const rEssenceId = route.steps[0]?.currencyId?.toLowerCase() ?? '';
          const rRule = POE2_ESSENCE_RULES[rEssenceId];
          expect(rRule, `Undocumented Essence "${rEssenceId}" on ${bp.id}:${route.id}`).toBeDefined();
          expect(
            rRule.allowedClasses.includes(cls!.id),
            `Invalid PoE 2 mechanic on ${bp.id}:${route.id}: "${rEssenceId}" cannot apply to "${cls!.id}"`
          ).toBe(true);
          if (route.boughtMagicModGroup) {
            expect(
              rRule.modGroups.includes(route.boughtMagicModGroup),
              `Essence collision on ${bp.id}:${route.id}`
            ).toBe(false);
          }
        }
        for (const rStep of route.steps) {
          checkCurrencyId(rStep.currencyId, `route:${route.id}.currencyId`);
          for (const ex of rStep.extraCurrencies ?? []) {
            checkCurrencyId(ex.currencyId, `route:${route.id}.extraCurrency`);
          }
          if (rStep.targetModGroup) {
            const resolved = resolveDynamicStepProbability(bp, rStep, crafting);
            expect(
              resolved.source,
              `Blueprint "${bp.id}" route "${route.id}" step ${rStep.order} targetModGroup="${rStep.targetModGroup}" fell back!`
            ).toBe('dynamic_weight');
          }
        }
      }

      // Universal Local vs Global PoE 2 Trade 2 stat ID checks on magicTradeFilter & rareTradeFilter
      const allFilterStatIds = [
        ...(bp.magicTradeFilter?.statGroups ?? []).flatMap((g) => g.filters.map((f) => f.id)),
        ...(bp.rareTradeFilter?.statGroups ?? []).flatMap((g) => g.filters.map((f) => f.id)),
      ];
      if (armourDefenseClasses.has(cls!.id)) {
        expect(
          allFilterStatIds,
          `Blueprint "${bp.id}" uses global Flat ES (stat_3489782002) instead of local Armour/Focus Flat ES (stat_4052037485)!`
        ).not.toContain('explicit.stat_3489782002');
      }
      if (
        cls!.id === 'bow' ||
        cls!.id === 'crossbow' ||
        cls!.id === 'spear' ||
        cls!.id === 'quarterstaff' ||
        cls!.id === 'two_hand_mace'
      ) {
        expect(
          allFilterStatIds,
          `Blueprint "${bp.id}" uses global Attack Speed (stat_681332047) instead of local Weapon Attack Speed (stat_210067635)!`
        ).not.toContain('explicit.stat_681332047');
      }
      if (cls!.id === 'jewel') {
        expect(allFilterStatIds).not.toContain('explicit.stat_4015621042');
        expect(allFilterStatIds).not.toContain('explicit.stat_3771516363');
      }

      // Mathematical invariants
      const metrics = calculateBlueprintProfit({
        blueprint: bp,
        economy,
        crafting,
        leagueProfitPrices: profitPrices,
      });

      for (const sm of metrics.stepMetrics) {
        expect(sm.hitChance).toBeGreaterThan(0);
        expect(sm.hitChance).toBeLessThanOrEqual(1);
        expect(sm.p50Tries).toBeLessThanOrEqual(sm.p90Tries);
      }
      expect(metrics.evCostExalted).toBeGreaterThan(0);
      expect(metrics.p50CostExalted).toBeLessThanOrEqual(metrics.p90BudgetExalted);
      expect(metrics.evCostExalted).toBeLessThanOrEqual(metrics.p90BudgetExalted + 0.01);
      // EV decomposition reconciles cleanly: Bases + Currencies - Salvage == Total EV Cost
      const reconciledEv = Number(
        (
          metrics.evBaseComponentExalted +
          metrics.evStepsComponentExalted -
          metrics.evSalvageCreditExalted
        ).toFixed(2)
      );
      expect(Math.abs(reconciledEv - metrics.evCostExalted)).toBeLessThanOrEqual(0.05);
      if (metrics.profitProbabilityPercent !== null) {
        expect(metrics.profitProbabilityPercent).toBeGreaterThanOrEqual(0);
        expect(metrics.profitProbabilityPercent).toBeLessThanOrEqual(100);
      }

      evByTier[bp.tier].push(metrics.evCostExalted);
    }

    // All three risk tiers must be populated, and tier median EV must increase monotonically
    // (using median rather than strict max<min avoids flaky CI failures when live league Omen prices swing)
    const median = (arr: number[]) => {
      const s = [...arr].sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)];
    };
    expect(evByTier.entry.length).toBeGreaterThan(0);
    expect(evByTier.intermediate.length).toBeGreaterThan(0);
    expect(evByTier['high-end'].length).toBeGreaterThan(0);
    expect(median(evByTier.entry)).toBeLessThan(median(evByTier.intermediate));
    expect(median(evByTier.intermediate)).toBeLessThan(median(evByTier['high-end']));
  });

  it('enforces PoE 2 Trade 2 query schema (type_filters.ilvl, uncorrupted, collapse, Hardcore league normalization)', () => {
    expect(normalizePoE2TradeLeagueName('HC Conquerors of Wraeclast')).toBe(
      'Hardcore Conquerors of Wraeclast'
    );
    expect(normalizePoE2TradeLeagueName('Conquerors of Wraeclast')).toBe(
      'Conquerors of Wraeclast'
    );

    const payload = buildPoE2Trade2QueryPayload({
      baseTypeEn: 'Tasalian Focus',
      rarity: 'magic',
      minIlvl: 82,
      statusOption: 'securable',
    }) as {
      query: {
        status: { option: string };
        filters: {
          type_filters?: { filters?: { ilvl?: { min: number }; rarity?: { option: string } } };
          misc_filters?: {
            filters?: {
              ilvl?: unknown;
              corrupted?: { option: string };
              mirrored?: { option: string };
            };
          };
          trade_filters?: { filters?: { collapse?: { option: string } } };
        };
      };
    };

    expect(payload.query.status.option).toBe('securable');
    expect(payload.query.filters.type_filters?.filters?.ilvl?.min).toBe(82);
    expect(payload.query.filters.misc_filters?.filters?.ilvl).toBeUndefined();
    expect(payload.query.filters.misc_filters?.filters?.corrupted?.option).toBe('false');
    expect(payload.query.filters.misc_filters?.filters?.mirrored?.option).toBe('false');
    expect(payload.query.filters.trade_filters?.filters?.collapse?.option).toBe('true');
  });

  it('enriches PoE 2 dictionary with clean descriptions, Orb of Chance flags, and drop sources', () => {
    const findEntry = (en: string, category?: string) =>
      dictionary.entries.find(
        (e) => e.en.toLowerCase() === en.toLowerCase() && (!category || e.category === category)
      );

    // 1. No raw MediaWiki/HTML markup leaked into user-facing text fields
    const dirtyEntries: string[] = [];
    for (const entry of dictionary.entries) {
      const combined = [
        entry.descriptionEn,
        entry.acquisitionEn,
        ...(entry.statsEn ?? []),
        entry.implicitEn,
      ]
        .filter(Boolean)
        .join(' ');
      if (/(\[\[|\]\]|hoverbox|<span|<div|\{\{)/i.test(combined)) {
        dirtyEntries.push(entry.en);
      }
    }
    expect(dirtyEntries).toEqual([]);

    // 2. Desecration collarbone currencies must be categorized as currency with real descriptions
    const altered = findEntry('Altered Collarbone', 'currency');
    expect(altered).toBeDefined();
    expect(altered!.descriptionEn).toBeTruthy();
    expect(altered!.descriptionEn!.toLowerCase()).not.toContain('path of exile 2 base item');

    // 3. Chanceable world-drop Uniques must link cleanly to their Normal Base Item
    const headhunter = findEntry('Headhunter', 'unique');
    expect(headhunter).toBeDefined();
    expect(headhunter!.chanceable).toBe(true);
    expect(headhunter!.baseTypeEn).toBe('Heavy Belt');
    expect(headhunter!.acquisitionEn).toContain('Orb of Chance');

    const astramentis = findEntry('Astramentis', 'unique');
    expect(astramentis).toBeDefined();
    expect(astramentis!.chanceable).toBe(true);
    expect(astramentis!.baseTypeEn).toBe('Stellar Amulet');

    // 4. Boss / pinnacle drop-only Uniques must NEVER be marked chanceable
    const ingenuity = findEntry('Ingenuity', 'unique');
    expect(ingenuity).toBeDefined();
    expect(ingenuity!.chanceable).toBe(false);
    expect(ingenuity!.acquisitionEn).toBeTruthy();

    const temporalis = findEntry('Temporalis', 'unique');
    expect(temporalis).toBeDefined();
    expect(temporalis!.chanceable).toBe(false);
    expect(temporalis!.acquisitionEn).toBeTruthy();

    // 5. Base items must carry real drop level / implicit context instead of generic stubs
    const heavyBelt = findEntry('Heavy Belt', 'base');
    expect(heavyBelt).toBeDefined();
    expect(heavyBelt!.descriptionEn).not.toBe('Path of Exile 2 Base Item.');
    expect(heavyBelt!.implicitEn).toBeTruthy();

    // 6. Substantial PoE 2 Wiki coverage across chanceable & drop-only uniques
    const chanceableCount = dictionary.entries.filter(
      (e) => e.category === 'unique' && e.chanceable === true
    ).length;
    const dropOnlyCount = dictionary.entries.filter(
      (e) => e.category === 'unique' && e.chanceable === false
    ).length;
    expect(chanceableCount).toBeGreaterThan(250);
    expect(dropOnlyCount).toBeGreaterThan(80);

    // 7. Zero legacy Patch 0.1 "Expert *" bases anywhere in dictionary or crafting-mods
    const legacyDictBases = dictionary.entries.filter(
      (e) => e.category === 'base' && /^Expert\s+/i.test(e.en)
    );
    expect(legacyDictBases).toEqual([]);
    const legacyCraftBases = crafting.itemClasses.flatMap((c) =>
      c.bases.filter((b) => /^Expert\s+/i.test(b.en))
    );
    expect(legacyCraftBases).toEqual([]);

    // 8. Exact Patch 1.0.0 Essence spelling + every POE2_ESSENCE_RULES modGroup exists in crafting-mods.json
    const bodySpecial = crafting.specialModifiers.find((m) => m.id === 'sim-ess-body');
    expect(bodySpecial?.en).toBe('Greater Essence of the Body');

    const allModGroupsLower = new Set(crafting.modGroups.map((m) => m.modGroup.toLowerCase()));
    for (const [essId, rule] of Object.entries(POE2_ESSENCE_RULES)) {
      for (const mg of rule.modGroups) {
        expect(
          allModGroupsLower.has(mg.toLowerCase()),
          `POE2_ESSENCE_RULES["${essId}"] references unknown modGroup "${mg}"!`
        ).toBe(true);
      }
    }

    // 9. Every blueprint route with resetsToStep1OnFail must either be Step 2+ or consume base on fail (no B1 1-step EV undercount)
    for (const bp of blueprints) {
      for (const route of bp.routes ?? []) {
        const s0 = route.steps[0];
        if (s0?.resetsToStep1OnFail && !s0.consumesBaseOnFail) {
          throw new Error(
            `Blueprint "${bp.id}" route "${route.id}" has 1-step resetsToStep1OnFail with consumesBaseOnFail=false!`
          );
        }
      }
    }

    // 10. Patch 1.0.0 Liquid Emotion instilling recipes + live Liquid Emotion economy prices
    const notablesWithAnoint = dictionary.entries.filter(
      (e) => e.category === 'notable' && Array.isArray(e.anointEmotionsEn) && e.anointEmotionsEn.length === 3
    ).length;
    expect(notablesWithAnoint).toBeGreaterThan(800);
    const liquidEcoItems = economy.items.filter((i) => /liquid /i.test(i.en));
    expect(liquidEcoItems.length).toBeGreaterThanOrEqual(10);
  });
});
