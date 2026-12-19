import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  LeagueProfitPricesDataset,
  ProfitBlueprint,
} from '../../features/profit/types';
import type { CraftingDataset, LeagueEconomyData, MetaData } from '../../types/poe2';
import { getAvailableModsForClass } from '../crafting/oddsCalculator';
import {
  calculateBlueprintProfit,
  resolveDynamicStepProbability,
} from '../profit/profitCalculator';

const DATA_DIR = path.resolve(process.cwd(), 'public/data');

const meta = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'meta.json'), 'utf8')) as MetaData;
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

/**
 * Maps PoE 2 Greater/Perfect Essences to the exact modGroup(s) they guarantee.
 * Used by the universal anti-collision invariant so no `magic-essence` blueprint can
 * ever apply an Essence onto a Magic base that already carries the same modGroup!
 */
const ESSENCE_MOD_GROUPS: Record<string, string[]> = {
  'essence-greater-enhancement': ['DefencesPercent'],
  'essence-perfect-enhancement': ['DefencesPercent'],
  'essence-greater-body': ['IncreasedLife'],
  'essence-greater-abrasion': ['PhysicalDamage'],
  'essence-perfect-abrasion': ['PhysicalDamage'],
  'essence-greater-haste': ['IncreasedAttackSpeed', 'IncreasedCastSpeed', 'MovementVelocity'],
  'essence-perfect-haste': ['IncreasedAttackSpeed', 'IncreasedCastSpeed', 'MovementVelocity'],
  'essence-greater-sorcery': ['WeaponCasterDamagePrefix', 'IncreasedMana'],
  'essence-perfect-sorcery': ['WeaponCasterDamagePrefix', 'IncreasedMana'],
};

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

      // Every step with targetModGroup MUST resolve dynamically (never silently fallback)
      for (const step of bp.steps) {
        expect(step.salvageKind, `Missing salvageKind on ${bp.id} step ${step.order}`).toBeDefined();
        expect(
          step.salvageNoteEn || step.salvageNotePt,
          `Missing salvage note on ${bp.id} step ${step.order}`
        ).toBeTruthy();

        const cid = step.currencyId.toLowerCase();
        const isKnownCurrency =
          BASIC_VENDOR_ORBS.has(cid) ||
          economyIds.has(cid) ||
          economyIds.has(`curr-${cid}`);
        expect(
          isKnownCurrency,
          `Unknown currencyId "${step.currencyId}" on blueprint "${bp.id}" step ${step.order}`
        ).toBe(true);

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

      // Universal anti-collision invariant for magic-essence blueprints:
      // The modGroup already bought on the Magic base MUST NOT collide with the Step 1 Essence modGroup!
      if (bp.entryStrategy === 'magic-essence') {
        expect(
          bp.boughtMagicModGroup,
          `Magic+Essence blueprint "${bp.id}" must declare boughtMagicModGroup for collision validation`
        ).toBeTruthy();

        const step1 = bp.steps[0];
        const essenceGroups = ESSENCE_MOD_GROUPS[step1?.currencyId?.toLowerCase() ?? ''] ?? [];
        expect(
          essenceGroups.includes(bp.boughtMagicModGroup!),
          `Essence collision on "${bp.id}": Magic base modGroup "${bp.boughtMagicModGroup}" collides with Step 1 "${step1?.currencyId}" (${essenceGroups.join(',')})!`
        ).toBe(false);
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
      if (metrics.profitProbabilityPercent !== null) {
        expect(metrics.profitProbabilityPercent).toBeGreaterThanOrEqual(0);
        expect(metrics.profitProbabilityPercent).toBeLessThanOrEqual(100);
      }

      evByTier[bp.tier].push(metrics.evCostExalted);
    }

    // Strict monotonic tier cost invariant: every Entry < every Intermediate < every High-End
    const maxEntry = Math.max(...evByTier.entry);
    const minInter = Math.min(...evByTier.intermediate);
    const maxInter = Math.max(...evByTier.intermediate);
    const minHigh = Math.min(...evByTier['high-end']);
    expect(maxEntry).toBeLessThan(minInter);
    expect(maxInter).toBeLessThan(minHigh);
  });
});
