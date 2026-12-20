/**
 * Zero-LLM Deterministic PoE 2 Profit Blueprint Generator
 *
 * Keeps PoE 2 Companion 100% self-updating across future patches & leagues without any LLM:
 * 1. Fetches live PoE 2 ascendancy popularity & trends from poe.ninja (`build-index-state`)
 *    covering 100k+ active league characters.
 * 2. Fetches live official PoE 2 Trade 2 stat catalog (`/api/trade2/data/stats`) so stat_ids
 *    never silently rot across patches.
 * 3. Deterministically synthesizes validated multi-route blueprints (White Base 3:1,
 *    Magic Base + legal non-colliding Essence, Semi-Rare + Omen) for high-demand endgame
 *    item classes directly from `crafting-mods.json` + `POE2_ESSENCE_RULES`, generating all
 *    step-by-step PT-BR instructions, stop conditions, and salvage rules from clean templates.
 */

import type {
  BlueprintAlternativeRoute,
  CraftStep,
  ProfitBlueprint,
  TradeQueryFilterSpec,
} from '../../src/features/profit/types.ts';
import { POE2_ESSENCE_RULES } from '../../src/services/crafting/essenceRules.ts';
import { getAvailableModsForClass } from '../../src/services/crafting/oddsCalculator.ts';
import { resolveDynamicStepProbability } from '../../src/services/profit/profitCalculator.ts';
import { buildOfficialPoE2TradeUrl } from '../../src/services/trade/tradeUrl.ts';
import type { CraftingBaseItem, CraftingDataset } from '../../src/types/poe2.ts';

const POE_NINJA_BUILD_INDEX_URL = 'https://poe.ninja/poe2/api/data/build-index-state';
const GGG_TRADE2_STATS_URL = 'https://www.pathofexile.com/api/trade2/data/stats';
const USER_AGENT =
  process.env.POE2_USER_AGENT ?? 'PoE2-Console-Companion/1.0 (autonomous-blueprints)';

export interface PoENinjaAscendancyStat {
  className: string;
  percentage: number;
  trend: number; // 1 = rising, -1 = falling, 0 = flat
}

export interface PoENinjaMetaState {
  leagueName: string;
  totalCharacters: number;
  ascendancies: PoENinjaAscendancyStat[];
}

export interface Trade2StatEntry {
  id: string;
  text: string;
  type: string;
}

/**
 * Fetches live PoE 2 league build distribution from poe.ninja (zero auth, HTTP 200).
 */
export async function fetchPoENinjaMetaState(
  preferredLeagueName?: string
): Promise<PoENinjaMetaState | null> {
  try {
    const res = await fetch(POE_NINJA_BUILD_INDEX_URL, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      leagueBuilds?: Array<{
        leagueName?: string;
        total?: number;
        hardcore?: boolean;
        statistics?: Array<{ class?: string; percentage?: number; trend?: number }>;
      }>;
    };
    const leagues = json.leagueBuilds ?? [];
    if (leagues.length === 0) return null;

    const chosen =
      (preferredLeagueName
        ? leagues.find(
            (l) => l.leagueName?.toLowerCase() === preferredLeagueName.toLowerCase()
          )
        : undefined) ??
      leagues.find((l) => !l.hardcore && (l.total ?? 0) > 1000) ??
      leagues[0];

    const ascendancies: PoENinjaAscendancyStat[] = (chosen.statistics ?? [])
      .filter((s) => typeof s.class === 'string' && typeof s.percentage === 'number')
      .map((s) => ({
        className: s.class!,
        percentage: Number(s.percentage!.toFixed(1)),
        trend: s.trend ?? 0,
      }))
      .sort((a, b) => b.percentage - a.percentage);

    console.log(
      `[autonomous-blueprints] Loaded poe.ninja live meta: ${chosen.leagueName} (${(
        chosen.total ?? 0
      ).toLocaleString()} chars, top: ${ascendancies
        .slice(0, 3)
        .map((a) => `${a.className} ${a.percentage}%`)
        .join(', ')}).`
    );

    return {
      leagueName: chosen.leagueName ?? preferredLeagueName ?? 'Standard',
      totalCharacters: chosen.total ?? 0,
      ascendancies,
    };
  } catch (err) {
    console.warn(
      `[autonomous-blueprints] poe.ninja build-index-state unavailable: ${(err as Error).message}`
    );
    return null;
  }
}

/**
 * Fetches GGG's live PoE 2 Trade 2 stat catalog for dynamic stat_id verification/resolution.
 */
export async function fetchTrade2StatCatalog(): Promise<Trade2StatEntry[]> {
  try {
    const res = await fetch(GGG_TRADE2_STATS_URL, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      result?: Array<{
        entries?: Array<{ id?: string; text?: string; type?: string }>;
      }>;
    };
    const entries: Trade2StatEntry[] = [];
    for (const group of json.result ?? []) {
      for (const e of group.entries ?? []) {
        if (e.id && e.text) {
          entries.push({ id: e.id, text: e.text, type: e.type ?? '' });
        }
      }
    }
    console.log(
      `[autonomous-blueprints] Loaded ${entries.length.toLocaleString()} live PoE 2 Trade 2 stat IDs.`
    );
    return entries;
  } catch (err) {
    console.warn(
      `[autonomous-blueprints] GGG Trade 2 stat catalog unavailable: ${(err as Error).message}`
    );
    return [];
  }
}

export function resolveTrade2StatId(
  catalog: Trade2StatEntry[],
  prefix: 'explicit' | 'pseudo',
  textPattern: RegExp,
  fallbackId: string
): string {
  if (catalog.length === 0) return fallbackId;
  const hit = catalog.find(
    (e) => e.id.startsWith(`${prefix}.`) && textPattern.test(e.text)
  );
  return hit?.id ?? fallbackId;
}

/**
 * Enriches a blueprint's metaBuilds list with live poe.ninja ascendancy popularity
 * when any ascendancy matches the archetype's keywords.
 */
export function formatPoENinjaDemandTags(
  meta: PoENinjaMetaState | null,
  ascendancyKeywords: string[]
): string[] {
  if (!meta || meta.ascendancies.length === 0) return [];
  const out: string[] = [];
  for (const asc of meta.ascendancies) {
    const low = asc.className.toLowerCase();
    if (ascendancyKeywords.some((kw) => low.includes(kw.toLowerCase()))) {
      const arrow = asc.trend > 0 ? ' ↑' : asc.trend < 0 ? ' ↓' : '';
      out.push(`${asc.className} (${asc.percentage}%${arrow})`);
      if (out.length >= 2) break;
    }
  }
  return out;
}

interface EssenceDisplayInfo {
  nameEn: string;
  namePt: string;
  grantedSummaryEn: string;
  grantedSummaryPt: string;
}

const ESSENCE_DISPLAY: Record<string, EssenceDisplayInfo> = {
  'essence-greater-abrasion': {
    nameEn: 'Greater Essence of Abrasion',
    namePt: 'Essência Maior da Abrasão',
    grantedSummaryEn: 'Guaranteed Flat Physical Damage',
    grantedSummaryPt: 'Dano Físico Flat garantido',
  },
  'essence-greater-haste': {
    nameEn: 'Greater Essence of Haste',
    namePt: 'Essência Maior da Pressa',
    grantedSummaryEn: 'Guaranteed Attack Speed',
    grantedSummaryPt: 'Attack Speed garantido',
  },
  'essence-greater-enhancement': {
    nameEn: 'Greater Essence of Enhancement',
    namePt: 'Essência Maior do Aprimoramento',
    grantedSummaryEn: 'Guaranteed % Defences Prefix',
    grantedSummaryPt: '% Defesas garantido no Prefixo',
  },
  'essence-greater-body': {
    nameEn: 'Greater Essence of the Body',
    namePt: 'Essência Maior do Corpo',
    grantedSummaryEn: 'Guaranteed High Maximum Life',
    grantedSummaryPt: 'Vida Máxima alta garantida',
  },
  'essence-greater-sorcery': {
    nameEn: 'Greater Essence of Sorcery',
    namePt: 'Essência Maior da Feitiçaria',
    grantedSummaryEn: 'Guaranteed Caster Prefix',
    grantedSummaryPt: 'Mod de Caster garantido',
  },
};

interface AutonomousArchetypeSpec {
  id: string;
  itemClassId: string;
  titleEn: string;
  titlePt: string;
  tier: 'entry' | 'intermediate' | 'high-end';
  minIlvl: number;
  requiredBaseTags?: string[];
  preferredBaseNames?: string[];
  primaryModGroup: string;
  primaryModLabelContains?: string;
  primaryMaxTier?: number;
  primaryShortEn: string;
  primaryShortPt: string;
  essenceId: string;
  finisherOmenId: 'omen-dextral-exaltation' | 'omen-sinistral-exaltation' | 'omen-greater-exaltation';
  finisherModGroup: string;
  finisherModLabelContains?: string;
  finisherShortEn: string;
  finisherShortPt: string;
  whiteBaseFallbackEx: number;
  magicBaseFallbackEx: number;
  semiRareFallbackEx: number;
  ascendancyKeywords: string[];
  fallbackBuilds: string[];
  minPdps?: number;
  minArmour?: number;
  minEvasion?: number;
  minEs?: number;
  primaryStatPattern?: RegExp;
  primaryStatFallbackId?: string;
  primaryStatMin?: number;
  secondaryStatPattern?: RegExp;
  secondaryStatFallbackId?: string;
  secondaryStatMin?: number;
}

/**
 * Deterministic PoE 2 class-archetype templates covering high-demand endgame slots not yet
 * represented in curated seeds. Base selection, mod pools, weights, Trade 2 stat IDs, and
 * step texts are ALL synthesized dynamically from Patch data + live APIs.
 */
const AUTONOMOUS_ARCHETYPES: AutonomousArchetypeSpec[] = [
  {
    id: 'auto-two-hand-sword-phys-as',
    itemClassId: 'two_hand_sword',
    titleEn: 'High pDPS Two-Hand Sword (Master at Arms Meta)',
    titlePt: 'Espada de 2 Mãos Alto pDPS (Meta Master at Arms)',
    tier: 'intermediate',
    minIlvl: 81,
    primaryModGroup: 'LocalPhysicalDamagePercent',
    primaryMaxTier: 3,
    primaryShortEn: 'T1–T3 % Physical Damage',
    primaryShortPt: 'T1–T3 % Dano Físico',
    essenceId: 'essence-greater-abrasion',
    finisherOmenId: 'omen-dextral-exaltation',
    finisherModGroup: 'IncreasedAttackSpeed',
    finisherShortEn: 'Attack Speed / Crit Chance',
    finisherShortPt: 'Attack Speed / Chance de Crítico',
    whiteBaseFallbackEx: 4,
    magicBaseFallbackEx: 45,
    semiRareFallbackEx: 95,
    ascendancyKeywords: ['master at arms', 'titan', 'warbringer', 'smith'],
    fallbackBuilds: ['Master at Arms', 'Titan Melee'],
    minPdps: 520,
    primaryStatPattern: /^#% increased Physical Damage$/i,
    primaryStatFallbackId: 'explicit.stat_1509134228',
    primaryStatMin: 120,
    secondaryStatPattern: /^#% increased Attack Speed$/i,
    secondaryStatFallbackId: 'explicit.stat_210067635',
    secondaryStatMin: 14,
  },
  {
    id: 'auto-one-hand-sword-phys-as',
    itemClassId: 'one_hand_sword',
    titleEn: 'High pDPS One-Hand Sword (Dual / Shield Melee)',
    titlePt: 'Espada de 1 Mão Alto pDPS (Melee / Escudo)',
    tier: 'entry',
    minIlvl: 81,
    primaryModGroup: 'LocalPhysicalDamagePercent',
    primaryMaxTier: 3,
    primaryShortEn: 'T1–T3 % Physical Damage',
    primaryShortPt: 'T1–T3 % Dano Físico',
    essenceId: 'essence-greater-abrasion',
    finisherOmenId: 'omen-dextral-exaltation',
    finisherModGroup: 'IncreasedAttackSpeed',
    finisherShortEn: 'Attack Speed / Melee Crit',
    finisherShortPt: 'Attack Speed / Crítico',
    whiteBaseFallbackEx: 3,
    magicBaseFallbackEx: 35,
    semiRareFallbackEx: 75,
    ascendancyKeywords: ['master at arms', 'infiltrator', 'amazon'],
    fallbackBuilds: ['Master at Arms', 'Infiltrator'],
    minPdps: 320,
    primaryStatPattern: /^#% increased Physical Damage$/i,
    primaryStatFallbackId: 'explicit.stat_1509134228',
    primaryStatMin: 115,
    secondaryStatPattern: /^#% increased Attack Speed$/i,
    secondaryStatFallbackId: 'explicit.stat_210067635',
    secondaryStatMin: 14,
  },
  {
    id: 'auto-one-hand-mace-phys-melee',
    itemClassId: 'one_hand_mace',
    titleEn: 'High pDPS One-Hand Mace (Slam / Shield Wall)',
    titlePt: 'Maça de 1 Mão Alto pDPS (Slam / Escudo)',
    tier: 'entry',
    minIlvl: 81,
    primaryModGroup: 'LocalPhysicalDamagePercent',
    primaryMaxTier: 3,
    primaryShortEn: 'T1–T3 % Physical Damage',
    primaryShortPt: 'T1–T3 % Dano Físico',
    essenceId: 'essence-greater-abrasion',
    finisherOmenId: 'omen-dextral-exaltation',
    finisherModGroup: 'IncreasedAttackSpeed',
    finisherShortEn: 'Attack Speed / +Melee Skills',
    finisherShortPt: 'Attack Speed / +Nível Melee',
    whiteBaseFallbackEx: 3,
    magicBaseFallbackEx: 32,
    semiRareFallbackEx: 70,
    ascendancyKeywords: ['titan', 'warbringer', 'smith', 'master at arms'],
    fallbackBuilds: ['Titan Slam', 'Warbringer'],
    minPdps: 310,
    primaryStatPattern: /^#% increased Physical Damage$/i,
    primaryStatFallbackId: 'explicit.stat_1509134228',
    primaryStatMin: 115,
  },
  {
    id: 'auto-talisman-phys-shapeshift',
    itemClassId: 'talisman',
    titleEn: 'High pDPS Endgame Talisman (Shapeshift Meta)',
    titlePt: 'Talismã Endgame Alto pDPS (Meta Metamorfose)',
    tier: 'intermediate',
    minIlvl: 81,
    primaryModGroup: 'LocalPhysicalDamagePercent',
    primaryMaxTier: 3,
    primaryShortEn: 'T1–T3 % Physical Damage',
    primaryShortPt: 'T1–T3 % Dano Físico',
    essenceId: 'essence-greater-abrasion',
    finisherOmenId: 'omen-dextral-exaltation',
    finisherModGroup: 'IncreasedAttackSpeed',
    finisherShortEn: 'Attack Speed / Crit',
    finisherShortPt: 'Attack Speed / Crítico',
    whiteBaseFallbackEx: 5,
    magicBaseFallbackEx: 50,
    semiRareFallbackEx: 110,
    ascendancyKeywords: ['druid', 'oracle', 'shaman', 'acolyte'],
    fallbackBuilds: ['Shapeshift Druid', 'Acolyte of Chayula'],
    minPdps: 450,
    primaryStatPattern: /^#% increased Physical Damage$/i,
    primaryStatFallbackId: 'explicit.stat_1509134228',
    primaryStatMin: 120,
  },
  {
    id: 'auto-buckler-evasion-life-res',
    itemClassId: 'buckler',
    titleEn: 'High Evasion + Life / Res Endgame Buckler',
    titlePt: 'Broquel Alta Evasão + Vida / Resistências',
    tier: 'entry',
    minIlvl: 80,
    primaryModGroup: 'DefencesPercent',
    primaryModLabelContains: 'Evasion',
    primaryMaxTier: 2,
    primaryShortEn: 'T1–T2 % Evasion Rating',
    primaryShortPt: 'T1–T2 % Evasão',
    essenceId: 'essence-greater-body',
    finisherOmenId: 'omen-dextral-exaltation',
    finisherModGroup: 'ChaosResistance',
    finisherShortEn: 'Chaos / Elemental Resistance',
    finisherShortPt: 'Resistência Caos / Elemental',
    whiteBaseFallbackEx: 2,
    magicBaseFallbackEx: 25,
    semiRareFallbackEx: 60,
    ascendancyKeywords: ['deadeye', 'infiltrator', 'amazon', 'pathfinder'],
    fallbackBuilds: ['Infiltrator', 'Deadeye'],
    minEvasion: 380,
    secondaryStatPattern: /^\+#% total Resistance$/i,
    secondaryStatFallbackId: 'pseudo.pseudo_total_resistance',
    secondaryStatMin: 45,
  },
  {
    id: 'auto-crest-shield-ar-es-life',
    itemClassId: 'crest_shield',
    titleEn: 'Hybrid Armour/ES + Life Crest Shield',
    titlePt: 'Escudo de Brasão Híbrido Armadura/ES + Vida',
    tier: 'entry',
    minIlvl: 80,
    primaryModGroup: 'DefencesPercent',
    primaryModLabelContains: 'Energy Shield|Armour',
    primaryMaxTier: 2,
    primaryShortEn: 'T1–T2 % Armour & Energy Shield',
    primaryShortPt: 'T1–T2 % Armadura & ES',
    essenceId: 'essence-greater-body',
    finisherOmenId: 'omen-dextral-exaltation',
    finisherModGroup: 'ChaosResistance',
    finisherShortEn: 'Chaos / All Elemental Resistance',
    finisherShortPt: 'Resistência Caos / Elemental',
    whiteBaseFallbackEx: 2,
    magicBaseFallbackEx: 24,
    semiRareFallbackEx: 55,
    ascendancyKeywords: ['acolyte', 'chronomancer', 'templar', 'infernalist'],
    fallbackBuilds: ['Acolyte of Chayula', 'Hybrid Caster'],
    minEs: 120,
    secondaryStatPattern: /^\+#% total Resistance$/i,
    secondaryStatFallbackId: 'pseudo.pseudo_total_resistance',
    secondaryStatMin: 45,
  },
  {
    id: 'auto-targe-ar-ev-life-res',
    itemClassId: 'targe',
    titleEn: 'Armour / Evasion + Life & Res Targe',
    titlePt: 'Targa Armadura / Evasão + Vida e Res',
    tier: 'entry',
    minIlvl: 80,
    primaryModGroup: 'DefencesPercent',
    primaryModLabelContains: 'Armour|Evasion',
    primaryMaxTier: 2,
    primaryShortEn: 'T1–T2 % Armour & Evasion',
    primaryShortPt: 'T1–T2 % Armadura & Evasão',
    essenceId: 'essence-greater-body',
    finisherOmenId: 'omen-dextral-exaltation',
    finisherModGroup: 'ChaosResistance',
    finisherShortEn: 'Chaos / Elemental Resistance',
    finisherShortPt: 'Resistência Caos / Elemental',
    whiteBaseFallbackEx: 2,
    magicBaseFallbackEx: 22,
    semiRareFallbackEx: 52,
    ascendancyKeywords: ['master at arms', 'gemling', 'mercenary', 'tactician'],
    fallbackBuilds: ['Master at Arms', 'Gemling Legionnaire'],
    minArmour: 240,
    secondaryStatPattern: /^\+#% total Resistance$/i,
    secondaryStatFallbackId: 'pseudo.pseudo_total_resistance',
    secondaryStatMin: 45,
  },
];

function selectBestEndgameBase(
  crafting: CraftingDataset,
  itemClassId: string,
  requiredTags?: string[],
  preferredNames?: string[]
): CraftingBaseItem | null {
  const cls = crafting.itemClasses.find((c) => c.id === itemClassId);
  if (!cls || cls.bases.length === 0) return null;

  if (preferredNames && preferredNames.length > 0) {
    for (const name of preferredNames) {
      const exact = cls.bases.find((b) => b.en.toLowerCase() === name.toLowerCase());
      if (exact) return exact;
    }
  }

  const eligible = cls.bases.filter((b) => {
    if (/\[dnt|unused/i.test(b.en)) return false;
    if (!requiredTags || requiredTags.length === 0) return true;
    const tagSet = new Set(b.tags ?? []);
    return requiredTags.every((t) => tagSet.has(t));
  });

  if (eligible.length === 0) return null;
  // Highest dropLevel endgame base (tie-break by highest base defense/name stability)
  return [...eligible].sort((a, b) => b.dropLevel - a.dropLevel || a.en.localeCompare(b.en))[0];
}

function buildParameterizedRoutes(params: {
  spec: AutonomousArchetypeSpec;
  base: CraftingBaseItem;
  whiteFilter: TradeQueryFilterSpec;
  magicFilter?: TradeQueryFilterSpec;
  semiRareFilter: TradeQueryFilterSpec;
}): BlueprintAlternativeRoute[] {
  const { spec, base, whiteFilter, magicFilter, semiRareFilter } = params;
  const ess = ESSENCE_DISPLAY[spec.essenceId];
  const baseLabelPt = base.pt || base.en;
  const omenNamePt =
    spec.finisherOmenId === 'omen-dextral-exaltation'
      ? 'Presságio da Exaltação Dextral'
      : spec.finisherOmenId === 'omen-sinistral-exaltation'
      ? 'Presságio da Exaltação Sinistral'
      : 'Presságio da Exaltação Maior';
  const omenNameEn =
    spec.finisherOmenId === 'omen-dextral-exaltation'
      ? 'Omen of Dextral Exaltation'
      : spec.finisherOmenId === 'omen-sinistral-exaltation'
      ? 'Omen of Sinistral Exaltation'
      : 'Omen of Greater Exaltation';

  const routes: BlueprintAlternativeRoute[] = [];

  // Route 1: Magic Base + Legal Non-Colliding Essence (if valid under POE2_ESSENCE_RULES)
  const essenceRule = POE2_ESSENCE_RULES[spec.essenceId];
  const essenceValid =
    Boolean(ess && essenceRule) &&
    essenceRule.allowedClasses.includes(spec.itemClassId) &&
    !essenceRule.modGroups.includes(spec.primaryModGroup);

  if (essenceValid && ess) {
    const magicSteps: CraftStep[] = [
      {
        order: 1,
        action: `Magic ${spec.primaryShortEn} + ${ess.nameEn}`,
        currencyId: spec.essenceId,
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: `Buy a Magic ${base.en} (ilvl ${spec.minIlvl}+) with ${spec.primaryShortEn}, then apply ${ess.nameEn} to upgrade to Rare.`,
        instructionPt: `Compre ${baseLabelPt} Mágico ilvl ${spec.minIlvl}+ já com ${spec.primaryShortPt} e aplique ${ess.namePt} (${ess.grantedSummaryPt}).`,
        stopConditionEn: 'Deterministic Step 1 (100%): guarantees both anchor mods with zero wasted bases.',
        stopConditionPt: 'Passo 1 determinístico (100%): garante 2 mods principais sem queimar bases.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'No base is destroyed on this step.',
        salvageNotePt: 'Nenhuma base perdida nesta etapa.',
      },
      {
        order: 2,
        action: `Omen + Exalted (${spec.finisherShortEn})`,
        currencyId: spec.finisherOmenId,
        currencyQtyPerTry: 1,
        extraCurrencies: [{ currencyId: 'curr-exalted-orb', qtyPerTry: 1 }],
        consumesBaseOnFail: false,
        resetsToStep1OnFail: true,
        salvageRecoveryRate: 0.35,
        targetModGroup: spec.finisherModGroup,
        ...(spec.finisherModLabelContains
          ? { targetModLabelContains: spec.finisherModLabelContains }
          : {}),
        rollsPerTry: 2,
        fallbackHitChance: 0.32,
        instructionEn: `Apply ${omenNameEn} + Exalted Orb targeting ${spec.finisherShortEn} and fill open affix slots.`,
        instructionPt: `Use ${omenNamePt} + Exalted Orb buscando ${spec.finisherShortPt} e complete os slots livres.`,
        stopConditionEn: `Stop once you land 3–4 strong mods (${spec.primaryShortEn} + ${spec.finisherShortEn}).`,
        stopConditionPt: `Pare assim que fechar 3–4 mods úteis (${spec.primaryShortPt} + ${spec.finisherShortPt}).`,
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'If the slam lands mediocre mods, resell the Rare on Trade to recover ~35% of capital.',
        salvageNotePt: 'Se o slam final vier mediano, revenda o raro no mercado para recuperar ~35% do capital.',
      },
    ];

    routes.push({
      id: 'magic-essence',
      kind: 'magic-essence',
      labelEn: 'Magic Base + Essence',
      labelPt: 'Base Mágica + Essência',
      entryRarity: 'magic',
      boughtMagicModGroup: spec.primaryModGroup,
      baseCostExaltedFallback: spec.magicBaseFallbackEx,
      baseTradeFilter: magicFilter,
      steps: magicSteps,
    });
  }

  // Route 2: White Base + 3:1 Reforge Bench
  const whiteSteps: CraftStep[] = [
    {
      order: 1,
      action: `Transmute + Augment (${spec.primaryShortEn})`,
      currencyId: 'orb-of-transmutation',
      currencyQtyPerTry: 1,
      extraCurrencies: [{ currencyId: 'orb-of-augmentation', qtyPerTry: 1 }],
      consumesBaseOnFail: true,
      reforgeThreeToOne: true,
      targetModGroup: spec.primaryModGroup,
      ...(spec.primaryModLabelContains
        ? { targetModLabelContains: spec.primaryModLabelContains }
        : {}),
      ...(spec.primaryMaxTier ? { targetMaxTier: spec.primaryMaxTier } : {}),
      fallbackHitChance: 0.05,
      instructionEn: `Roll Normal ${base.en} bases (ilvl ${spec.minIlvl}+) with Transmutation + Augmentation targeting ${spec.primaryShortEn}.`,
      instructionPt: `Role bases brancas de ${baseLabelPt} ilvl ${spec.minIlvl}+ com Transmutation + Augmentation buscando ${spec.primaryShortPt}.`,
      stopConditionEn: `If ${spec.primaryShortEn} misses, stash the Magic base for 3-to-1 Reforging Bench recycling.`,
      stopConditionPt: `Se não bater ${spec.primaryShortPt}, separe a base para reciclar 3-para-1 na Bancada de Reforja.`,
      salvageKind: 'reforge-3to1',
      salvageNoteEn: 'Recycle 3 failed bases on the Reforging Bench to recover 33% of base cost.',
      salvageNotePt: 'Recicle 3 bases falhadas na Reforging Bench para reduzir 33% do gasto com bases.',
    },
    ...(essenceValid && ess
      ? [
          {
            order: 2,
            action: `Upgrade with ${ess.nameEn} + Omen Slam`,
            currencyId: spec.essenceId,
            currencyQtyPerTry: 1,
            extraCurrencies: [
              { currencyId: spec.finisherOmenId, qtyPerTry: 1 },
              { currencyId: 'curr-exalted-orb', qtyPerTry: 2 },
            ],
            consumesBaseOnFail: false,
            resetsToStep1OnFail: true,
            salvageRecoveryRate: 0.35,
            targetModGroup: spec.finisherModGroup,
            ...(spec.finisherModLabelContains
              ? { targetModLabelContains: spec.finisherModLabelContains }
              : {}),
            rollsPerTry: 2,
            fallbackHitChance: 0.32,
            instructionEn: `Upgrade to Rare with ${ess.nameEn} and finish with ${omenNameEn} + Exalted Orbs.`,
            instructionPt: `Aplique ${ess.namePt} para subir para Raro garantindo ${ess.grantedSummaryPt} e finalize com ${omenNamePt} + Exalted.`,
            stopConditionEn: `Stop as soon as you hit ${spec.primaryShortEn} + ${spec.finisherShortEn}.`,
            stopConditionPt: `Pare ao fechar ${spec.primaryShortPt} + ${spec.finisherShortPt}.`,
            salvageKind: 'liquidate-market' as const,
            salvageNoteEn: 'Resell mediocre Rares on Trade to rotate currency.',
            salvageNotePt: 'Revenda resultados medianos no mercado para girar capital.',
          },
        ]
      : [
          {
            order: 2,
            action: `Regal + ${omenNameEn}`,
            currencyId: 'curr-regal-orb',
            currencyQtyPerTry: 1,
            extraCurrencies: [
              { currencyId: spec.finisherOmenId, qtyPerTry: 1 },
              { currencyId: 'curr-exalted-orb', qtyPerTry: 2 },
            ],
            consumesBaseOnFail: false,
            resetsToStep1OnFail: true,
            salvageRecoveryRate: 0.3,
            targetModGroup: spec.finisherModGroup,
            rollsPerTry: 2,
            fallbackHitChance: 0.3,
            instructionEn: `Upgrade with Regal Orb and finish with ${omenNameEn} + Exalted Orbs targeting ${spec.finisherShortEn}.`,
            instructionPt: `Suba para Raro com Regal Orb e complete com ${omenNamePt} + Exalted buscando ${spec.finisherShortPt}.`,
            stopConditionEn: 'Stop if the Regal hits a usable mod and slams close 3+ strong mods.',
            stopConditionPt: 'Pare se o Regal vier útil e o slam fechar 3+ mods fortes.',
            salvageKind: 'liquidate-market' as const,
            salvageNoteEn: 'Resell mediocre Rares or disenchant bricked bases into Regal Shards.',
            salvageNotePt: 'Revenda raros medianos ou desencante bases brickadas em Regal Shards.',
          },
        ]),
  ];

  routes.push({
    id: 'white-base',
    kind: 'white-base',
    labelEn: 'White Base (3:1 Reforge)',
    labelPt: 'Base Branca (Reforja 3:1)',
    entryRarity: 'normal',
    baseCostExaltedFallback: spec.whiteBaseFallbackEx,
    baseTradeFilter: whiteFilter,
    steps: whiteSteps,
  });

  // Route 3: Semi-Rare + Omen Finisher (2-step so Step 2 reset properly cascades semi-rare base cost!)
  routes.push({
    id: 'semi-rare-omen',
    kind: 'semi-rare-omen',
    labelEn: 'Semi-Rare + Omen',
    labelPt: 'Raro Semi-Pronto + Omen',
    entryRarity: 'rare',
    baseCostExaltedFallback: spec.semiRareFallbackEx,
    baseTradeFilter: semiRareFilter,
    steps: [
      {
        order: 1,
        action: `Buy Semi-Rare (${spec.primaryShortEn} + Open Slot)`,
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 0,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: `Buy a Rare ${base.en} (ilvl ${spec.minIlvl}+) that already has ${spec.primaryShortEn} and an open affix slot.`,
        instructionPt: `Compre ${baseLabelPt} Raro ilvl ${spec.minIlvl}+ já com ${spec.primaryShortPt} e pelo menos 1 slot de afixo livre.`,
        stopConditionEn: 'Confirm the target prefix/suffix side has an open slot before slamming.',
        stopConditionPt: 'Confirme que o lado alvo (prefixo/sufixo) tem slot aberto antes de aplicar o Omen.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Entry purchase step — base cost is cascaded automatically if Step 2 bricks.',
        salvageNotePt: 'Compra da base semi-pronta — o custo entra automaticamente na cascata se o Passo 2 falhar.',
      },
      {
        order: 2,
        action: `Semi-Rare Finish (${omenNameEn} + Exalt)`,
        currencyId: spec.finisherOmenId,
        currencyQtyPerTry: 1,
        extraCurrencies: [{ currencyId: 'curr-exalted-orb', qtyPerTry: 1 }],
        consumesBaseOnFail: false,
        resetsToStep1OnFail: true,
        salvageRecoveryRate: 0.45,
        targetModGroup: spec.finisherModGroup,
        ...(spec.finisherModLabelContains
          ? { targetModLabelContains: spec.finisherModLabelContains }
          : {}),
        rollsPerTry: 2,
        fallbackHitChance: 0.35,
        instructionEn: `Finish the Rare ${base.en} with ${omenNameEn} + Exalted Orb targeting ${spec.finisherShortEn}.`,
        instructionPt: `Finalize o ${baseLabelPt} Raro com ${omenNamePt} + Exalted Orb buscando ${spec.finisherShortPt}.`,
        stopConditionEn: 'If the slam misses, stop burning Omens — relist the semi-finished Rare.',
        stopConditionPt: 'Se errar o slam, não queime mais Omens — revenda o raro semi-pronto.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Semi-finished Rares typically recover ~45% of their cost on Trade.',
        salvageNotePt: 'Raros semi-prontos retêm ~45% do valor de revenda no mercado.',
      },
    ],
  });

  return routes;
}

/**
 * Generates validated, zero-LLM multi-route PoE 2 Profit Blueprints directly from
 * `crafting-mods.json` + live `poe.ninja` meta + live GGG Trade 2 stat IDs.
 */
export function generateAutonomousBlueprints(params: {
  crafting: CraftingDataset;
  existingIds: Set<string>;
  existingClasses: Set<string>;
  poeNinjaMeta: PoENinjaMetaState | null;
  statCatalog: Trade2StatEntry[];
  activeLeagueName: string;
}): ProfitBlueprint[] {
  const {
    crafting,
    existingIds,
    existingClasses,
    poeNinjaMeta,
    statCatalog,
    activeLeagueName,
  } = params;

  const generated: ProfitBlueprint[] = [];

  for (const spec of AUTONOMOUS_ARCHETYPES) {
    if (existingIds.has(spec.id) || existingClasses.has(spec.itemClassId)) continue;

    const base = selectBestEndgameBase(
      crafting,
      spec.itemClassId,
      spec.requiredBaseTags,
      spec.preferredBaseNames
    );
    if (!base) continue;

    // Verify primary & finisher mod groups actually exist on this base at minIlvl in current patch!
    const mods = getAvailableModsForClass(
      crafting.modGroups,
      spec.itemClassId,
      spec.minIlvl,
      undefined,
      base.tags
    );
    const hasPrimary = mods.some(
      (m) => m.group.modGroup.toLowerCase() === spec.primaryModGroup.toLowerCase()
    );
    const hasFinisher = mods.some(
      (m) => m.group.modGroup.toLowerCase() === spec.finisherModGroup.toLowerCase()
    );
    if (!hasPrimary || !hasFinisher) continue;

    const primaryStatId =
      spec.primaryStatPattern && spec.primaryStatFallbackId
        ? resolveTrade2StatId(
            statCatalog,
            'explicit',
            spec.primaryStatPattern,
            spec.primaryStatFallbackId
          )
        : undefined;

    const secondaryStatId =
      spec.secondaryStatPattern && spec.secondaryStatFallbackId
        ? resolveTrade2StatId(
            statCatalog,
            spec.secondaryStatFallbackId.startsWith('pseudo.') ? 'pseudo' : 'explicit',
            spec.secondaryStatPattern,
            spec.secondaryStatFallbackId
          )
        : undefined;

    const whiteFilter: TradeQueryFilterSpec = {
      rarity: 'normal',
      minIlvl: spec.minIlvl,
    };

    const magicFilter: TradeQueryFilterSpec | undefined = primaryStatId
      ? {
          rarity: 'magic',
          minIlvl: spec.minIlvl,
          statGroups: [
            {
              type: 'and',
              filters: [{ id: primaryStatId, min: spec.primaryStatMin }],
            },
          ],
        }
      : { rarity: 'magic', minIlvl: spec.minIlvl };

    const semiRareFilter: TradeQueryFilterSpec = {
      rarity: 'rare',
      minIlvl: spec.minIlvl,
      ...(spec.minPdps ? { minPdps: Math.round(spec.minPdps * 0.72) } : {}),
      ...(spec.minArmour ? { minArmour: Math.round(spec.minArmour * 0.75) } : {}),
      ...(spec.minEvasion ? { minEvasion: Math.round(spec.minEvasion * 0.75) } : {}),
      ...(spec.minEs ? { minEs: Math.round(spec.minEs * 0.75) } : {}),
      ...(primaryStatId
        ? {
            statGroups: [
              {
                type: 'and',
                filters: [{ id: primaryStatId, min: spec.primaryStatMin }],
              },
            ],
          }
        : {}),
    };

    const rareFilters: Array<{ id: string; min?: number }> = [];
    if (primaryStatId) rareFilters.push({ id: primaryStatId, min: spec.primaryStatMin });
    if (secondaryStatId) rareFilters.push({ id: secondaryStatId, min: spec.secondaryStatMin });

    const rareFilter: TradeQueryFilterSpec = {
      rarity: 'rare',
      minIlvl: spec.minIlvl,
      ...(spec.minPdps ? { minPdps: spec.minPdps } : {}),
      ...(spec.minArmour ? { minArmour: spec.minArmour } : {}),
      ...(spec.minEvasion ? { minEvasion: spec.minEvasion } : {}),
      ...(spec.minEs ? { minEs: spec.minEs } : {}),
      ...(rareFilters.length > 0
        ? { statGroups: [{ type: 'and', filters: rareFilters }] }
        : {}),
    };

    const routes = buildParameterizedRoutes({
      spec,
      base,
      whiteFilter,
      magicFilter,
      semiRareFilter,
    });
    if (routes.length === 0) continue;

    const primaryRoute = routes[0];
    const ninjaTags = formatPoENinjaDemandTags(poeNinjaMeta, spec.ascendancyKeywords);
    const essInfo = ESSENCE_DISPLAY[spec.essenceId];

    const bp: ProfitBlueprint = {
      id: spec.id,
      patch: crafting.patch,
      titleEn: spec.titleEn,
      titlePt: spec.titlePt,
      tier: spec.tier,
      entryStrategy: primaryRoute.kind === 'magic-essence' ? 'magic-essence' : 'white-base',
      entryRarity: primaryRoute.entryRarity,
      ...(primaryRoute.boughtMagicModGroup
        ? { boughtMagicModGroup: primaryRoute.boughtMagicModGroup }
        : {}),
      whiteTradeFilter: whiteFilter,
      ...(magicFilter ? { magicTradeFilter: magicFilter } : {}),
      semiRareTradeFilter: semiRareFilter,
      rareTradeFilter: rareFilter,
      routes,
      metaBuilds: ninjaTags.length > 0 ? ninjaTags : spec.fallbackBuilds,
      metaSource: poeNinjaMeta
        ? `Auto-generated · poe.ninja (${poeNinjaMeta.totalCharacters.toLocaleString()} builds) + RePoE ${crafting.patch}`
        : `Auto-generated · RePoE ${crafting.patch}`,
      itemClassId: spec.itemClassId,
      baseId: base.id,
      baseItemEn: base.en,
      baseItemPt: base.pt || base.en,
      minIlvl: spec.minIlvl,
      baseCostExaltedFallback: primaryRoute.baseCostExaltedFallback,
      targetModsEn: [
        spec.primaryShortEn,
        ...(essInfo ? [essInfo.grantedSummaryEn] : []),
        spec.finisherShortEn,
      ],
      tradeQueryUrl: buildOfficialPoE2TradeUrl({
        leagueName: activeLeagueName,
        itemNameEn: base.en,
        baseTypeEn: base.en,
        rarity: 'rare',
        minIlvl: spec.minIlvl,
        filterSpec: rareFilter,
      }),
      steps: primaryRoute.steps,
    };

    // Strict dynamic-weight check on every generated step before accepting
    let allDynamicOk = true;
    for (const r of routes) {
      for (const s of r.steps) {
        if (s.targetModGroup) {
          const p = resolveDynamicStepProbability(bp, s, crafting);
          if (p.source !== 'dynamic_weight') {
            allDynamicOk = false;
            break;
          }
        }
      }
      if (!allDynamicOk) break;
    }

    if (allDynamicOk) {
      generated.push(bp);
    }
  }

  return generated;
}
