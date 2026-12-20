/**
 * PoE 2 Meta Profit Blueprints Pipeline (Patch 1.0.0)
 *
 * - Reads live public Maxroll PoE 2 build guides sitemap (https://maxroll.gg/poe2/sitemap.xml)
 *   to attach real active meta build demand tags to each crafting archetype.
 * - Resolves every blueprint's itemClassId, baseId, baseItemPt, and patch strictly from
 *   public/data/crafting-mods.json (zero hardcoded stale IDs or PoE 1 items).
 * - Fails fast if any baseItemEn or dynamic targetModGroup does not exist in crafting-mods.json.
 * - Writes public/data/profit-blueprints.json.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  BlueprintAlternativeRoute,
  CraftStep,
  ProfitBlueprint,
  StepCurrencyInput,
  TradeQueryFilterSpec,
} from '../../src/features/profit/types.ts';
import { POE2_ESSENCE_RULES } from '../../src/services/crafting/essenceRules.ts';
import { resolveDynamicStepProbability } from '../../src/services/profit/profitCalculator.ts';
import { buildOfficialPoE2TradeUrl } from '../../src/services/trade/tradeUrl.ts';
import type { CraftingDataset, MetaData } from '../../src/types/poe2.ts';
import {
  fetchPoENinjaMetaState,
  fetchTrade2StatCatalog,
  formatPoENinjaDemandTags,
  generateAutonomousBlueprints,
} from './autonomous-blueprints.ts';

const DATA_DIR = path.resolve(process.cwd(), 'public/data');
const CRAFTING_PATH = path.join(DATA_DIR, 'crafting-mods.json');
const META_PATH = path.join(DATA_DIR, 'meta.json');
const OUTPUT_PATH = path.join(DATA_DIR, 'profit-blueprints.json');
const MAXROLL_SITEMAP_URL = 'https://maxroll.gg/poe2/sitemap.xml';
const USER_AGENT =
  process.env.POE2_USER_AGENT ?? 'PoE2-Console-Companion/1.0 (meta-blueprints-sync)';

interface MaxrollGuide {
  slug: string;
  label: string;
  lastmod: string;
}

function humanizeSlug(slug: string): string {
  return slug
    .replace(/-build-guide$|-leveling-guide$|-leveling-build-guide$|-endgame-build-guide$|-guide$/i, '')
    .split('-')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

async function fetchMaxrollMetaGuides(): Promise<MaxrollGuide[]> {
  try {
    const res = await fetch(MAXROLL_SITEMAP_URL, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/xml,text/xml' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      console.warn(`[sync-meta-blueprints] Maxroll sitemap HTTP ${res.status}; using default meta tags.`);
      return [];
    }
    const xml = await res.text();
    const guides: MaxrollGuide[] = [];
    const regex = /<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(xml)) !== null) {
      const url = match[1];
      const lastmod = match[2] ?? '';
      if (!url.includes('/build-guides/')) continue;
      const slug = url.split('/build-guides/')[1]?.replace(/\/$/, '') ?? '';
      if (!slug || !slug.includes('-')) continue; // skip class index pages
      guides.push({ slug, label: humanizeSlug(slug), lastmod });
    }
    guides.sort((a, b) => b.lastmod.localeCompare(a.lastmod));
    console.log(`[sync-meta-blueprints] Fetched ${guides.length} live build guides from Maxroll PoE 2 sitemap.`);
    return guides;
  } catch (err) {
    console.warn(`[sync-meta-blueprints] Maxroll fetch unavailable: ${(err as Error).message}`);
    return [];
  }
}

function matchMaxrollBuilds(
  guides: MaxrollGuide[],
  keywords: string[],
  fallback: string[]
): string[] {
  if (guides.length === 0) return fallback;
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const g of guides) {
    const slugLow = g.slug.toLowerCase();
    if (slugLow.includes('leveling')) continue;
    if (keywords.some((kw) => slugLow.includes(kw.toLowerCase()))) {
      if (!seen.has(g.label)) {
        seen.add(g.label);
        matched.push(g.label);
        if (matched.length >= 3) break;
      }
    }
  }
  return matched.length > 0 ? matched : fallback;
}

interface BlueprintSeed extends Omit<ProfitBlueprint, 'patch' | 'itemClassId' | 'baseId' | 'baseItemPt' | 'tradeQueryUrl' | 'metaSource'> {
  metaKeywords: string[];
  fallbackBuilds: string[];
  estimatedBaselineSellEx: number;
}

export const BLUEPRINT_SEEDS: BlueprintSeed[] = [
  // =========================================================================
  // 1. ENTRY & MID-GAME — WHITE BASE + REFORGING BENCH 3-TO-1 (ilvl 65–82)
  // =========================================================================
  {
    id: 'boots-ev-ms-life-reforge',
    titleEn: '30-35% MS + Life/Res Evasion Boots',
    titlePt: 'Botas Evasão 30-35% MS + Vida/Res',
    tier: 'entry',
    entryStrategy: 'white-base',
    entryRarity: 'normal',
    baseItemEn: 'Drakeskin Boots',
    minIlvl: 82,
    baseCostExaltedFallback: 2,
    targetModsEn: [
      '30% to 35% increased Movement Speed (Prefix T1-T2)',
      '+110+ to maximum Life (Prefix)',
      'Dual Elemental / Chaos Resistance (Suffix)',
    ],
    metaKeywords: ['lightning-arrow', 'deadeye', 'amazon', 'poisonburst', 'pathfinder'],
    fallbackBuilds: ['Lightning Arrow Deadeye', 'Lightning Spear Amazon'],
    estimatedBaselineSellEx: 165,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (30-35% MS)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'MovementVelocity',
        targetMaxTier: 2,
        fallbackHitChance: 0.02,
        instructionEn: 'Roll ilvl 82+ Drakeskin Boots (pure Evasion) with Transmutation + Augmentation fishing for 30-35% Movement Speed.',
        instructionPt: 'Role Botas de Couro de Dragonete ilvl 82+ (Evasão pura) com Transmutation + Augmentation buscando 30-35% Movement Speed.',
        stopConditionEn: 'Stop rolling once 30-35% Movement Speed lands; avoid crafting pure Life boots below 30% MS.',
        stopConditionPt: 'Pare de rolar ao bater 30-35% Movement Speed; não invista em botas abaixo de 30% MS.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforging Bench 3-to-1 on failed magic boots recovers 33% of bases.',
        salvageNotePt: 'Bancada de Reforja 3-para-1 nas mágicas falhas recupera 33% das bases.',
      },
      {
        order: 2,
        action: 'Regal + Exalted Slam (Life & Res)',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 3,
        fallbackHitChance: 0.45,
        instructionEn: 'Upgrade with Regal Orb and slam 2-3 Exalted Orbs looking for flat Life, % Evasion, and Resistances.',
        instructionPt: 'Aplique Regal Orb e complete com 2-3 Exalted Orbs buscando Vida flat, % Evasão e Resistências.',
        stopConditionEn: 'Stop slamming if 2 dead suffixes fill up; list decent 30% MS pairs cheaply to recover capital.',
        stopConditionPt: 'Pare se encher 2 sufixos mortos; liquide botas 30% MS medianas barato para recuperar caixa.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell bricked 30% MS rares cheap (15-30 Ex) or Disenchant for Regal Shards.',
        salvageNotePt: 'Venda raras 30% MS fracas barato (15-30 Ex) ou Desencante por Regal Shards.',
      },
    ],
  },
  {
    id: 'boots-es-ms-def-reforge',
    titleEn: '30-35% MS + High ES Sandals',
    titlePt: 'Sandálias ES 30-35% MS + Escudo',
    tier: 'entry',
    entryStrategy: 'white-base',
    entryRarity: 'normal',
    baseItemEn: 'Sekhema Sandals',
    minIlvl: 82,
    baseCostExaltedFallback: 2.5,
    targetModsEn: [
      '30% to 35% increased Movement Speed (Prefix T1-T2)',
      'High % / Flat Energy Shield (Prefix)',
      'Elemental / Chaos Resistance (Suffix)',
    ],
    metaKeywords: ['lich', 'storm-mage', 'infernalist', 'essence-drain', 'chronomancer'],
    fallbackBuilds: ['Storm Mage Lich', 'Minion Army Infernalist', 'Essence Drain Lich'],
    estimatedBaselineSellEx: 210,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (30-35% MS)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'MovementVelocity',
        targetMaxTier: 2,
        fallbackHitChance: 0.02,
        instructionEn: 'Roll ilvl 82+ Sekhema Sandals (pure ES base) with Transmute + Augment for 30-35% Movement Speed.',
        instructionPt: 'Role Sandálias de Sekhema ilvl 82+ (base pura de ES) com Transmute + Augment buscando 30-35% Movement Speed.',
        stopConditionEn: 'Keep only 30-35% MS (or T1 ES + open prefix to slam).',
        stopConditionPt: 'Guarde apenas 30-35% MS (ou T1 ES com prefixo aberto).',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic sandals to cut net base cost by 33%.',
        salvageNotePt: 'Reforja 3-para-1 nas sandálias mágicas falhas corta 33% do custo de bases.',
      },
      {
        order: 2,
        action: 'Regal + Exalted Slam (ES & Res)',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 3,
        fallbackHitChance: 0.45,
        instructionEn: 'Apply Regal Orb and slam Exalted Orbs aiming for % ES, Flat ES, and Resistances.',
        instructionPt: 'Use Regal Orb e Exalted Orbs mirando % ES, ES Flat e Resistências.',
        stopConditionEn: 'Stop slamming once suffixes fill; pure ES 30% MS boots sell fast even with 1 solid resistance.',
        stopConditionPt: 'Pare quando sufixos encherem; botas ES 30% MS vendem rápido mesmo com 1 boa resistência.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Liquidate mid-tier 30% MS ES boots cheaply; Disenchant bricks with 0 ES.',
        salvageNotePt: 'Liquide botas ES 30% MS medianas barato; Desencante bricks sem ES.',
      },
    ],
  },
  {
    id: 'quiver-bow-proj-speed',
    titleEn: 'Proj Speed + Attack Speed + +1 Proj Quiver',
    titlePt: 'Aljava Vel. Projétil + Attack Speed + +1 Proj',
    tier: 'entry',
    entryStrategy: 'white-base',
    entryRarity: 'normal',
    baseItemEn: 'Visceral Quiver',
    minIlvl: 82,
    baseCostExaltedFallback: 4,
    targetModsEn: [
      'Increased Projectile Speed (Prefix T1-T2)',
      'Added Flat Physical / Elemental Damage to Attacks (Prefix)',
      'Attack Speed & +1 to Level of all Projectile Skills (Suffix)',
    ],
    metaKeywords: ['lightning-arrow', 'deadeye', 'poisonburst'],
    fallbackBuilds: ['Lightning Arrow Deadeye', 'Poisonburst Acolyte'],
    estimatedBaselineSellEx: 195,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (Proj Speed T1-T3)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'ProjectileSpeed',
        targetMaxTier: 3,
        fallbackHitChance: 0.045,
        instructionEn: 'Roll ilvl 82+ Visceral Quivers with Transmute + Augment for T1-T3 Projectile Speed (or T1 Flat Damage).',
        instructionPt: 'Role Aljavas Viscerais ilvl 82+ com Transmute + Augment buscando Velocidade de Projétil T1-T3 (ou Dano Flat T1).',
        stopConditionEn: 'Recycle bases without T1-T3 Projectile Speed or high flat attack damage.',
        stopConditionPt: 'Recicle bases sem Velocidade de Projétil T1-T3 ou dano flat alto.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed Visceral Quivers (preserves ilvl 82+ base).',
        salvageNotePt: 'Reforja 3-para-1 nas Aljavas Viscerais falhas (mantém base ilvl 82+).',
      },
      {
        order: 2,
        action: 'Regal + Exalted Finish',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 3,
        rollsPerTry: 3,
        resetsToStep1OnFail: true,
        salvageRecoveryRate: 0.35,
        fallbackHitChance: 0.42,
        instructionEn: 'Regal and slam 2-3 Exalted Orbs targeting Attack Speed, Crit Chance/Bonus, and +1 Projectile Skills (suffix).',
        instructionPt: 'Aplique Regal e 2-3 Exalted buscando Attack Speed, Crítico e +1 Habilidades de Projétil (sufixo).',
        stopConditionEn: 'Stop slamming once 4+ synergistic bow mods land; compare against +1 Proj quivers on Trade.',
        stopConditionPt: 'Pare ao fechar 4+ mods sinérgicos de arco; compare no Trade com aljavas +1 Proj.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell 3-mod Deadeye quivers for quick turnover; Disenchant bricks.',
        salvageNotePt: 'Venda aljavas 3-mod para giro rápido; Desencante bricks.',
      },
    ],
  },
  {
    id: 'gloves-melee-as-life',
    titleEn: 'Magic +2 Melee Gauntlets + Greater Essence of Body',
    titlePt: 'Manoplas Mágicas +2 Melee + Essência de Vida',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'IncreaseSocketedGemLevel',
    baseItemEn: 'Massive Mitts',
    minIlvl: 75,
    baseCostExaltedFallback: 28,
    targetModsEn: [
      '+2 to Level of all Melee Skills (Suffix T1, Bought on Magic Base)',
      'Guaranteed High Maximum Life (Greater Essence of the Body)',
      'Attack Speed & Elemental / Chaos Resistance (Suffix)',
    ],
    metaKeywords: ['earthshatter', 'titan', 'eviscerate', 'shield-wall', 'warbringer'],
    fallbackBuilds: ['Earthshatter Titan', 'Eviscerate Master at Arms', 'Shield Wall Warbringer'],
    estimatedBaselineSellEx: 140,
    steps: [
      {
        order: 1,
        action: 'Buy Magic +2 Melee Mitts + Greater Essence of the Body',
        currencyId: 'essence-greater-body',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy Magic ilvl 75+ Massive Mitts (pure Armour) already rolled with +2 Melee Skills, then apply Greater Essence of the Body for guaranteed Life on Rare upgrade.',
        instructionPt: 'Compre Luvas Maciças Mágicas ilvl 75+ (Armadura pura) já com +2 Melee e aplique Essência Maior do Corpo para garantir Vida ao virar Rara.',
        stopConditionEn: 'Deterministic Step 1 (100%); skips 200+ white-base rolls.',
        stopConditionPt: 'Passo 1 determinístico (100%); evita 200+ cliques em base branca.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Zero base loss on Step 1.',
        salvageNotePt: 'Zero perda de base no Passo 1.',
      },
      {
        order: 2,
        action: 'Greater Exaltation + Exalted Slam (AS / Res)',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.5,
        instructionEn: 'Use Omen of Greater Exaltation + Exalted Orb targeting Attack Speed, Flat Physical Damage, and Resistances.',
        instructionPt: 'Use Presságio da Exaltação Maior + Exalted buscando Attack Speed, Dano Físico Flat e Resistências.',
        stopConditionEn: 'Stop at 4 useful mods; +2 Melee + Life + 1 Res sells reliably mid-league.',
        stopConditionPt: 'Pare em 4 mods úteis; +2 Melee + Vida + 1 Res vende rápido na liga.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Even weak-slam +2 Melee + Life gloves resell cleanly to budget melee builds.',
        salvageNotePt: 'Mesmo com slam mediano, luvas +2 Melee + Vida revendem fácil para melee iniciantes.',
      },
    ],
  },
  {
    id: 'helmet-minion-es-mid',
    titleEn: 'Magic +2 Minion Tiara + Greater Essence of Enhancement',
    titlePt: 'Tiara Mágica +2 Lacaios + Essência de Defesa',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'IncreaseSocketedGemLevel',
    baseItemEn: 'Ancestral Tiara',
    minIlvl: 78,
    baseCostExaltedFallback: 35,
    targetModsEn: [
      '+2 to Level of all Minion Skills (Suffix T1, Bought on Magic Base)',
      'Guaranteed Energy Shield Prefix (Greater Essence of Enhancement)',
      'Elemental / Chaos Resistance (Suffix)',
    ],
    metaKeywords: ['minion', 'infernalist', 'lich', 'shaman', 'spirit-walker'],
    fallbackBuilds: ['Minion Army Infernalist', 'Minion Army Lich', 'Minion Army Shaman'],
    estimatedBaselineSellEx: 175,
    steps: [
      {
        order: 1,
        action: 'Buy Magic +2 Minion Tiara + Greater Essence of Enhancement',
        currencyId: 'essence-greater-enhancement',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy Magic ilvl 78+ Ancestral Tiara (pure ES) with +2 Minion Skills already on it, then apply Greater Essence of Enhancement to guarantee an Energy Shield prefix.',
        instructionPt: 'Compre uma Tiara Ancestral Mágica ilvl 78+ (ES puro) já com +2 Lacaios e aplique Essência Maior do Aprimoramento para garantir ES.',
        stopConditionEn: 'Deterministic Step 1 (100%); avoids hundreds of white-base rolls.',
        stopConditionPt: 'Passo 1 determinístico (100%); evita centenas de rolagens em base branca.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Deterministic upgrade — +2 Minion Tiara preserved.',
        salvageNotePt: 'Upgrade determinístico — Tiara +2 Lacaios preservada.',
      },
      {
        order: 2,
        action: 'Greater Exaltation + Exalted Slam (ES & Res)',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.48,
        instructionEn: 'Pair Omen of Greater Exaltation + Exalted Orb targeting second ES prefix and Elemental/Chaos Resistances.',
        instructionPt: 'Combine Presságio da Exaltação Maior + Exalted buscando segundo prefixo de ES e Resistências.',
        stopConditionEn: 'Stop slamming once ES passes 220+ with +2 Minion Skills; add 20% Quality before listing.',
        stopConditionPt: 'Pare assim que passar de 220+ ES junto com +2 Lacaios; coloque 20% Qualidade antes de anunciar.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Even mediocre +2 Minion ES helms liquidate fast for starter summoner budgets.',
        salvageNotePt: 'Mesmo elmos +2 Lacaios medianos vendem rápido para summoners iniciantes.',
      },
    ],
  },
  {
    id: 'shield-armour-pdr-titan',
    titleEn: 'High Armour + Phys DR Tower Shield',
    titlePt: 'Escudo Torreão Alta Armadura + Redução Física',
    tier: 'entry',
    entryStrategy: 'midgame',
    entryRarity: 'normal',
    baseItemEn: 'Tawhoan Tower Shield',
    minIlvl: 78,
    baseCostExaltedFallback: 2.5,
    targetModsEn: [
      'High % + Flat Armour (Prefix)',
      'Additional Physical Damage Reduction (Suffix T1-T2)',
      'Maximum Life & Resistances',
    ],
    metaKeywords: ['shield-wall', 'warbringer', 'titan', 'thorns'],
    fallbackBuilds: ['Shield Wall Titan', 'Shield Wall Warbringer', 'Thorns Ritualist'],
    estimatedBaselineSellEx: 72,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T3 % Armour)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'DefencesPercent',
        targetMaxTier: 3,
        fallbackHitChance: 0.08,
        instructionEn: 'Roll ilvl 78+ Tawhoan Tower Shields fishing for T1-T3 % Armour (Shield Wall scales directly off shield Armour).',
        instructionPt: 'Role Escudos Torreão Tawhoa ilvl 78+ buscando T1-T3 % Armadura (Shield Wall escala direto na Armadura do escudo).',
        stopConditionEn: 'Recycle bases without T1-T3 % Armour or T1 Flat Armour.',
        stopConditionPt: 'Recicle bases sem % Armadura T1-T3 ou Armadura Flat T1.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic shields; Salvage Bench any base with sockets/quality.',
        salvageNotePt: 'Reforja 3-para-1 nos escudos falhos; Bancada de Sucata se tiver engastes/qualidade.',
      },
      {
        order: 2,
        action: 'Regal + Exalted Slam',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 3,
        fallbackHitChance: 0.45,
        instructionEn: 'Regal and slam Exalted Orbs looking for Flat Armour, Life, Phys DR, and Resistances.',
        instructionPt: 'Aplique Regal e Exalted buscando Armadura Flat, Vida, Redução Física e Resistências.',
        stopConditionEn: 'Stop slamming once prefixes lock or total Armour exceeds 900+.',
        stopConditionPt: 'Pare quando fechar prefixos ou passar de 900+ de Armadura total.',
        salvageKind: 'disenchant',
        salvageNoteEn: 'Disenchant bricked shields for Regal Shards; Salvage Bench if quality > 0%.',
        salvageNotePt: 'Desencante escudos brickados por Regal Shards; Sucata se tiver qualidade.',
      },
    ],
  },
  {
    id: 'belt-life-chaos-res-mid',
    titleEn: 'High Life + Chaos/Ele Res Heavy Belt',
    titlePt: 'Cinto Pesado Alta Vida + Res Caos/Elemental',
    tier: 'entry',
    entryStrategy: 'midgame',
    entryRarity: 'normal',
    baseItemEn: 'Heavy Belt',
    minIlvl: 81,
    baseCostExaltedFallback: 2,
    targetModsEn: [
      '+130+ to maximum Life (Prefix T1-T3)',
      'Chaos Resistance (Suffix T1-T2)',
      'Dual Elemental Resistance & Armour',
    ],
    metaKeywords: ['titan', 'warbringer', 'earthshatter', 'eviscerate'],
    fallbackBuilds: ['Earthshatter Titan', 'Shield Wall Warbringer', 'Universal Life Builds'],
    estimatedBaselineSellEx: 64,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T3 Life)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'IncreasedLife',
        targetMaxTier: 3,
        fallbackHitChance: 0.1,
        instructionEn: 'Roll ilvl 81+ Heavy Belts with Transmute + Augment aiming for T1-T3 Maximum Life (or T1 Chaos Res).',
        instructionPt: 'Role Cintos Pesados ilvl 81+ com Transmute + Augment buscando Vida Máxima T1-T3 (ou Res Caos T1).',
        stopConditionEn: 'Recycle belts that roll below T3 Life without Chaos Resistance.',
        stopConditionPt: 'Recicle cintos abaixo de T3 Vida sem Resistência ao Caos.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic belts on the Reforging Bench.',
        salvageNotePt: 'Reforja 3-para-1 nos cintos mágicos falhos na Bancada de Reforja.',
      },
      {
        order: 2,
        action: 'Regal + Exalted Slam (Res)',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 3,
        fallbackHitChance: 0.5,
        instructionEn: 'Regal and slam Exalted Orbs aiming for Chaos Resistance and dual Elemental Resistances.',
        instructionPt: 'Use Regal e Exalted buscando Resistência ao Caos e duas Resistências Elementais.',
        stopConditionEn: 'Stop slamming once total resistances reach 70%+ alongside high Life.',
        stopConditionPt: 'Pare ao atingir 70%+ de resistências totais junto com Vida alta.',
        salvageKind: 'disenchant',
        salvageNoteEn: 'Disenchant weak rares for Regal Shards or vendor for Gold (Currency Exchange fees).',
        salvageNotePt: 'Desencante raros fracos por Regal Shards ou venda por Ouro para taxas do Mercado.',
      },
    ],
  },
  {
    id: 'ring-amethyst-chaos-res',
    titleEn: 'Amethyst Ring High Life + Dual Res',
    titlePt: 'Anel de Ametista Vida Alta + Resistências',
    tier: 'entry',
    entryStrategy: 'midgame',
    entryRarity: 'normal',
    baseItemEn: 'Amethyst Ring',
    minIlvl: 81,
    baseCostExaltedFallback: 3,
    targetModsEn: [
      'High Maximum Life or Mana (Prefix)',
      'Chaos Resistance + Elemental Resistances (Suffix)',
      'Attributes / Cast or Attack Damage',
    ],
    metaKeywords: ['lightning-arrow', 'earthshatter', 'minion', 'storm-mage'],
    fallbackBuilds: ['Universal Endgame Builds', 'Lightning Arrow Deadeye', 'Earthshatter Titan'],
    estimatedBaselineSellEx: 145,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T3 Chaos Res)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'ChaosResistance',
        targetMaxTier: 3,
        fallbackHitChance: 0.05,
        instructionEn: 'Roll ilvl 81+ Amethyst Rings targeting T1-T3 Chaos Resistance suffix (doubles down on the implicit).',
        instructionPt: 'Role Anéis de Ametista ilvl 81+ buscando sufixo de Resistência ao Caos T1-T3 (acumula com o implícito).',
        stopConditionEn: 'Recycle rings that miss T1-T3 Chaos Resistance or T1 All Attributes.',
        stopConditionPt: 'Recicle anéis que não baterem Res Caos T1-T3 ou T1 Todos Atributos.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Amethyst Rings (keeps ilvl 81+ base).',
        salvageNotePt: 'Reforja 3-para-1 nos Anéis de Ametista falhos (mantém ilvl 81+).',
      },
      {
        order: 2,
        action: 'Regal + Exalted Finish',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 3,
        fallbackHitChance: 0.45,
        instructionEn: 'Regal and slam Exalted Orbs looking for Life, Mana, Attributes, and Elemental Resistances.',
        instructionPt: 'Use Regal e Exalted buscando Vida, Mana, Atributos e Resistências Elementais.',
        stopConditionEn: 'List once total Chaos Res reaches 35%+ with Life/Res; sells quickly to almost every build.',
        stopConditionPt: 'Anuncie ao passar de 35%+ Res Caos total com Vida/Res; vende rápido para qualquer build.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell 3-mod Chaos Res rings cheaply to break even; Disenchant total bricks.',
        salvageNotePt: 'Venda anéis 3-mod com Res Caos barato para empatar; Desencante bricks totais.',
      },
    ],
  },

  // =========================================================================
  // 2. MAGIC BASE + GREATER / PERFECT ESSENCE ROUTES (HIGH CONSOLE LIQUIDITY!)
  // =========================================================================
  {
    id: 'boots-magic-35ms-essence-life',
    titleEn: 'Magic 35% MS Boots + Greater Essence of Body',
    titlePt: 'Bota Mágica 35% MS + Essência Maior de Vida',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'MovementVelocity',
    baseItemEn: 'Drakeskin Boots',
    minIlvl: 82,
    baseCostExaltedFallback: 45,
    targetModsEn: [
      '35% increased Movement Speed (Bought on Magic Base)',
      'Guaranteed High Maximum Life (Greater Essence of the Body)',
      'Dual Elemental / Chaos Resistance (Exalted Suffixes)',
    ],
    metaKeywords: ['lightning-arrow', 'deadeye', 'amazon', 'poisonburst'],
    fallbackBuilds: ['Lightning Arrow Deadeye', 'Lightning Spear Amazon'],
    estimatedBaselineSellEx: 195,
    steps: [
      {
        order: 1,
        action: 'Buy Magic 35% MS Base + Greater Essence of the Body',
        currencyId: 'essence-greater-body',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Skip 70+ white-base clicks: buy a Magic ilvl 82+ Drakeskin Boots already rolled with 35% MS, then apply Greater Essence of the Body to upgrade to Rare with guaranteed Life.',
        instructionPt: 'Pule 70+ cliques em base branca: compre uma Bota Mágica ilvl 82+ já com 35% MS e aplique Essência Maior do Corpo para virar Rara garantindo Vida.',
        stopConditionEn: 'Deterministic step (100%): verify on Trade that Magic 35% MS base + Essence stays well below finished 35% MS + Life + Res price.',
        stopConditionPt: 'Passo determinístico (100%): confira no Trade se Base Mágica 35% MS + Essência fica abaixo da bota pronta.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Deterministic upgrade — zero wasted bases at Step 1.',
        salvageNotePt: 'Upgrade determinístico — zero bases desperdiçadas no Passo 1.',
      },
      {
        order: 2,
        action: 'Dextral Exaltation + Exalted Suffixes (Any 2 Res)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.55,
        instructionEn: 'Pair Omen of Dextral Exaltation + Exalted Orb (or regular Exalts) to fill suffixes targeting any 2 Elemental/Chaos Resistances or Attributes.',
        instructionPt: 'Combine Presságio da Exaltação Dextral + Exalted (ou Exalted normal) para preencher sufixos com quaisquer 2 Resistências ou Atributos.',
        stopConditionEn: 'If suffixes roll low-tier, do NOT waste Chaos/Annul — list the 35% MS + Life pair to recover base cost.',
        stopConditionPt: 'Se os sufixos vierem baixos, NÃO gaste Chaos/Annul — venda a bota 35% MS + Vida para recuperar o custo.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Even weak-suffix 35% MS + Life boots resell cleanly on Trade (~40-60 Ex).',
        salvageNotePt: 'Mesmo com sufixos fracos, botas 35% MS + Vida revendem fácil no Trade (~40-60 Ex).',
      },
    ],
  },
  {
    id: 'boots-magic-35ms-essence-es',
    titleEn: 'Magic 35% MS Sandals + Greater Essence of Enhancement',
    titlePt: 'Sandália Mágica 35% MS + Essência Maior de Defesa',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'MovementVelocity',
    baseItemEn: 'Sekhema Sandals',
    minIlvl: 82,
    baseCostExaltedFallback: 60,
    targetModsEn: [
      '35% increased Movement Speed (Bought on Magic Base)',
      'Guaranteed High Energy Shield (Greater Essence of Enhancement)',
      'Elemental / Chaos Resistance (Suffixes)',
    ],
    metaKeywords: ['lich', 'storm-mage', 'infernalist', 'essence-drain'],
    fallbackBuilds: ['Storm Mage Lich', 'Minion Army Lich', 'Essence Drain Lich'],
    estimatedBaselineSellEx: 230,
    steps: [
      {
        order: 1,
        action: 'Buy Magic 35% MS Sandals + Greater Essence of Enhancement',
        currencyId: 'essence-greater-enhancement',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy Magic ilvl 82+ Sekhema Sandals with 35% MS already on it, then apply Greater Essence of Enhancement to guarantee an Energy Shield prefix on Rare upgrade.',
        instructionPt: 'Compre Sandálias de Sekhema Mágicas ilvl 82+ já com 35% MS e aplique Essência Maior do Aprimoramento para garantir ES ao virar Rara.',
        stopConditionEn: 'Deterministic upgrade (100%); inspect resulting ES tier before committing Omens.',
        stopConditionPt: 'Upgrade determinístico (100%); avalie o tier de ES obtido antes de gastar Presságios.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Deterministic Step 1 — no base loss.',
        salvageNotePt: 'Passo 1 determinístico — sem perda de base.',
      },
      {
        order: 2,
        action: 'Greater Exaltation + Exalted Finish',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.5,
        instructionEn: 'Use Omen of Greater Exaltation + Exalted Orb to add two affixes chasing second ES prefix + Resistances.',
        instructionPt: 'Use Presságio da Exaltação Maior + Exalted para adicionar dois afixos buscando segundo ES + Resistências.',
        stopConditionEn: 'Stop slamming if 2 dead suffixes land; sell 35% MS + ES boots to recover investment.',
        stopConditionPt: 'Pare se vierem 2 sufixos mortos; venda as sandálias 35% MS + ES para recuperar o investimento.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: '35% MS Sekhema Sandals hold strong floor resale value even on mediocre slams.',
        salvageNotePt: 'Sandálias Sekhema 35% MS mantêm bom piso de revenda mesmo em slams medianos.',
      },
    ],
  },
  {
    id: 'wand-magic-plus4-essence',
    titleEn: 'Magic +4 Elemental Wand + Greater Essence of Sorcery',
    titlePt: 'Varinha Mágica +4 Elemental + Essência de Feitiçaria',
    tier: 'intermediate',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'IncreaseSocketedGemLevel',
    baseItemEn: 'Attuned Wand',
    minIlvl: 80,
    baseCostExaltedFallback: 140,
    targetModsEn: [
      '+4 to Level of all Lightning/Fire/Cold/Chaos Spell Skills (Bought on Magic Base)',
      'Guaranteed Caster Mod (Greater Essence of Sorcery)',
      'Increased Cast Speed / Spell Crit (Suffix)',
    ],
    metaKeywords: ['storm-mage', 'lich', 'essence-drain', 'sorceress'],
    fallbackBuilds: ['Storm Mage Lich', 'Essence Drain Lich', 'Spark Archmage'],
    estimatedBaselineSellEx: 520,
    steps: [
      {
        order: 1,
        action: 'Buy Magic +4 Wand + Greater Essence of Sorcery',
        currencyId: 'essence-greater-sorcery',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy a Magic ilvl 80+ Attuned Wand with +4 to a meta spell school (Lightning/Cold/Fire/Chaos), then apply Greater Essence of Sorcery to guarantee a Spell/Mana modifier when upgrading to Rare.',
        instructionPt: 'Compre uma Varinha Ajustada Mágica ilvl 80+ já com +4 de escola meta (Raio/Gelo/Fogo/Caos) e aplique Essência Maior da Feitiçaria para garantir mod de Caster ao virar Rara.',
        stopConditionEn: 'Deterministic upgrade (100%): verify Magic +4 base price on Trade before buying.',
        stopConditionPt: 'Upgrade determinístico (100%): confira o preço da base mágica +4 no Trade antes de comprar.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'No base destroyed in Step 1.',
        salvageNotePt: 'Nenhuma base destruída no Passo 1.',
      },
      {
        order: 2,
        action: 'Greater + Dextral Exaltation (Cast Speed / Crit)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.45,
        instructionEn: 'Use Omen of Dextral Exaltation + Exalted Orbs to target Cast Speed and Spell Critical Hit Chance suffixes.',
        instructionPt: 'Use Presságio da Exaltação Dextral + Exalted Orbs buscando sufixos de Cast Speed e Crítico Mágico.',
        stopConditionEn: 'List any +4 Wand with 1+ usable caster suffix immediately; never vendor a +4 Wand.',
        stopConditionPt: 'Anuncie qualquer Varinha +4 com 1+ sufixo útil; nunca jogue fora uma Varinha +4.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Even bricked +4 Wands recover 50-75% of base cost on Trade.',
        salvageNotePt: 'Mesmo Varinhas +4 com slam fraco recuperam 50-75% do custo no Trade.',
      },
    ],
  },
  {
    id: 'focus-magic-es-essence',
    titleEn: 'Magic T1 Flat ES Focus + Greater Essence of Enhancement',
    titlePt: 'Foco Mágico T1 ES Flat + Essência de Aprimoramento',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'BaseLocalDefences',
    baseItemEn: 'Tasalian Focus',
    minIlvl: 82,
    baseCostExaltedFallback: 35,
    targetModsEn: [
      'T1 Flat +# Maximum Energy Shield (Bought on Magic Base — avoids % ES collision)',
      'Guaranteed % Increased Energy Shield Prefix (Greater Essence of Enhancement)',
      'Increased Cast Speed / Spell Crit / +1 Spell Skills',
    ],
    metaKeywords: ['storm-mage', 'essence-drain', 'spark', 'sorceress'],
    fallbackBuilds: ['Storm Mage Lich', 'Essence Drain Lich', 'Spark Archmage'],
    estimatedBaselineSellEx: 210,
    steps: [
      {
        order: 1,
        action: 'Buy Magic T1 Flat ES Focus + Greater Essence of Enhancement',
        currencyId: 'essence-greater-enhancement',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy a Magic ilvl 82+ Tasalian Focus with T1 Flat +# ES (NOT % ES, since Greater Essence of Enhancement adds the % Energy Shield prefix) and apply Greater Essence of Enhancement.',
        instructionPt: 'Compre um Foco Tasaliano Mágico ilvl 82+ com T1 ES Flat (+# ES, NÃO % ES, pois a Essência Maior do Aprimoramento adiciona justamente o prefixo de % ES) e aplique a Essência.',
        stopConditionEn: 'Deterministic upgrade (100%): combines Flat ES + % ES with zero modGroup collision.',
        stopConditionPt: 'Upgrade determinístico (100%): combina ES Flat + % ES sem colisão de grupo de mod.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Zero base loss on Step 1.',
        salvageNotePt: 'Zero perda de base no Passo 1.',
      },
      {
        order: 2,
        action: 'Dextral Exaltation (Cast Speed / Spell Crit)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.45,
        instructionEn: 'Pair Omen of Dextral Exaltation + Exalted Orb aiming for Cast Speed, Spell Crit, or Chaos Resistance.',
        instructionPt: 'Combine Presságio da Exaltação Dextral + Exalted buscando Cast Speed, Crítico Mágico ou Res Caos.',
        stopConditionEn: 'Stop slamming once 300+ ES with 1-2 caster/resistance suffixes lands.',
        stopConditionPt: 'Pare ao fechar 300+ ES com 1-2 sufixos de caster ou resistência.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell mid-roll 260+ ES focuses cheaply to recycle capital.',
        salvageNotePt: 'Revenda focos medianos de 260+ ES barato para girar o capital.',
      },
    ],
  },
  {
    id: 'bow-magic-phys-essence',
    titleEn: 'Magic High % Phys Bow + Greater Essence of Abrasion',
    titlePt: 'Arco Mágico % Físico + Essência Maior de Abrasão',
    tier: 'intermediate',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'LocalPhysicalDamagePercent',
    baseItemEn: 'Gemini Bow',
    minIlvl: 82,
    baseCostExaltedFallback: 120,
    targetModsEn: [
      'T1-T2 % Increased Physical Damage (Bought on Magic Base)',
      'Guaranteed Flat Physical Damage (Greater Essence of Abrasion)',
      'Attack Speed / Crit Chance / +4 Projectile Skills (Suffix)',
    ],
    metaKeywords: ['lightning-arrow', 'deadeye', 'poisonburst'],
    fallbackBuilds: ['Lightning Arrow Deadeye', 'Poisonburst Acolyte'],
    estimatedBaselineSellEx: 560,
    steps: [
      {
        order: 1,
        action: 'Buy Magic % Phys Bow + Greater Essence of Abrasion',
        currencyId: 'essence-greater-abrasion',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy a Magic ilvl 82+ Gemini Bow with 140%+ Physical Damage and apply Greater Essence of Abrasion to guarantee Added Physical Damage on Rare upgrade.',
        instructionPt: 'Compre um Arco Gêmeo Mágico ilvl 82+ com 140%+ Dano Físico e aplique Essência Maior da Abrasão para garantir Dano Físico Flat ao virar Raro.',
        stopConditionEn: 'Deterministic step (100%); check resulting combined pDPS before investing Omens.',
        stopConditionPt: 'Passo determinístico (100%); confira o pDPS combinado antes de gastar Presságios.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Deterministic upgrade — zero lost bases.',
        salvageNotePt: 'Upgrade determinístico — sem perda de base.',
      },
      {
        order: 2,
        action: 'Greater + Dextral Exaltation (AS / Crit / +Proj)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.4,
        instructionEn: 'Use Omen of Dextral Exaltation + Exalted Orbs to hit Attack Speed, Critical Hit Chance, or +Projectile Skills.',
        instructionPt: 'Use Presságio da Exaltação Dextral + Exalted Orbs buscando Attack Speed, Crítico ou +Habilidades de Projétil.',
        stopConditionEn: 'Socket Iron Runes (20% Quality via Salvage-sourced Whetstones) before listing to boost listed pDPS.',
        stopConditionPt: 'Coloque 20% Qualidade e Runas de Ferro antes de anunciar para maximizar o pDPS exibido no Trade.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Even weak-suffix high-pDPS Gemini Bows resell readily to mid-game Deadeyes.',
        salvageNotePt: 'Mesmo com sufixos fracos, Arcos Gêmeos de pDPS alto revendem fácil para Deadeyes.',
      },
    ],
  },
  {
    id: 'crossbow-magic-phys-essence',
    titleEn: 'Magic % Phys Crossbow + Greater Essence of Abrasion',
    titlePt: 'Besta Mágica % Físico + Essência de Abrasão',
    tier: 'intermediate',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'LocalPhysicalDamagePercent',
    baseItemEn: 'Siege Crossbow',
    minIlvl: 81,
    baseCostExaltedFallback: 75,
    targetModsEn: [
      'T1-T2 % Increased Physical Damage (Bought on Magic Base)',
      'Guaranteed Flat Physical Damage (Greater Essence of Abrasion)',
      '+4/+5 Projectile Skills or Attack Speed / Crit (Suffix)',
    ],
    metaKeywords: ['permafrost-bolt', 'witchhunter', 'stormblast', 'tactician', 'grenade'],
    fallbackBuilds: ['Permafrost Bolt Witchhunter', 'Stormblast Bolts Tactician'],
    estimatedBaselineSellEx: 380,
    steps: [
      {
        order: 1,
        action: 'Buy Magic % Phys Crossbow + Greater Essence of Abrasion',
        currencyId: 'essence-greater-abrasion',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy a Magic ilvl 81+ Siege Crossbow with high % Physical Damage and apply Greater Essence of Abrasion for guaranteed Flat Physical Damage.',
        instructionPt: 'Compre uma Besta de Cerco Mágica ilvl 81+ com % Dano Físico alto e aplique Essência Maior da Abrasão para garantir Dano Físico Flat.',
        stopConditionEn: 'Deterministic upgrade (100%); high flat + % Phys Crossbows already hold strong value.',
        stopConditionPt: 'Upgrade determinístico (100%); Bestas com % + Flat Físico já mantêm ótimo piso de valor.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Zero base loss on Step 1.',
        salvageNotePt: 'Zero perda de base no Passo 1.',
      },
      {
        order: 2,
        action: 'Greater Exaltation + Exalted Slam',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.42,
        instructionEn: 'Slam with Omen of Greater Exaltation + Exalted Orb targeting Elemental/Hybrid Phys prefix and +Projectile Skills / Attack Speed.',
        instructionPt: 'Use Presságio da Exaltação Maior + Exalted buscando prefixo híbrido/elemental e +Projétil ou Attack Speed.',
        stopConditionEn: 'Stop at 5+ affixes; apply Whetstones + Iron Runes before pricing on Trade.',
        stopConditionPt: 'Pare em 5+ afixos; aplique 20% Qualidade e Runas de Ferro antes de precificar.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Liquidate mid-tier high-pDPS crossbows to Witchhunter/Tactician players.',
        salvageNotePt: 'Liquide bestas medianas de pDPS alto para jogadores de Witchhunter/Tactician.',
      },
    ],
  },
  {
    id: 'spear-magic-phys-essence',
    titleEn: 'Magic % Phys Spear + Greater Essence of Abrasion',
    titlePt: 'Lança Mágica % Físico + Essência de Abrasão',
    tier: 'intermediate',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'LocalPhysicalDamagePercent',
    baseItemEn: 'Grand Spear',
    minIlvl: 81,
    baseCostExaltedFallback: 70,
    targetModsEn: [
      'T1-T2 % Increased Physical Damage (Bought on Magic Base)',
      'Guaranteed Flat Physical Damage (Greater Essence of Abrasion)',
      'Attack Speed / Crit Chance / +4 Projectile or Melee Skills (Suffix)',
    ],
    metaKeywords: ['lightning-spear', 'amazon', 'spear', 'huntress'],
    fallbackBuilds: ['Lightning Spear Amazon', 'Spear Huntress'],
    estimatedBaselineSellEx: 360,
    steps: [
      {
        order: 1,
        action: 'Buy Magic % Phys Spear + Greater Essence of Abrasion',
        currencyId: 'essence-greater-abrasion',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy a Magic ilvl 81+ Grand Spear (or Akoyan Spear) with high % Physical Damage and apply Greater Essence of Abrasion.',
        instructionPt: 'Compre uma Lança Imponente Mágica ilvl 81+ com % Dano Físico alto e aplique Essência Maior da Abrasão.',
        stopConditionEn: 'Deterministic upgrade (100%); check combined pDPS before investing Omens.',
        stopConditionPt: 'Upgrade determinístico (100%); avalie o pDPS resultante antes de usar Presságios.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Deterministic Step 1 — no base destroyed.',
        salvageNotePt: 'Passo 1 determinístico — nenhuma base destruída.',
      },
      {
        order: 2,
        action: 'Dextral Exaltation (Attack Speed / Crit / +4 Skills)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.42,
        instructionEn: 'Use Omen of Dextral Exaltation + Exalted Orbs aiming for high Attack Speed, Critical Hit Chance, or +4 Projectile/Melee Skills.',
        instructionPt: 'Use Presságio da Exaltação Dextral + Exalted buscando Attack Speed alto, Crítico ou +4 Projétil/Melee.',
        stopConditionEn: 'Stop slamming once suffixes fill; Lightning Spear Amazons pay well for high Crit + AS spears.',
        stopConditionPt: 'Pare ao preencher sufixos; Amazons de Lightning Spear pagam muito bem por lanças com Crítico + AS.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Liquidate mediocre-suffix high-pDPS spears cheaply on Trade.',
        salvageNotePt: 'Liquide lanças de pDPS alto com sufixos fracos no Trade.',
      },
    ],
  },
  {
    id: 'sceptre-magic-minion-essence',
    titleEn: 'Magic +4 Minion Sceptre + Greater Essence of Command',
    titlePt: 'Cetro Mágico +4 Lacaios + Essência Maior do Comando',
    tier: 'intermediate',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'IncreaseSocketedGemLevel',
    baseItemEn: 'Rattling Sceptre',
    minIlvl: 78,
    baseCostExaltedFallback: 110,
    targetModsEn: [
      '+4 to Level of all Minion Skills (Prefix T1, Bought on Magic Base)',
      'Guaranteed Allies in Presence Deal (75–89)% Increased Damage (Greater Essence of Command)',
      '% Increased Spirit (Prefix) & Allies Attack/Cast Speed (Suffix)',
    ],
    metaKeywords: ['minion', 'infernalist', 'lich', 'shaman', 'spirit-walker'],
    fallbackBuilds: ['Minion Army Infernalist', 'Minion Army Lich', 'Minion Army Spirit Walker'],
    estimatedBaselineSellEx: 490,
    steps: [
      {
        order: 1,
        action: 'Buy Magic +4 Minion Sceptre + Greater Essence of Command',
        currencyId: 'essence-greater-command',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy a Magic ilvl 78+ Rattling Sceptre with +4 Minion Skills prefix, then apply Greater Essence of Command to guarantee Allies in Presence deal (75–89)% increased Damage on Rare upgrade.',
        instructionPt: 'Compre um Cetro Chocalhante Mágico ilvl 78+ com prefixo +4 Habilidades de Lacaios e aplique Essência Maior do Comando para garantir (75–89)% Dano de Aliados ao virar Raro.',
        stopConditionEn: 'Deterministic upgrade (100%): combines +4 Minion Skills + Ally Damage prefix with 1 open prefix left for % Spirit.',
        stopConditionPt: 'Upgrade determinístico (100%): combina +4 Lacaios + Dano de Aliados deixando 1 prefixo aberto para % Espírito.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Deterministic upgrade — +4 Minion Sceptre preserved.',
        salvageNotePt: 'Upgrade determinístico — Cetro +4 Lacaios preservado.',
      },
      {
        order: 2,
        action: 'Sinistral Exaltation (% Spirit Prefix)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        salvageRecoveryRate: 0.6,
        fallbackHitChance: 0.42,
        instructionEn: 'Pair Omen of Sinistral Exaltation + Exalted Orb to chase % Increased Spirit as the 3rd prefix, then finish open suffixes.',
        instructionPt: 'Combine Presságio da Exaltação Sinistral + Exalted buscando % Espírito no 3º prefixo, depois finalize sufixos.',
        stopConditionEn: 'Never vendor a +4 Minion + Ally Damage Sceptre; even without % Spirit it sells fast to minion builds.',
        stopConditionPt: 'Nunca descarte um Cetro +4 Lacaios + Dano de Aliados; mesmo sem % Espírito ele vende rápido para builds de minions.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Resell +4 Minion + Ally Damage Sceptres with missed slams to recover 60-80% of capital.',
        salvageNotePt: 'Revenda Cetros +4 Lacaios + Dano de Aliados com slam mediano para recuperar 60-80% do capital.',
      },
    ],
  },
  {
    id: 'body-es-magic-essence',
    titleEn: 'Magic T1 Flat ES Robe + Greater Essence of Enhancement',
    titlePt: 'Armadura Mágica T1 ES Flat + Essência de Aprimoramento',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'BaseLocalDefences',
    baseItemEn: 'Feathered Raiment',
    minIlvl: 82,
    baseCostExaltedFallback: 55,
    targetModsEn: [
      'T1 Flat +# Maximum Energy Shield (Bought on Magic Base — avoids % ES collision)',
      'Guaranteed % Increased Energy Shield Prefix (Greater Essence of Enhancement)',
      'High Spirit (Prefix) or Dual Resistances (Suffix)',
    ],
    metaKeywords: ['storm-mage', 'essence-drain', 'spark', 'lich'],
    fallbackBuilds: ['Storm Mage Lich', 'Essence Drain Lich', 'Minion Army Lich'],
    estimatedBaselineSellEx: 240,
    steps: [
      {
        order: 1,
        action: 'Buy Magic T1 Flat ES Robe + Greater Essence of Enhancement',
        currencyId: 'essence-greater-enhancement',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy a Magic ilvl 82+ Feathered Raiment (pure ES) with T1 Flat +# ES (NOT % ES, because Greater Essence of Enhancement adds the % ES prefix) and apply the Essence.',
        instructionPt: 'Compre uma Indumentária Emplumada Mágica ilvl 82+ (ES puro) com T1 ES Flat (+# ES, NÃO % ES, pois a Essência adiciona o % ES) e aplique Essência Maior do Aprimoramento.',
        stopConditionEn: 'Deterministic upgrade (100%): combines Flat ES + % ES cleanly; 600+ ES enters high-profit territory.',
        stopConditionPt: 'Upgrade determinístico (100%): combina ES Flat + % ES sem colisão; 600+ ES entra em faixa de alto lucro.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Zero base loss on Step 1.',
        salvageNotePt: 'Zero perda de base no Passo 1.',
      },
      {
        order: 2,
        action: 'Sinistral + Exalted Finish (Spirit / ES / Res)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.45,
        instructionEn: 'Use Omen of Sinistral Exaltation + Exalted Orb for a 3rd ES/Spirit prefix, then slam suffixes for Resistances.',
        instructionPt: 'Use Presságio da Exaltação Sinistral + Exalted para o 3º prefixo de ES/Espírito, e finalize sufixos com Resistências.',
        stopConditionEn: 'Add 20% Quality (Armorer Scrap) + sockets (Artificer Orb) before pricing to show true ES.',
        stopConditionPt: 'Aplique 20% Qualidade + 2 engastes antes de anunciar para mostrar o ES real no Trade.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: '500+ ES chests resell cleanly; Salvage Bench only if bricked with 20% quality/sockets.',
        salvageNotePt: 'Peitorais 500+ ES revendem fácil; Bancada de Sucata só se brickar com qualidade/engastes.',
      },
    ],
  },
  {
    id: 'body-ev-es-magic-essence',
    titleEn: 'Magic T1 EV/ES Garb + Greater Essence of Body',
    titlePt: 'Armadura EV/ES Mágica + Essência Maior de Vida',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'DefencesPercent',
    baseItemEn: 'Austere Garb',
    minIlvl: 82,
    baseCostExaltedFallback: 45,
    targetModsEn: [
      'T1 % Evasion and Energy Shield (Bought on Magic Base)',
      'Guaranteed High Life (Greater Essence of the Body)',
      'Spirit (Prefix) & Dual Resistances (Suffix)',
    ],
    metaKeywords: ['monk', 'infiltrator', 'freezing-trap', 'deadeye'],
    fallbackBuilds: ['Freezing Trap Infiltrator', 'Invoker Monk', 'Lightning Arrow Deadeye'],
    estimatedBaselineSellEx: 195,
    steps: [
      {
        order: 1,
        action: 'Buy Magic T1 EV/ES Garb + Greater Essence of the Body',
        currencyId: 'essence-greater-body',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy Magic ilvl 82+ Austere Garb (EV/ES hybrid) with T1 % EV/ES and apply Greater Essence of the Body for guaranteed Life.',
        instructionPt: 'Compre uma Vestimenta Austera Mágica ilvl 82+ (EV/ES) com T1 % EV/ES e aplique Essência Maior do Corpo para garantir Vida.',
        stopConditionEn: 'Deterministic Step 1 (100%).',
        stopConditionPt: 'Passo 1 determinístico (100%).',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Zero base loss on Step 1.',
        salvageNotePt: 'Zero perda de base no Passo 1.',
      },
      {
        order: 2,
        action: 'Greater Exaltation + Exalted Slam',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.45,
        instructionEn: 'Pair Omen of Greater Exaltation + Exalted Orb targeting Flat EV/ES or Spirit prefix and Elemental/Chaos Resistances.',
        instructionPt: 'Combine Presságio da Exaltação Maior + Exalted buscando EV/ES Flat ou Espírito + Resistências.',
        stopConditionEn: 'Stop slamming once 4+ strong mods land; Invoker/Shadow builds need high EV/ES chests.',
        stopConditionPt: 'Pare em 4+ mods fortes; builds de Monk/Shadow pagam bem por peitorais EV/ES altos.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell mid-roll EV/ES + Life chests cheaply to recover currency.',
        salvageNotePt: 'Revenda peitorais EV/ES + Vida medianos barato para recuperar caixa.',
      },
    ],
  },
  {
    id: 'mace-2h-magic-phys-essence',
    titleEn: 'Magic % Phys 2H Maul + Greater Essence of Abrasion',
    titlePt: 'Marreta 2M Mágica % Físico + Essência de Abrasão',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'LocalPhysicalDamagePercent',
    baseItemEn: 'Ruination Maul',
    minIlvl: 82,
    baseCostExaltedFallback: 50,
    targetModsEn: [
      'T1-T2 % Physical Damage (Bought on Magic Base)',
      'Guaranteed Flat Physical Damage (Greater Essence of Abrasion)',
      '+5 to Level of all Melee Skills / Attack Speed (Suffix)',
    ],
    metaKeywords: ['earthshatter', 'titan', 'earthquake', 'warbringer'],
    fallbackBuilds: ['Earthshatter Titan', 'Earthquake Titan'],
    estimatedBaselineSellEx: 255,
    steps: [
      {
        order: 1,
        action: 'Buy Magic % Phys Maul + Greater Essence of Abrasion',
        currencyId: 'essence-greater-abrasion',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy Magic ilvl 82+ Ruination Maul with 145%+ Physical Damage and apply Greater Essence of Abrasion to guarantee Flat Physical Damage.',
        instructionPt: 'Compre uma Marreta da Ruína Mágica ilvl 82+ com 145%+ Dano Físico e aplique Essência Maior da Abrasão para garantir Dano Físico Flat.',
        stopConditionEn: 'Deterministic upgrade (100%); check pDPS before spending Omens.',
        stopConditionPt: 'Upgrade determinístico (100%); verifique o pDPS antes de gastar Presságios.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'No base destroyed in Step 1.',
        salvageNotePt: 'Nenhuma base destruída no Passo 1.',
      },
      {
        order: 2,
        action: 'Dextral Exaltation (+Melee Skills / Attack Speed)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.42,
        instructionEn: 'Use Omen of Dextral Exaltation + Exalted Orbs aiming for +4/+5 Melee Skills, Attack Speed, or Reduced Attribute Requirements.',
        instructionPt: 'Use Presságio da Exaltação Dextral + Exalted buscando +4/+5 Melee, Attack Speed ou Redução de Requisitos.',
        stopConditionEn: 'Apply 20% Quality + Iron Runes before listing; huge pDPS bump on 2H Mauls.',
        stopConditionPt: 'Aplique 20% Qualidade + Runas de Ferro antes de anunciar; aumenta muito o pDPS visível.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Mid-tier high-pDPS Mauls sell reliably to Titan players.',
        salvageNotePt: 'Marretas de pDPS alto vendem com liquidez constante para Titans.',
      },
    ],
  },
  {
    id: 'gloves-ev-es-magic-as',
    titleEn: 'Magic T1 Attack Speed Wraps + Greater Essence of Body',
    titlePt: 'Luvas Mágicas T1 Attack Speed + Essência de Vida',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'IncreasedAttackSpeed',
    baseItemEn: 'Secured Wraps',
    minIlvl: 78,
    baseCostExaltedFallback: 25,
    targetModsEn: [
      'T1 Increased Attack Speed (Bought on Magic Base)',
      'Guaranteed Maximum Life (Greater Essence of the Body)',
      'Flat Attack Damage (Prefix) & Resistances / +2 Melee (Suffix)',
    ],
    metaKeywords: ['lightning-arrow', 'lightning-spear', 'monk', 'eviscerate'],
    fallbackBuilds: ['Lightning Arrow Deadeye', 'Lightning Spear Amazon', 'Invoker Monk'],
    estimatedBaselineSellEx: 145,
    steps: [
      {
        order: 1,
        action: 'Buy Magic T1 AS Wraps + Greater Essence of the Body',
        currencyId: 'essence-greater-body',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy Magic ilvl 78+ Secured Wraps (EV/ES) with T1 Attack Speed (14-16%) and apply Greater Essence of the Body for guaranteed Life.',
        instructionPt: 'Compre Ataduras Firmes Mágicas ilvl 78+ (EV/ES) com T1 Attack Speed (14-16%) e aplique Essência Maior do Corpo para garantir Vida.',
        stopConditionEn: 'Deterministic upgrade (100%).',
        stopConditionPt: 'Upgrade determinístico (100%).',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Zero base loss on Step 1.',
        salvageNotePt: 'Zero perda de base no Passo 1.',
      },
      {
        order: 2,
        action: 'Greater Exaltation + Exalted Slam',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.45,
        instructionEn: 'Use Omen of Greater Exaltation + Exalted Orb hunting Flat Added Damage to Attacks and Elemental/Chaos Resistances.',
        instructionPt: 'Use Presságio da Exaltação Maior + Exalted buscando Dano Flat para Ataques e Resistências.',
        stopConditionEn: 'Stop slamming once 4+ useful attack/defence mods land.',
        stopConditionPt: 'Pare ao atingir 4+ mods úteis de ataque e defesa.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Resell 3-mod AS + Life gloves cheaply; Disenchant zero-res bricks.',
        salvageNotePt: 'Revenda luvas 3-mod AS + Vida barato; Desencante bricks sem resistência.',
      },
    ],
  },

  // =========================================================================
  // 3. INTERMEDIATE & HIGH-END OMEN / ENDGAME META CRAFTS
  // =========================================================================
  {
    id: 'wand-plus-spell-skills',
    titleEn: 'Wand +4 School / +3 All Spell Skills (Omen Route)',
    titlePt: 'Varinha +4 Escola / +3 Todas Magias (Rota Presságio)',
    tier: 'intermediate',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Attuned Wand',
    minIlvl: 80,
    baseCostExaltedFallback: 10,
    targetModsEn: [
      '+4 to Level of all Lightning/Fire/Cold/Chaos Spell Skills or +3 All (Prefix)',
      'More Spell Damage / Gain Extra Elemental Damage (Prefix)',
      'Increased Cast Speed / Spell Crit (Suffix)',
    ],
    metaKeywords: ['storm-mage', 'lich', 'essence-drain', 'sorceress'],
    fallbackBuilds: ['Storm Mage Lich', 'Essence Drain Lich', 'Spark Archmage'],
    estimatedBaselineSellEx: 1150,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (+4 School / +3 All Prefix)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'IncreaseSocketedGemLevel',
        targetModLabelContains:
          'Lightning Spell Skills|Fire Spell Skills|Cold Spell Skills|Chaos Spell Skills|all Spell Skills',
        targetMaxTier: 1,
        fallbackHitChance: 0.018,
        instructionEn: 'Patch 1.0 rule: Wand Spell Levels are PREFIXES capped at +4 (specific school, ilvl 75+) and +3 (All Spells, ilvl 60+). Roll ilvl 80+ Attuned Wands keeping any of the 5 top-tier variants.',
        instructionPt: 'Patch 1.0: +Nível de Magias em Varinhas são PREFIXOS (teto +4 escola específica ilvl 75+ e +3 Todas ilvl 60+). Role Varinhas Ajustadas ilvl 80+ aceitando qualquer das 5 variantes T1.',
        stopConditionEn: 'Recycle bases that miss +4 school / +3 all Spell Skills.',
        stopConditionPt: 'Recicle bases que não baterem +4 escola ou +3 Todas Magias.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Attuned Wands to cut net base spend by 33%.',
        salvageNotePt: 'Reforja 3-para-1 nas Varinhas mágicas falhas reduz em 33% o gasto de bases.',
      },
      {
        order: 2,
        action: 'Regal + Omen of Greater Exaltation',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.35,
        instructionEn: 'Apply Regal Orb. If it hits Spell Damage, Extra Damage, Cast Speed, or Crit, pair Omen of Greater Exaltation + Exalted Orb.',
        instructionPt: 'Aplique Regal Orb. Se vier Spell Damage, Dano Extra, Cast Speed ou Crítico, use Presságio da Exaltação Maior + Exalted.',
        stopConditionEn: 'If Regal misses on a +3 wand, liquidate immediately to recover capital.',
        stopConditionPt: 'Se o Regal vier ruim numa +3, venda como está para recuperar o caixa.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell bricked +3/+4 Wands as crafting bases on Trade (never vendor).',
        salvageNotePt: 'Venda Varinhas +3/+4 brickadas como base de craft no Trade (nunca venda no NPC).',
      },
      {
        order: 3,
        action: 'Finish Suffixes (Dextral Exaltation)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 2,
        resetsToStep1OnFail: true,
        salvageRecoveryRate: 0.55,
        fallbackHitChance: 0.45,
        instructionEn: 'Close open suffixes with 1-2 Omen of Dextral Exaltation + Exalted Orbs targeting Cast Speed, Spell Crit, or Mana Regen.',
        instructionPt: 'Feche sufixos abertos com 1-2 Presságios da Exaltação Dextral + Exalted buscando Cast Speed, Crítico Mágico ou Regen de Mana.',
        stopConditionEn: 'Compare on PoE 2 Trade against +4 school / +3 all listings with matching Cast Speed.',
        stopConditionPt: 'Compare no Trade oficial com varinhas +4 da mesma escola e Cast Speed equivalente.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Even imperfect-suffix +4 Wands recover 55-75% of capital on Trade; never vendor.',
        salvageNotePt: 'Mesmo com sufixos medianos, Varinhas +4 recuperam 55-75% do capital no Trade; nunca jogue fora.',
      },
    ],
  },
  {
    id: 'focus-es-spell-crit',
    titleEn: 'High ES + +1 Spell + Crit Tasalian Focus',
    titlePt: 'Foco Tasaliano Alto ES + +1 Magias + Crítico',
    tier: 'intermediate',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Tasalian Focus',
    minIlvl: 82,
    baseCostExaltedFallback: 12,
    targetModsEn: [
      'High Flat + % Energy Shield (Prefix)',
      '+1 to Level of all Spell Skills (Prefix — Patch 1.0 Focus cap)',
      'Increased Cast Speed / Spell Crit Chance (Suffix)',
    ],
    metaKeywords: ['storm-mage', 'lich', 'essence-drain'],
    fallbackBuilds: ['Storm Mage Lich', 'Essence Drain Lich', 'Spark Archmage'],
    estimatedBaselineSellEx: 760,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T3 % ES)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'DefencesPercent',
        targetMaxTier: 3,
        fallbackHitChance: 0.06,
        instructionEn: 'Roll ilvl 82+ Tasalian Focus bases for T1-T3 % Energy Shield (or +1 Spell Skills prefix).',
        instructionPt: 'Role bases Foco Tasaliano ilvl 82+ buscando T1-T3 % Energy Shield (ou prefixo +1 Magias).',
        stopConditionEn: 'Recycle bases that miss T1-T3 % ES and +1 Spell Skills.',
        stopConditionPt: 'Recicle bases que não vierem com % ES T1-T3 nem +1 Magias.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Tasalian Focus bases (33% base recovery).',
        salvageNotePt: 'Reforja 3-para-1 nos Focos mágicos falhos (recupera 33% das bases).',
      },
      {
        order: 2,
        action: 'Regal + Sinistral Exaltation (Prefix ES)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.35,
        instructionEn: 'Regal the magic focus, then pair Omen of Sinistral Exaltation + Exalted Orb to force a second ES or +1 Spell Skills prefix.',
        instructionPt: 'Use Regal e combine Presságio da Exaltação Sinistral + Exalted para forçar segundo prefixo de ES ou +1 Magias.',
        stopConditionEn: 'If total ES stays below 260 without +1 Spell Skills, liquidate as a starter focus.',
        stopConditionPt: 'Se o ES ficar abaixo de 260 sem +1 Magias, liquide como foco intermediário.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell 220-260 ES focuses fast on Trade to recycle Exalted Orbs.',
        salvageNotePt: 'Venda focos 220-260 ES rápido no Trade para girar Exalted Orbs.',
      },
      {
        order: 3,
        action: 'Dextral Suffix Slam (Crit / Cast Speed)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 2,
        resetsToStep1OnFail: true,
        salvageRecoveryRate: 0.5,
        fallbackHitChance: 0.45,
        instructionEn: 'Use 1-2 Omen of Dextral Exaltation + Exalted Orbs targeting Spell Crit, Cast Speed, or Chaos Resistance.',
        instructionPt: 'Use 1-2 Presságios da Exaltação Dextral + Exalted mirando Crítico Mágico, Cast Speed ou Res Caos.',
        stopConditionEn: 'Stop once prefixes are locked and 2 strong caster/resistance suffixes land.',
        stopConditionPt: 'Pare assim que prefixos travarem e caírem 2 bons sufixos.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Apply 20% Quality (Armorer Scrap) before listing; even missed-suffix 280+ ES focuses recover 50%+ on Trade.',
        salvageNotePt: 'Coloque 20% Qualidade antes de anunciar; mesmo com sufixos fracos, focos 280+ ES recuperam 50%+ no Trade.',
      },
    ],
  },
  {
    id: 'ring-breach-attr-res',
    titleEn: 'Breach Ring High Attributes + Resistances',
    titlePt: 'Anel da Fenda Atributos Altos + Resistências',
    tier: 'intermediate',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Breach Ring',
    minIlvl: 82,
    baseCostExaltedFallback: 14,
    targetModsEn: [
      '+All Attributes + Single Attribute (Suffix T1-T3)',
      'Added Flat Attack Damage / High Life or Mana (Prefix)',
      'Chaos / Elemental Resistance (Catalyst up to 50% Quality)',
    ],
    metaKeywords: ['lightning-arrow', 'monk', 'lightning-spear', 'thorns'],
    fallbackBuilds: ['Attribute Stackers', 'Lightning Arrow Deadeye', 'Invoker Monk'],
    estimatedBaselineSellEx: 780,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (All Attributes T1-T3)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'AllAttributes',
        targetMaxTier: 3,
        fallbackHitChance: 0.025,
        instructionEn: 'Roll ilvl 82+ Breach Rings fishing for T1-T3 All Attributes suffix (scales dramatically with 50% Attribute Catalysts).',
        instructionPt: 'Role Anéis da Fenda ilvl 82+ buscando sufixo Todos Atributos T1-T3 (escala muito com 50% Qualidade de Catalisadores).',
        stopConditionEn: 'Recycle bases without T1-T3 All Attributes or T1 Flat Damage.',
        stopConditionPt: 'Recicle bases sem Todos Atributos T1-T3 ou Dano Flat T1.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Breach Rings to preserve ilvl 82+ Breach Ring bases!',
        salvageNotePt: 'Reforja 3-para-1 nos Anéis da Fenda falhos para preservar bases ilvl 82+!',
      },
      {
        order: 2,
        action: 'Regal + Dextral Exaltation (Attributes / Res)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.35,
        instructionEn: 'Apply Regal Orb, then pair Omen of Dextral Exaltation + Exalted Orb to lock a second high Attribute or Chaos Resistance suffix.',
        instructionPt: 'Use Regal e combine Presságio da Exaltação Dextral + Exalted para fechar segundo Atributo ou Res Caos.',
        stopConditionEn: 'Stop slamming suffixes if two dead mods land; resell ring cleanly.',
        stopConditionPt: 'Pare se caírem dois sufixos mortos; revenda o anel sem insistir.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell failed Breach Rings in bulk (players buy ilvl 82+ Breach Rings for 3-to-1 Reforge).',
        salvageNotePt: 'Venda Anéis da Fenda brickados em lote (jogadores compram ilvl 82+ para Reforja 3-para-1).',
      },
      {
        order: 3,
        action: 'Sinistral Exaltation (Life / Mana / Flat Dmg)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.4,
        instructionEn: 'Fill prefixes with Omen of Sinistral Exaltation + Exalted Orb aiming for Life, Mana, or Flat Attack Damage.',
        instructionPt: 'Preencha prefixos com Presságio da Exaltação Sinistral + Exalted buscando Vida, Mana ou Dano Flat.',
        stopConditionEn: 'Add Catalysts up to 50% Quality ONLY on finished multi-Divine Breach Rings.',
        stopConditionPt: 'Aplique Catalisadores até 50% Qualidade APENAS quando o anel já fechar multi-Divine.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Never Disenchant ilvl 82+ Breach Rings — always Reforge 3-to-1 or sell.',
        salvageNotePt: 'Nunca Desencante Anéis da Fenda ilvl 82+ — sempre Reforje 3-para-1 ou venda.',
      },
    ],
  },
  {
    id: 'sceptre-minion-spirit-endgame',
    titleEn: 'Endgame +4 Minion + % Spirit Rattling Sceptre',
    titlePt: 'Cetro Endgame +4 Lacaios + % Espírito',
    tier: 'high-end',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Rattling Sceptre',
    minIlvl: 82,
    baseCostExaltedFallback: 12,
    targetModsEn: [
      '+4 to Level of all Minion Skills (Prefix T1, ilvl 78+)',
      '% Increased Spirit (Prefix T1-T2, ilvl 82)',
      'Allies Deal Increased Damage & Attack/Cast Speed',
    ],
    metaKeywords: ['minion', 'infernalist', 'lich', 'shaman', 'spirit-walker'],
    fallbackBuilds: ['Minion Army Infernalist', 'Minion Army Lich', 'Minion Army Spirit Walker'],
    estimatedBaselineSellEx: 4200,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (+4 Minion Prefix)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'IncreaseSocketedGemLevel',
        targetModLabelContains: 'Minion Skills',
        targetMaxTier: 1,
        fallbackHitChance: 0.02,
        instructionEn: 'Roll ilvl 82+ Rattling Sceptres fishing for +4 to Level of all Minion Skills prefix.',
        instructionPt: 'Role Cetros Chocalhantes ilvl 82+ buscando prefixo +4 Habilidades de Lacaios.',
        stopConditionEn: 'Recycle every base without +4 Minion Skills (or T1 % Spirit).',
        stopConditionPt: 'Recicle toda base sem +4 Lacaios (ou T1 % Espírito).',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Rattling Sceptres on Reforging Bench.',
        salvageNotePt: 'Reforja 3-para-1 nos Cetros Chocalhantes falhos na Bancada de Reforja.',
      },
      {
        order: 2,
        action: 'Regal + Sinistral Exaltation (% Spirit / Ally Dmg)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.35,
        instructionEn: 'Regal and pair Omen of Sinistral Exaltation + Exalted Orb targeting % Increased Spirit or Allies Deal Increased Damage.',
        instructionPt: 'Use Regal e Presságio da Exaltação Sinistral + Exalted mirando % Espírito ou Dano de Aliados.',
        stopConditionEn: 'Sell +4 Sceptres without Spirit immediately; never waste Whittling unless +4 AND 45%+ Spirit hit together.',
        stopConditionPt: 'Venda Cetros +4 sem Espírito direto; só use Whittling se bater +4 E 45%+ Espírito juntos.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Standalone +4 Minion Sceptres still liquidate quickly on Trade.',
        salvageNotePt: 'Cetros +4 Lacaios sem Espírito ainda liquidam rápido no Trade.',
      },
      {
        order: 3,
        action: 'Dextral Exaltation (Ally Speed / Crit)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.4,
        instructionEn: 'Fill open suffixes with Omen of Dextral Exaltation + Exalted Orb for Ally Attack/Cast Speed or Minion Life.',
        instructionPt: 'Preencha sufixos com Presságio da Exaltação Dextral + Exalted buscando Velocidade de Aliados ou Vida de Lacaios.',
        stopConditionEn: 'Apply 20% Quality (gives extra Spirit!) before listing on PoE 2 Trade.',
        stopConditionPt: 'Aplique 20% Qualidade (aumenta o Espírito do cetro!) antes de anunciar no Trade.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Quality directly multiplies Spirit on Sceptres — always 20% before selling.',
        salvageNotePt: 'Qualidade multiplica direto o Espírito no Cetro — sempre deixe 20% antes de vender.',
      },
    ],
  },
  {
    id: 'staff-plus5-spell-endgame',
    titleEn: 'Endgame +5 Elemental Spell Staff',
    titlePt: 'Cajado Endgame +5 Magias Elementais',
    tier: 'intermediate',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Permafrost Staff',
    minIlvl: 80,
    baseCostExaltedFallback: 10,
    targetModsEn: [
      '+5 to Level of all Cold/Lightning/Fire/Chaos Spell Skills (Prefix T1, ilvl 78+)',
      'Up to 99% More Spell Damage (Two-Hand Staff Prefix)',
      'Up to 48% Cast Speed & 109% Spell Crit (Suffix)',
    ],
    metaKeywords: ['storm-mage', 'lich', 'essence-drain', 'sorceress'],
    fallbackBuilds: ['Storm Mage Lich', 'Cold/Chaos Spell Casters'],
    estimatedBaselineSellEx: 890,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (+5 Spell Prefix)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'IncreaseSocketedGemLevel',
        targetModLabelContains:
          'Cold Spell Skills|Lightning Spell Skills|Fire Spell Skills|Chaos Spell Skills',
        targetMaxTier: 1,
        fallbackHitChance: 0.015,
        instructionEn: 'Unlike Wands (capped at +4), Two-Hand Staves roll up to +5 Elemental Spell Skills at ilvl 78+! Roll ilvl 80+ Permafrost Staves keeping any T1 +5 school.',
        instructionPt: 'Diferente das Varinhas (teto +4), Cajados 2M rolam até +5 Magias Elementais (ilvl 78+)! Role Cajados ilvl 80+ guardando qualquer escola T1 +5.',
        stopConditionEn: 'Recycle every staff that misses +5 Spell Skills.',
        stopConditionPt: 'Recicle todo cajado que não bater +5 Magias.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic staves on Reforging Bench (33% base savings).',
        salvageNotePt: 'Reforja 3-para-1 nos cajados mágicos falhos (economiza 33% das bases).',
      },
      {
        order: 2,
        action: 'Regal + Greater Exaltation',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.35,
        instructionEn: 'Apply Regal Orb and Omen of Greater Exaltation + Exalted Orb aiming for More Spell Damage, Extra Damage, Cast Speed, or Spell Crit.',
        instructionPt: 'Aplique Regal Orb e Presságio da Exaltação Maior + Exalted buscando More Spell Damage, Cast Speed ou Crítico.',
        stopConditionEn: 'List +5 Staves with 2+ useful mods; stop slamming if prefixes brick.',
        stopConditionPt: 'Anuncie Cajados +5 com 2+ mods úteis; pare se os prefixos fecharem ruins.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Even imperfect +5 Staves sell to budget casters; Salvage Bench if quality > 0%.',
        salvageNotePt: 'Cajados +5 medianos ainda vendem para casters; Sucata só se tiver engastes/qualidade.',
      },
    ],
  },
  {
    id: 'bow-gemini-phys-endgame',
    titleEn: 'Endgame High pDPS + +4 Proj Gemini Bow',
    titlePt: 'Arco Gêmeo Endgame Alto pDPS + +4 Proj',
    tier: 'high-end',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Gemini Bow',
    minIlvl: 82,
    baseCostExaltedFallback: 28,
    targetModsEn: [
      'T1-T2 % Physical Damage + Hybrid % Phys (Prefix)',
      'T1-T2 Added Flat Physical Damage (Prefix)',
      'Attack Speed + Crit Chance / +4 Projectile Skills (Suffix)',
    ],
    metaKeywords: ['lightning-arrow', 'deadeye', 'poisonburst'],
    fallbackBuilds: ['Lightning Arrow Deadeye', 'Endgame Bow Deadeye'],
    estimatedBaselineSellEx: 5600,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T2 % Phys)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'LocalPhysicalDamagePercent',
        targetMaxTier: 2,
        fallbackHitChance: 0.028,
        instructionEn: 'Roll ilvl 82+ Gemini Bows fishing for T1-T2 % Physical Damage (155-179%).',
        instructionPt: 'Role Arcos Gêmeos ilvl 82+ buscando T1-T2 % Dano Físico (155-179%).',
        stopConditionEn: 'Recycle every bow below T2 % Physical Damage.',
        stopConditionPt: 'Recicle todo arco abaixo de T2 % Dano Físico.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'ALWAYS Reforge 3-to-1 failed ilvl 82+ Gemini Bows — saves ~33% of expensive bases!',
        salvageNotePt: 'SEMPRE Reforje 3-para-1 Arcos Gêmeos ilvl 82+ falhos — economiza ~33% em bases caras!',
      },
      {
        order: 2,
        action: 'Regal + Greater Exaltation (Prefixes)',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.28,
        instructionEn: 'Apply Regal + Omen of Greater Exaltation aiming for Flat Physical or Hybrid % Phys.',
        instructionPt: 'Aplique Regal + Presságio da Exaltação Maior buscando Dano Físico Flat ou Híbrido % Físico.',
        stopConditionEn: 'If both slams miss Phys prefixes, sell as a mid-tier bow rather than burning Whittling.',
        stopConditionPt: 'Se errar os prefixos físicos, venda como arco intermediário sem queimar Whittling.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Resell 2-prefix bows to recover currency; never vendor ilvl 82+ Gemini Bows.',
        salvageNotePt: 'Revenda arcos de 2 prefixos para recuperar caixa; nunca jogue fora Arco Gêmeo ilvl 82+.',
      },
      {
        order: 3,
        action: 'Omen of Whittling + Dextral Finish',
        currencyId: 'omen-whittling',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.25,
        instructionEn: 'Once 2+ top Phys prefixes are locked, use Omen of Whittling + Chaos Orb to polish suffixes for Attack Speed, Crit, or +4 Projectile Skills.',
        instructionPt: 'Com 2+ prefixos físicos T1/T2 travados, use Presságio do Entalhe + Chaos Orb para lapidar Attack Speed, Crítico ou +4 Projétil.',
        stopConditionEn: 'Check PoE 2 Trade pDPS brackets after every Whittling before continuing.',
        stopConditionPt: 'Confira a faixa de pDPS no Trade após cada Whittling antes de continuar.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: '20% Quality + Iron Runes before listing to hit top pDPS Trade filters.',
        salvageNotePt: '20% Qualidade + Runas de Ferro antes de anunciar para aparecer nos filtros altos de pDPS.',
      },
    ],
  },
  {
    id: 'quarterstaff-monk-phys-crit',
    titleEn: 'Endgame High pDPS + Crit Quarterstaff',
    titlePt: 'Bastão Monk Endgame Alto pDPS + Crítico',
    tier: 'high-end',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Razor Quarterstaff',
    minIlvl: 82,
    baseCostExaltedFallback: 20,
    targetModsEn: [
      'T1-T2 % Physical Damage + Flat Physical Damage (Prefix)',
      'Critical Hit Chance + Critical Damage Bonus (Suffix)',
      'Increased Attack Speed / +5 Melee Skills (Suffix)',
    ],
    metaKeywords: ['invoker', 'quarterstaff', 'ice-strike', 'tempest-flurry'],
    fallbackBuilds: ['Invoker Monk', 'Tempest Flurry Monk'],
    estimatedBaselineSellEx: 6400,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T2 % Phys)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'LocalPhysicalDamagePercent',
        targetMaxTier: 2,
        fallbackHitChance: 0.018,
        instructionEn: 'Roll ilvl 82+ Razor Quarterstaves (high base crit) hunting T1-T2 % Physical Damage.',
        instructionPt: 'Role Bastões-navalha ilvl 82+ (alto crítico base) buscando T1-T2 % Dano Físico.',
        stopConditionEn: 'Recycle every base below T2 % Physical Damage.',
        stopConditionPt: 'Recicle toda base abaixo de T2 % Dano Físico.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Razor Quarterstaves (cuts base cost by 33%).',
        salvageNotePt: 'Reforja 3-para-1 nos Bastões-navalha falhos (corta 33% do custo de bases).',
      },
      {
        order: 2,
        action: 'Regal + Sinistral Exaltation (Flat Phys)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.28,
        instructionEn: 'Regal and pair Omen of Sinistral Exaltation + Exalted Orb aiming for Flat Physical or Hybrid % Phys.',
        instructionPt: 'Use Regal e Presságio da Exaltação Sinistral + Exalted buscando Dano Físico Flat ou Híbrido.',
        stopConditionEn: 'Sell mid-pDPS staves quickly if Flat Phys misses.',
        stopConditionPt: 'Liquide rápido como bastão intermediário se errar Dano Físico Flat.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Mid-pDPS Razor Quarterstaves resell steadily to progressing Monks.',
        salvageNotePt: 'Bastões-navalha de pDPS médio revendem bem para Monks em progressão.',
      },
      {
        order: 3,
        action: 'Whittling + Dextral Suffix Finish',
        currencyId: 'omen-whittling',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.25,
        instructionEn: 'Use Omen of Whittling / Dextral Exaltation to finish Attack Speed, Crit Chance, or +5 Melee Skills.',
        instructionPt: 'Use Presságio do Entalhe / Exaltação Dextral para fechar Attack Speed, Crítico ou +5 Melee.',
        stopConditionEn: 'Apply 20% Quality + Iron/Crit Runes before pricing on Trade.',
        stopConditionPt: 'Aplique 20% Qualidade + Runas de Ferro/Crítico antes de precificar.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'High base crit makes 20% quality + runes pay back immediately in resale value.',
        salvageNotePt: 'Alto crítico base faz 20% qualidade + runas se pagarem na hora no preço de venda.',
      },
    ],
  },
  {
    id: 'amulet-spirit-plus-skills',
    titleEn: 'Endgame +50 Spirit + +3 Skills Solar Amulet',
    titlePt: 'Amuleto Solar Endgame +50 Espírito + +3 Skills',
    tier: 'high-end',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Solar Amulet',
    minIlvl: 82,
    baseCostExaltedFallback: 25,
    targetModsEn: [
      '+47 to +50 to Spirit (Prefix T1, stacks with Solar implicit)',
      '+3 to Level of all Spell / Minion / Projectile / Melee Skills (Suffix T1)',
      'Maximum ES / Life & All Resistances',
    ],
    metaKeywords: ['minion', 'storm-mage', 'lightning-arrow', 'monk', 'infernalist'],
    fallbackBuilds: ['Minion Army Infernalist', 'Storm Mage Lich', 'Invoker Monk'],
    estimatedBaselineSellEx: 7900,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T2 Spirit Prefix)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'BaseSpirit',
        targetMaxTier: 2,
        fallbackHitChance: 0.01,
        instructionEn: 'Roll ilvl 82+ Solar Amulets targeting T1-T2 Spirit prefix (+42 to +50 Spirit on top of the implicit).',
        instructionPt: 'Role Amuletos Solares ilvl 82+ buscando prefixo Espírito T1-T2 (+42 a +50 Espírito além do implícito).',
        stopConditionEn: 'Recycle bases below T2 Spirit (unless +3 Skills suffix lands first).',
        stopConditionPt: 'Recicle bases abaixo de T2 Espírito (salvo se vier +3 Skills no sufixo).',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'ALWAYS Reforge 3-to-1 failed ilvl 82+ Solar Amulets (saves 33% on pricey bases).',
        salvageNotePt: 'SEMPRE Reforje 3-para-1 Amuletos Solares ilvl 82+ falhos (economiza 33%).',
      },
      {
        order: 2,
        action: 'Regal + Dextral Exaltation (+3 Skills)',
        currencyId: 'omen-dextral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.2,
        instructionEn: 'Apply Regal Orb, then pair Omen of Dextral Exaltation + Exalted Orb hunting +3 Spell, Minion, Projectile, or Melee Skills.',
        instructionPt: 'Aplique Regal e Presságio da Exaltação Dextral + Exalted buscando +3 Magias, Lacaios, Projétil ou Melee.',
        stopConditionEn: 'High-Spirit Solar Amulets without +3 Skills still sell well to Spirit-hungry builds — liquidate instead of bricking.',
        stopConditionPt: 'Amuletos Solares de Espírito alto sem +3 Skills ainda vendem bem — liquide em vez de queimar.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: '60+ total Spirit Solar Amulets resell reliably even without +3 Skills.',
        salvageNotePt: 'Amuletos Solares com 60+ Espírito total revendem fácil mesmo sem +3 Skills.',
      },
      {
        order: 3,
        action: 'Omen of Whittling Polish',
        currencyId: 'omen-whittling',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.25,
        instructionEn: 'Use Omen of Whittling + Chaos Orb to replace the lowest-ilvl dead mod ONLY after both high Spirit and +3 Skills are locked.',
        instructionPt: 'Use Presságio do Entalhe + Chaos Orb para limpar o mod de menor ilvl APENAS depois de travar Espírito alto + +3 Skills.',
        stopConditionEn: 'Stop immediately once 4+ endgame mods align; check Trade before each Whittling.',
        stopConditionPt: 'Pare imediatamente com 4+ mods endgame; confira o Trade antes de cada Whittling.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Consider Distilled Emotions anoint only if selling to a specific meta archetype.',
        salvageNotePt: 'Anoint com Emoções Destiladas só vale se já for vender para uma build específica.',
      },
    ],
  },
  {
    id: 'amulet-magic-plus3-essence',
    titleEn: 'Magic +3 Skills Amulet + Greater Essence of Body',
    titlePt: 'Amuleto Mágico +3 Skills + Essência de Vida',
    tier: 'intermediate',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'IncreaseSocketedGemLevel',
    baseItemEn: 'Solar Amulet',
    minIlvl: 78,
    baseCostExaltedFallback: 160,
    targetModsEn: [
      '+3 to Level of all Spell / Minion / Projectile / Melee Skills (Bought on Magic Base)',
      'Guaranteed High Life (Greater Essence of the Body)',
      'Spirit / Resistances / Crit (Exalted)',
    ],
    metaKeywords: ['minion', 'storm-mage', 'lightning-arrow', 'earthshatter'],
    fallbackBuilds: ['Minion Army Infernalist', 'Storm Mage Lich', 'Lightning Arrow Deadeye'],
    estimatedBaselineSellEx: 590,
    steps: [
      {
        order: 1,
        action: 'Buy Magic +3 Skills Amulet + Greater Essence of the Body',
        currencyId: 'essence-greater-body',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy a Magic ilvl 78+ Solar Amulet already rolled with +3 to any meta skill type, then apply Greater Essence of the Body for guaranteed Life on Rare upgrade.',
        instructionPt: 'Compre um Amuleto Solar Mágico ilvl 78+ já com +3 de qualquer categoria meta e aplique Essência Maior do Corpo para garantir Vida ao virar Raro.',
        stopConditionEn: 'Deterministic upgrade (100%); confirm Magic +3 base price on Trade first.',
        stopConditionPt: 'Upgrade determinístico (100%); confira antes o preço da base mágica +3 no Trade.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Deterministic Step 1 — zero bases lost.',
        salvageNotePt: 'Passo 1 determinístico — zero bases perdidas.',
      },
      {
        order: 2,
        action: 'Greater + Sinistral Exaltation (Spirit / ES / Res)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.45,
        instructionEn: 'Use Omen of Sinistral Exaltation + Exalted Orb aiming for Spirit or % ES prefix, then slam suffixes for Resistances/Crit.',
        instructionPt: 'Use Presságio da Exaltação Sinistral + Exalted mirando Espírito ou % ES, depois feche sufixos com Resistências/Crítico.',
        stopConditionEn: 'Any +3 Skills + Life Solar Amulet retains high floor value on Trade.',
        stopConditionPt: 'Qualquer Amuleto Solar +3 Skills + Vida mantém piso alto de revenda no Trade.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Liquidate missed slams cleanly — never Disenchant a +3 Skills amulet.',
        salvageNotePt: 'Liquide slams fracos no Trade — nunca Desencante um amuleto +3 Skills.',
      },
    ],
  },
  {
    id: 'helmet-ev-es-magic-essence',
    titleEn: 'Magic T1 Flat EV/ES Mask + Greater Essence of Enhancement',
    titlePt: 'Máscara Mágica T1 EV/ES Flat + Essência de Aprimoramento',
    tier: 'entry',
    entryStrategy: 'magic-essence',
    entryRarity: 'magic',
    boughtMagicModGroup: 'BaseLocalDefences',
    baseItemEn: 'Grinning Mask',
    minIlvl: 80,
    baseCostExaltedFallback: 28,
    targetModsEn: [
      'T1 Flat +# Evasion & Energy Shield (Bought on Magic Base — avoids % Defence collision)',
      'Guaranteed % Increased EV/ES Prefix (Greater Essence of Enhancement)',
      'Crit Chance / Resistances / Attributes (Suffix)',
    ],
    metaKeywords: ['infiltrator', 'freezing-trap', 'invoker'],
    fallbackBuilds: ['Freezing Trap Infiltrator', 'Invoker Monk'],
    estimatedBaselineSellEx: 155,
    steps: [
      {
        order: 1,
        action: 'Buy Magic T1 Flat EV/ES Mask + Greater Essence of Enhancement',
        currencyId: 'essence-greater-enhancement',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: false,
        fallbackHitChance: 1.0,
        instructionEn: 'Buy Magic ilvl 80+ Grinning Mask (EV/ES) with T1 Flat +# EV/ES (NOT % EV/ES, since Greater Essence of Enhancement adds % Defences) and apply the Essence.',
        instructionPt: 'Compre uma Máscara Sorridente Mágica ilvl 80+ (EV/ES) com T1 EV/ES Flat (NÃO % EV/ES, pois a Essência adiciona o % Defesa) e aplique Essência Maior do Aprimoramento.',
        stopConditionEn: 'Deterministic upgrade (100%): combines Flat EV/ES + % EV/ES cleanly.',
        stopConditionPt: 'Upgrade determinístico (100%): combina EV/ES Flat + % EV/ES sem colisão.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Zero base loss on Step 1.',
        salvageNotePt: 'Zero perda de base no Passo 1.',
      },
      {
        order: 2,
        action: 'Greater Exaltation (Crit / Res)',
        currencyId: 'omen-greater-exaltation',
        currencyQtyPerTry: 1,
        resetsToStep1OnFail: true,
        fallbackHitChance: 0.48,
        instructionEn: 'Slam with Omen of Greater Exaltation + Exalted Orb aiming for Critical Hit Chance, Life, and Resistances.',
        instructionPt: 'Use Presságio da Exaltação Maior + Exalted buscando Crítico, Vida e Resistências.',
        stopConditionEn: 'Stop once 4+ useful mods land; add 20% Quality if total ES/EV hits high brackets.',
        stopConditionPt: 'Pare em 4+ mods úteis; aplique 20% Qualidade se bater faixas altas de EV/ES.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Sell mid-tier EV/ES masks cheaply; Disenchant bricks.',
        salvageNotePt: 'Revenda máscaras EV/ES medianas barato; Desencante bricks.',
      },
    ],
  },
  {
    id: 'crossbow-siege-endgame-omen',
    titleEn: 'Endgame High pDPS + +5 Proj Siege Crossbow',
    titlePt: 'Besta de Cerco Endgame pDPS + +5 Proj',
    tier: 'high-end',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Siege Crossbow',
    minIlvl: 82,
    baseCostExaltedFallback: 18,
    targetModsEn: [
      'T1-T2 % Physical Damage + Flat Physical Damage (Prefix)',
      '+5 to Level of all Projectile Skills (Suffix T1, ilvl 81+)',
      'Attack Speed & Critical Hit Chance (Suffix)',
    ],
    metaKeywords: ['permafrost-bolt', 'witchhunter', 'stormblast', 'tactician'],
    fallbackBuilds: ['Permafrost Bolt Witchhunter', 'Stormblast Bolts Tactician'],
    estimatedBaselineSellEx: 4900,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T2 % Phys)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'LocalPhysicalDamagePercent',
        targetMaxTier: 2,
        fallbackHitChance: 0.025,
        instructionEn: 'Roll ilvl 82+ Siege Crossbows hunting T1-T2 % Physical Damage (155-179%).',
        instructionPt: 'Role Bestas de Cerco ilvl 82+ buscando T1-T2 % Dano Físico (155-179%).',
        stopConditionEn: 'Recycle every crossbow below T2 % Physical Damage.',
        stopConditionPt: 'Recicle toda besta abaixo de T2 % Dano Físico.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Siege Crossbows (33% base savings).',
        salvageNotePt: 'Reforja 3-para-1 nas Bestas mágicas falhas (economiza 33% das bases).',
      },
      {
        order: 2,
        action: 'Regal + Sinistral Exaltation (Flat Phys)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.28,
        instructionEn: 'Regal and pair Omen of Sinistral Exaltation + Exalted Orb targeting Flat Physical or Hybrid % Phys.',
        instructionPt: 'Use Regal e Presságio da Exaltação Sinistral + Exalted mirando Dano Físico Flat ou Híbrido.',
        stopConditionEn: 'Liquidate mid-pDPS crossbows if Flat Phys misses.',
        stopConditionPt: 'Liquide bestas de pDPS médio se errar Dano Físico Flat.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Resell 2-prefix crossbows to Mercenary/Witchhunter players.',
        salvageNotePt: 'Revenda bestas de 2 prefixos para Mercenary/Witchhunter.',
      },
      {
        order: 3,
        action: 'Omen of Whittling (+5 Proj / AS / Crit)',
        currencyId: 'omen-whittling',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.25,
        instructionEn: 'Polish suffixes with Omen of Whittling / Dextral Exaltation chasing +5 Projectile Skills, Attack Speed, or Crit.',
        instructionPt: 'Lapide sufixos com Presságio do Entalhe / Exaltação Dextral buscando +5 Projétil, Attack Speed ou Crítico.',
        stopConditionEn: '20% Quality + Iron Runes before listing on Trade.',
        stopConditionPt: '20% Qualidade + Runas de Ferro antes de anunciar no Trade.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Crossbows roll +5 Projectile Skills at ilvl 81+ — huge multiplier for endgame pricing.',
        salvageNotePt: 'Bestas rolam +5 Projétil no ilvl 81+ — grande multiplicador de preço endgame.',
      },
    ],
  },
  {
    id: 'spear-amazon-endgame-omen',
    titleEn: 'Endgame High pDPS + +4 Proj/Melee Grand Spear',
    titlePt: 'Lança Endgame Alto pDPS + +4 Proj/Melee',
    tier: 'high-end',
    entryStrategy: 'omen-craft',
    entryRarity: 'normal',
    baseItemEn: 'Grand Spear',
    minIlvl: 82,
    baseCostExaltedFallback: 18,
    targetModsEn: [
      'T1-T2 % Physical Damage + Flat Physical Damage (Prefix)',
      'Attack Speed (up to 28%) + Critical Hit Chance (Suffix)',
      '+4 to Level of all Projectile or Melee Skills (Suffix)',
    ],
    metaKeywords: ['lightning-spear', 'amazon', 'huntress'],
    fallbackBuilds: ['Lightning Spear Amazon', 'Spear Huntress'],
    estimatedBaselineSellEx: 5200,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (T1-T2 % Phys)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        targetModGroup: 'LocalPhysicalDamagePercent',
        targetMaxTier: 2,
        fallbackHitChance: 0.024,
        instructionEn: 'Roll ilvl 82+ Grand Spears fishing for T1-T2 % Physical Damage.',
        instructionPt: 'Role Lanças Imponentes ilvl 82+ buscando T1-T2 % Dano Físico.',
        stopConditionEn: 'Recycle every spear below T2 % Physical Damage.',
        stopConditionPt: 'Recicle toda lança abaixo de T2 % Dano Físico.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Grand Spears (saves 33% of bases).',
        salvageNotePt: 'Reforja 3-para-1 nas Lanças mágicas falhas (economiza 33% das bases).',
      },
      {
        order: 2,
        action: 'Regal + Sinistral Exaltation (Flat Phys)',
        currencyId: 'omen-sinistral-exaltation',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.28,
        instructionEn: 'Apply Regal + Omen of Sinistral Exaltation + Exalted Orb hunting Flat Physical or Hybrid % Phys.',
        instructionPt: 'Aplique Regal + Presságio da Exaltação Sinistral + Exalted buscando Físico Flat ou Híbrido.',
        stopConditionEn: 'Resell 2-mod spears cheaply if prefixes miss.',
        stopConditionPt: 'Revenda lanças de 2 mods barato se errar prefixos.',
        salvageKind: 'liquidate-market',
        salvageNoteEn: 'Mid-tier spears move fast to Lightning Spear Amazons.',
        salvageNotePt: 'Lanças intermediárias vendem rápido para Amazons de Lightning Spear.',
      },
      {
        order: 3,
        action: 'Omen of Whittling (AS / Crit / +4 Skills)',
        currencyId: 'omen-whittling',
        currencyQtyPerTry: 1,
        fallbackHitChance: 0.25,
        instructionEn: 'Use Omen of Whittling + Chaos Orb to polish suffixes for T1 Attack Speed (up to 28%), Crit Chance, or +4 Skills.',
        instructionPt: 'Use Presságio do Entalhe + Chaos Orb para fechar Attack Speed T1 (até 28%), Crítico ou +4 Skills.',
        stopConditionEn: '20% Quality + Iron Runes before listing on Trade.',
        stopConditionPt: '20% Qualidade + Runas de Ferro antes de anunciar.',
        salvageKind: 'keep-as-is',
        salvageNoteEn: 'Compare against Crit + AS spears on Trade before pricing.',
        salvageNotePt: 'Compare com lanças de Crítico + AS no Trade antes de anunciar.',
      },
    ],
  },
  {
    id: 'jewel-sapphire-es-caster',
    titleEn: 'Sapphire Jewel ES + Spell Crit / Cast Speed',
    titlePt: 'Joia Safira ES + Crítico Mágico / Cast Speed',
    tier: 'entry',
    entryStrategy: 'midgame',
    entryRarity: 'normal',
    baseItemEn: 'Sapphire',
    minIlvl: 75,
    baseCostExaltedFallback: 4,
    targetModsEn: [
      '% Increased Maximum Energy Shield (Prefix)',
      'Spell Damage / Cast Speed / Critical Hit Chance for Spells',
      'Mana Regeneration / Elemental Damage',
    ],
    metaKeywords: ['storm-mage', 'lich', 'essence-drain', 'minion'],
    fallbackBuilds: ['Storm Mage Lich', 'Essence Drain Lich', 'Minion Army Lich'],
    estimatedBaselineSellEx: 46,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (ES / Caster Jewel)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        fallbackHitChance: 0.14,
        instructionEn: 'Roll Sapphire Jewels with Transmute + Augment looking for % Maximum Energy Shield + any caster damage/speed/crit mod.',
        instructionPt: 'Role Joias Safira com Transmute + Augment buscando % Escudo de Energia Máximo + mod de dano/velocidade/crítico mágico.',
        stopConditionEn: 'Reforge 3-to-1 any Sapphire Jewel without % ES or 2 synergistic caster mods.',
        stopConditionPt: 'Reforje 3-para-1 qualquer Joia Safira sem % ES ou 2 mods sinérgicos de caster.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Jewels are 1×1 inventory slots — super fast to bulk Reforge 3-to-1 on console!',
        salvageNotePt: 'Joias ocupam 1×1 no inventário — super rápido de fazer Reforja 3-para-1 no console!',
      },
      {
        order: 2,
        action: 'Regal + Exalted Slam (3rd & 4th Mod)',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 2,
        fallbackHitChance: 0.45,
        instructionEn: 'Apply Regal Orb and 1-2 Exalted Orbs to turn a strong 2-mod Sapphire into a 3-4 mod endgame Jewel.',
        instructionPt: 'Aplique Regal Orb e 1-2 Exalted Orbs para transformar uma Safira 2-mod forte em Joia endgame de 3-4 mods.',
        stopConditionEn: 'Stop after Regal if the 3rd mod is completely dead; list 3-mod ES jewels fast.',
        stopConditionPt: 'Pare após o Regal se o 3º mod for morto; anuncie joias 3-mod com ES rápido.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 bricked Rare Sapphire Jewels into fresh Rare Sapphires!',
        salvageNotePt: 'Reforje 3-para-1 Joias Safira Raras brickadas em novas Safiras Raras!',
      },
    ],
  },
  {
    id: 'jewel-emerald-bow-crit-speed',
    titleEn: 'Emerald Jewel Proj/Attack Speed + Crit',
    titlePt: 'Joia Esmeralda Vel. Ataque/Proj + Crítico',
    tier: 'entry',
    entryStrategy: 'midgame',
    entryRarity: 'normal',
    baseItemEn: 'Emerald',
    minIlvl: 75,
    baseCostExaltedFallback: 4,
    targetModsEn: [
      'Attack Speed / Projectile Speed / Bow or Spear Damage',
      'Critical Hit Chance / Critical Damage Bonus',
      'Movement Speed / Evasion / Quiver Bonus',
    ],
    metaKeywords: ['lightning-arrow', 'deadeye', 'lightning-spear', 'amazon', 'monk'],
    fallbackBuilds: ['Lightning Arrow Deadeye', 'Lightning Spear Amazon', 'Invoker Monk'],
    estimatedBaselineSellEx: 48,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (Attack / Crit / Quiver)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        fallbackHitChance: 0.14,
        instructionEn: 'Roll Emerald Jewels with Transmute + Augment fishing for Quiver Bonus, Attack/Projectile Speed, or Crit.',
        instructionPt: 'Role Joias Esmeralda com Transmute + Augment buscando Bônus de Aljava, Attack/Proj Speed ou Crítico.',
        stopConditionEn: 'Reforge 3-to-1 any Emerald without 2 synergistic attack/crit/movement mods.',
        stopConditionPt: 'Reforje 3-para-1 qualquer Esmeralda sem 2 mods sinérgicos de ataque/crítico.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: '1×1 bulk Reforging Bench 3-to-1 keeps console rolling effortless.',
        salvageNotePt: 'Reforja 3-para-1 em lote (1×1) torna o craft super rápido no console.',
      },
      {
        order: 2,
        action: 'Regal + Exalted Slam (4-Mod Jewel)',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 2,
        fallbackHitChance: 0.45,
        instructionEn: 'Regal and slam 1-2 Exalted Orbs; 3-4 mod Quiver/Crit/Attack Speed Emeralds command huge margins.',
        instructionPt: 'Aplique Regal e 1-2 Exalted; Esmeraldas 3-4 mods de Aljava/Crítico/AS têm margem excelente.',
        stopConditionEn: 'Stop after Regal if 3rd mod bricks; Reforge 3-to-1 failed rare Emeralds.',
        stopConditionPt: 'Pare após Regal se o 3º mod falhar; Reforje 3-para-1 Esmeraldas raras falhas.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: '3 bricked Rare Emeralds -> 1 fresh Rare Emerald on Reforging Bench!',
        salvageNotePt: '3 Esmeraldas Raras brickadas -> 1 Esmeralda Rara nova na Bancada de Reforja!',
      },
    ],
  },
  {
    id: 'jewel-ruby-melee-armour-life',
    titleEn: 'Ruby Jewel Melee / Area / Armour & Block',
    titlePt: 'Joia Rubi Melee / Área / Armadura & Bloqueio',
    tier: 'entry',
    entryStrategy: 'midgame',
    entryRarity: 'normal',
    baseItemEn: 'Ruby',
    minIlvl: 75,
    baseCostExaltedFallback: 3,
    targetModsEn: [
      'Melee / Mace / Area Damage & Stun Buildup',
      'Armour / Block Chance / Rage on Hit',
      'Maximum Fire Resistance / Life Regeneration',
    ],
    metaKeywords: ['earthshatter', 'shield-wall', 'titan', 'warbringer', 'thorns'],
    fallbackBuilds: ['Earthshatter Titan', 'Shield Wall Warbringer', 'Thorns Ritualist'],
    estimatedBaselineSellEx: 34,
    steps: [
      {
        order: 1,
        action: 'Transmute + Augment (Melee / Block / Max Res)',
        currencyId: 'orb-of-augmentation',
        currencyQtyPerTry: 1,
        consumesBaseOnFail: true,
        reforgeThreeToOne: true,
        fallbackHitChance: 0.15,
        instructionEn: 'Roll Ruby Jewels looking for +Max Fire Resistance, Block Chance, Rage on Hit, or Melee/Area Damage.',
        instructionPt: 'Role Joias Rubi buscando +Res Fogo Máxima, Chance de Bloqueio, Fúria ao Acertar ou Dano Melee/Área.',
        stopConditionEn: 'Reforge 3-to-1 any Ruby missing 2 synergistic Warrior/Titan mods.',
        stopConditionPt: 'Reforje 3-para-1 qualquer Rubi sem 2 mods sinérgicos de Guerreiro/Titan.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: 'Reforge 3-to-1 failed magic Rubies on Reforging Bench.',
        salvageNotePt: 'Reforja 3-para-1 nos Rubis mágicos falhos na Bancada de Reforja.',
      },
      {
        order: 2,
        action: 'Regal + Exalted Slam',
        currencyId: 'curr-exalted-orb',
        currencyQtyPerTry: 2,
        fallbackHitChance: 0.45,
        instructionEn: 'Upgrade with Regal + 1-2 Exalted Orbs; Max Fire Res + Block + Damage Rubies sell very fast.',
        instructionPt: 'Aplique Regal + 1-2 Exalted; Rubis com Res Fogo Máxima + Bloqueio + Dano vendem muito rápido.',
        stopConditionEn: 'Stop after Regal if 3rd mod is dead; Reforge 3-to-1 bricked rare Rubies.',
        stopConditionPt: 'Pare após Regal se o 3º mod for morto; Reforje 3-para-1 Rubis raros falhos.',
        salvageKind: 'reforge-3to1',
        salvageNoteEn: '3 bricked Rare Rubies -> 1 fresh Rare Ruby on Reforging Bench.',
        salvageNotePt: '3 Rubis Raros brickados -> 1 Rubi Raro novo na Bancada de Reforja.',
      },
    ],
  },
];

// Verified official PoE 2 Trade 2 stat IDs (live-checked against https://www.pathofexile.com/api/trade2/data/stats)
const TRADE2_STATS = {
  MS: 'explicit.stat_2250533757',
  TOTAL_LIFE: 'pseudo.pseudo_total_life',
  TOTAL_ELE_RES: 'pseudo.pseudo_total_elemental_resistance',
  TOTAL_RES: 'pseudo.pseudo_total_resistance',
  CHAOS_RES: 'explicit.stat_2923486259',
  TOTAL_ATTR: 'pseudo.pseudo_total_attributes',
  ALL_ATTR: 'explicit.stat_1379411836',
  // Local armour/focus Flat ES vs Global ES
  FLAT_ES_LOCAL: 'explicit.stat_4052037485',
  PCT_ES: 'explicit.stat_4015621042',
  EV_ES_PCT: 'explicit.stat_1999113824',
  JEWEL_PCT_ES: 'explicit.stat_2482852589',
  CAST_SPEED: 'explicit.stat_2891184298',
  // Local Weapon Attack Speed vs Global Attack Speed (Gloves / Quiver / Jewels)
  ATTACK_SPEED_LOCAL: 'explicit.stat_210067635',
  ATTACK_SPEED_GLOBAL: 'explicit.stat_681332047',
  SPELL_CRIT: 'explicit.stat_737908626',
  PROJ_SPEED: 'explicit.stat_3759663284',
  PCT_PHYS: 'explicit.stat_1509134228',
  SPIRIT: 'explicit.stat_3981240776',
  ALL_SPELL: 'explicit.stat_124131830',
  LIGHTNING_SPELL: 'explicit.stat_1545858329',
  FIRE_SPELL: 'explicit.stat_591105508',
  COLD_SPELL: 'explicit.stat_2254480358',
  CHAOS_SPELL: 'explicit.stat_4226189338',
  MINION_SKILLS: 'explicit.stat_2162097452',
  ALLY_DMG: 'explicit.stat_1798257884',
  MELEE_SKILLS: 'explicit.stat_9187492',
  PROJ_SKILLS: 'explicit.stat_1202301673',
  // Verified Ruby Jewel stats (Ruby Jewels do not roll flat PDR in PoE 2)
  MELEE_DMG: 'explicit.stat_1002362373',
  BLOCK_CHANCE: 'explicit.stat_4147897060',
  MAX_FIRE_RES: 'explicit.stat_4095671657',
} as const;

interface BuiltBlueprintFilters {
  whiteTradeFilter: TradeQueryFilterSpec;
  magicTradeFilter?: TradeQueryFilterSpec;
  semiRareTradeFilter?: TradeQueryFilterSpec;
  rareTradeFilter: TradeQueryFilterSpec;
}

function buildBlueprintTradeFilters(
  seed: BlueprintSeed,
  classId: string
): BuiltBlueprintFilters {
  const id = seed.id;
  const whiteTradeFilter: TradeQueryFilterSpec = { rarity: 'normal', minIlvl: seed.minIlvl };
  let magicTradeFilter: TradeQueryFilterSpec | undefined;
  let semiRareTradeFilter: TradeQueryFilterSpec | undefined;
  let rareTradeFilter: TradeQueryFilterSpec = { rarity: 'rare', minIlvl: seed.minIlvl };

  // Boots (EV / ES / Magic 35% MS)
  if (classId === 'boots') {
    const isEs = seed.baseItemEn.toLowerCase().includes('sekhema');
    const isMagic35 = seed.entryStrategy === 'magic-essence';
    const msMin = isMagic35 ? 35 : 30;
    magicTradeFilter = {
      rarity: 'magic',
      minIlvl: seed.minIlvl,
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.MS, min: msMin }] }],
    };
    semiRareTradeFilter = {
      rarity: 'rare',
      ...(isEs ? { minEs: 100 } : {}),
      statGroups: [
        {
          type: 'and',
          filters: [
            { id: TRADE2_STATS.MS, min: msMin },
            ...(!isEs ? [{ id: TRADE2_STATS.TOTAL_LIFE, min: 75 }] : []),
          ],
        },
      ],
    };
    rareTradeFilter = {
      rarity: 'rare',
      ...(isEs ? { minEs: 140 } : {}),
      statGroups: [
        {
          type: 'and',
          filters: [
            { id: TRADE2_STATS.MS, min: msMin },
            ...(!isEs ? [{ id: TRADE2_STATS.TOTAL_LIFE, min: 90 }] : []),
            { id: TRADE2_STATS.TOTAL_RES, min: 55 },
          ],
        },
      ],
    };
  } else if (classId === 'focus') {
    magicTradeFilter = {
      rarity: 'magic',
      minIlvl: seed.minIlvl,
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.FLAT_ES_LOCAL, min: 70 }] }],
    };
    semiRareTradeFilter = {
      rarity: 'rare',
      minEs: seed.tier === 'intermediate' ? 320 : 280,
    };
    rareTradeFilter = {
      rarity: 'rare',
      minEs: seed.tier === 'intermediate' ? 380 : 330,
      statGroups: [
        {
          type: 'count',
          min: 1,
          filters: [
            { id: TRADE2_STATS.CAST_SPEED, min: 18 },
            { id: TRADE2_STATS.SPELL_CRIT, min: 45 },
            { id: TRADE2_STATS.ALL_SPELL, min: 1 },
          ],
        },
      ],
    };
  } else if (classId === 'wand') {
    const spellGroup = {
      type: 'count' as const,
      min: 1,
      filters: [
        { id: TRADE2_STATS.LIGHTNING_SPELL, min: 4 },
        { id: TRADE2_STATS.FIRE_SPELL, min: 4 },
        { id: TRADE2_STATS.COLD_SPELL, min: 4 },
        { id: TRADE2_STATS.CHAOS_SPELL, min: 4 },
        { id: TRADE2_STATS.ALL_SPELL, min: 3 },
      ],
    };
    magicTradeFilter = { rarity: 'magic', minIlvl: seed.minIlvl, statGroups: [spellGroup] };
    semiRareTradeFilter = { rarity: 'rare', statGroups: [spellGroup] };
    rareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        spellGroup,
        {
          type: 'count',
          min: 1,
          filters: [
            { id: TRADE2_STATS.CAST_SPEED, min: 15 },
            { id: TRADE2_STATS.SPELL_CRIT, min: 40 },
          ],
        },
      ],
    };
  } else if (classId === 'staff') {
    const staffSpellGroup = {
      type: 'count' as const,
      min: 1,
      filters: [
        { id: TRADE2_STATS.COLD_SPELL, min: 5 },
        { id: TRADE2_STATS.LIGHTNING_SPELL, min: 5 },
        { id: TRADE2_STATS.FIRE_SPELL, min: 5 },
        { id: TRADE2_STATS.CHAOS_SPELL, min: 5 },
      ],
    };
    magicTradeFilter = { rarity: 'magic', minIlvl: seed.minIlvl, statGroups: [staffSpellGroup] };
    semiRareTradeFilter = { rarity: 'rare', statGroups: [staffSpellGroup] };
    rareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        staffSpellGroup,
        {
          type: 'count',
          min: 1,
          filters: [
            { id: TRADE2_STATS.CAST_SPEED, min: 22 },
            { id: TRADE2_STATS.SPELL_CRIT, min: 50 },
          ],
        },
      ],
    };
  } else if (classId === 'sceptre') {
    magicTradeFilter = {
      rarity: 'magic',
      minIlvl: seed.minIlvl,
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.MINION_SKILLS, min: 4 }] }],
    };
    semiRareTradeFilter = {
      rarity: 'rare',
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.MINION_SKILLS, min: 4 }] }],
    };
    rareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        {
          type: 'and',
          filters: [
            { id: TRADE2_STATS.MINION_SKILLS, min: 4 },
            { id: TRADE2_STATS.ALLY_DMG, min: 65 },
          ],
        },
      ],
    };
  } else if (classId === 'quiver') {
    magicTradeFilter = {
      rarity: 'magic',
      minIlvl: seed.minIlvl,
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.PROJ_SPEED, min: 25 }] }],
    };
    semiRareTradeFilter = {
      rarity: 'rare',
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.PROJ_SPEED, min: 25 }] }],
    };
    rareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        {
          type: 'and',
          filters: [
            { id: TRADE2_STATS.PROJ_SPEED, min: 25 },
            { id: TRADE2_STATS.ATTACK_SPEED_GLOBAL, min: 10 },
          ],
        },
      ],
    };
  } else if (classId === 'gloves') {
    const isMelee = id.includes('melee');
    const primaryFilter = isMelee
      ? { id: TRADE2_STATS.MELEE_SKILLS, min: 2 }
      : { id: TRADE2_STATS.ATTACK_SPEED_GLOBAL, min: 13 };
    magicTradeFilter = {
      rarity: 'magic',
      minIlvl: seed.minIlvl,
      statGroups: [{ type: 'and', filters: [primaryFilter] }],
    };
    semiRareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        {
          type: 'and',
          filters: [primaryFilter, { id: TRADE2_STATS.TOTAL_LIFE, min: 70 }],
        },
      ],
    };
    rareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        {
          type: 'and',
          filters: [
            isMelee
              ? { id: TRADE2_STATS.MELEE_SKILLS, min: 2 }
              : { id: TRADE2_STATS.ATTACK_SPEED_GLOBAL, min: 12 },
            { id: TRADE2_STATS.TOTAL_LIFE, min: 80 },
            { id: TRADE2_STATS.TOTAL_RES, min: 40 },
          ],
        },
      ],
    };
  } else if (classId === 'helmet') {
    const isMinion = id.includes('minion');
    magicTradeFilter = {
      rarity: 'magic',
      minIlvl: seed.minIlvl,
      statGroups: [
        {
          type: 'and',
          filters: [
            isMinion
              ? { id: TRADE2_STATS.MINION_SKILLS, min: 2 }
              : { id: TRADE2_STATS.FLAT_ES_LOCAL, min: 22 },
          ],
        },
      ],
    };
    semiRareTradeFilter = {
      rarity: 'rare',
      minEs: isMinion ? 150 : 95,
      ...(isMinion
        ? { statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.MINION_SKILLS, min: 2 }] }] }
        : {}),
    };
    rareTradeFilter = {
      rarity: 'rare',
      minEs: isMinion ? 210 : 130,
      statGroups: [
        {
          type: 'and',
          filters: [
            ...(isMinion ? [{ id: TRADE2_STATS.MINION_SKILLS, min: 2 }] : []),
            { id: TRADE2_STATS.TOTAL_RES, min: 45 },
          ],
        },
      ],
    };
  } else if (classId === 'body_armour') {
    const isPureEs = id.includes('body-es');
    magicTradeFilter = {
      rarity: 'magic',
      minIlvl: seed.minIlvl,
      statGroups: [
        {
          type: 'and',
          filters: [
            isPureEs
              ? { id: TRADE2_STATS.FLAT_ES_LOCAL, min: 80 }
              : { id: TRADE2_STATS.EV_ES_PCT, min: 85 },
          ],
        },
      ],
    };
    semiRareTradeFilter = {
      rarity: 'rare',
      minEs: isPureEs ? 440 : 150,
      ...(isPureEs ? {} : { minEvasion: 420 }),
    };
    rareTradeFilter = {
      rarity: 'rare',
      minEs: isPureEs ? 560 : 190,
      ...(isPureEs ? {} : { minEvasion: 520 }),
      statGroups: [
        {
          type: 'and',
          filters: [
            ...(!isPureEs ? [{ id: TRADE2_STATS.TOTAL_LIFE, min: 110 }] : []),
            { id: TRADE2_STATS.TOTAL_RES, min: 50 },
          ],
        },
      ],
    };
  } else if (classId === 'tower_shield') {
    semiRareTradeFilter = {
      rarity: 'rare',
      minArmour: 700,
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.TOTAL_LIFE, min: 70 }] }],
    };
    rareTradeFilter = {
      rarity: 'rare',
      minArmour: 850,
      statGroups: [
        {
          type: 'and',
          filters: [
            { id: TRADE2_STATS.TOTAL_LIFE, min: 90 },
            { id: TRADE2_STATS.TOTAL_RES, min: 40 },
          ],
        },
      ],
    };
  } else if (classId === 'belt') {
    semiRareTradeFilter = {
      rarity: 'rare',
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.TOTAL_LIFE, min: 100 }] }],
    };
    rareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        {
          type: 'and',
          filters: [
            { id: TRADE2_STATS.TOTAL_LIFE, min: 110 },
            { id: TRADE2_STATS.TOTAL_RES, min: 65 },
          ],
        },
      ],
    };
  } else if (classId === 'ring') {
    const isBreach = id.includes('breach');
    semiRareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        {
          type: 'and',
          filters: isBreach
            ? [{ id: TRADE2_STATS.TOTAL_ATTR, min: 40 }]
            : [{ id: TRADE2_STATS.CHAOS_RES, min: 18 }],
        },
      ],
    };
    rareTradeFilter = {
      rarity: 'rare',
      statGroups: [
        {
          type: 'and',
          filters: isBreach
            ? [
                { id: TRADE2_STATS.TOTAL_ATTR, min: 45 },
                { id: TRADE2_STATS.TOTAL_RES, min: 45 },
              ]
            : [
                { id: TRADE2_STATS.CHAOS_RES, min: 18 },
                { id: TRADE2_STATS.TOTAL_LIFE, min: 80 },
                { id: TRADE2_STATS.TOTAL_ELE_RES, min: 45 },
              ],
        },
      ],
    };
  } else if (classId === 'amulet') {
    const skillGroup = {
      type: 'count' as const,
      min: 1,
      filters: [
        { id: TRADE2_STATS.ALL_SPELL, min: 3 },
        { id: TRADE2_STATS.MINION_SKILLS, min: 3 },
        { id: TRADE2_STATS.PROJ_SKILLS, min: 3 },
        { id: TRADE2_STATS.MELEE_SKILLS, min: 3 },
      ],
    };
    magicTradeFilter = { rarity: 'magic', minIlvl: seed.minIlvl, statGroups: [skillGroup] };
    semiRareTradeFilter = { rarity: 'rare', statGroups: [skillGroup] };
    if (seed.entryStrategy === 'magic-essence') {
      rareTradeFilter = {
        rarity: 'rare',
        statGroups: [
          skillGroup,
          { type: 'and', filters: [{ id: TRADE2_STATS.TOTAL_LIFE, min: 80 }] },
        ],
      };
    } else {
      rareTradeFilter = {
        rarity: 'rare',
        statGroups: [
          { type: 'and', filters: [{ id: TRADE2_STATS.SPIRIT, min: 40 }] },
          skillGroup,
        ],
      };
    }
  } else if (
    classId === 'bow' ||
    classId === 'crossbow' ||
    classId === 'spear' ||
    classId === 'quarterstaff' ||
    classId === 'two_hand_mace'
  ) {
    magicTradeFilter = {
      rarity: 'magic',
      minIlvl: seed.minIlvl,
      statGroups: [{ type: 'and', filters: [{ id: TRADE2_STATS.PCT_PHYS, min: 135 }] }],
    };
    const minPdps =
      seed.tier === 'high-end'
        ? classId === 'spear'
          ? 340
          : 440
        : classId === 'spear'
        ? 250
        : 320;
    semiRareTradeFilter = {
      rarity: 'rare',
      minPdps: Math.round(minPdps * 0.85),
    };
    rareTradeFilter = {
      rarity: 'rare',
      minPdps,
      statGroups: [
        {
          type: 'count',
          min: 1,
          filters: [
            { id: TRADE2_STATS.ATTACK_SPEED_LOCAL, min: 12 },
            ...(classId === 'bow' || classId === 'crossbow'
              ? [{ id: TRADE2_STATS.PROJ_SKILLS, min: 3 }]
              : [{ id: TRADE2_STATS.MELEE_SKILLS, min: 3 }]),
          ],
        },
      ],
    };
  } else if (classId === 'jewel') {
    if (id.includes('sapphire')) {
      rareTradeFilter = {
        rarity: 'rare',
        statGroups: [
          {
            type: 'count',
            min: 2,
            filters: [
              { id: TRADE2_STATS.JEWEL_PCT_ES, min: 10 },
              { id: TRADE2_STATS.CAST_SPEED, min: 3 },
              { id: TRADE2_STATS.SPELL_CRIT, min: 10 },
            ],
          },
        ],
      };
    } else if (id.includes('emerald')) {
      rareTradeFilter = {
        rarity: 'rare',
        statGroups: [
          {
            type: 'count',
            min: 2,
            filters: [
              { id: TRADE2_STATS.ATTACK_SPEED_GLOBAL, min: 3 },
              { id: TRADE2_STATS.PROJ_SPEED, min: 8 },
            ],
          },
        ],
      };
    } else {
      rareTradeFilter = {
        rarity: 'rare',
        statGroups: [
          {
            type: 'count',
            min: 2,
            filters: [
              { id: TRADE2_STATS.MELEE_DMG, min: 10 },
              { id: TRADE2_STATS.BLOCK_CHANCE, min: 6 },
              { id: TRADE2_STATS.MAX_FIRE_RES, min: 1 },
            ],
          },
        ],
      };
    }
  }

  return { whiteTradeFilter, magicTradeFilter, semiRareTradeFilter, rareTradeFilter };
}

/**
 * Enriches every CraftStep with exact PoE 2 paired currencies (e.g. Chaos Orb with Omen of Whittling,
 * Exalted Orb with Exaltation Omens, Regal Orb on Regal+Exalted, Transmutation on Transmute+Augment)
 * and honest failure-cascade + salvage recovery semantics on non-retryable Step 2/3 slams.
 */
function enrichBlueprintSteps(seed: BlueprintSeed): CraftStep[] {
  return seed.steps.map((rawStep, idx) => {
    const cid = rawStep.currencyId.toLowerCase();
    const actLow = rawStep.action.toLowerCase();
    const extraCurrencies: StepCurrencyInput[] = [...(rawStep.extraCurrencies ?? [])];

    const addExtraIfMissing = (currencyId: string, qtyPerTry: number) => {
      if (currencyId === cid) return;
      if (!extraCurrencies.some((e) => e.currencyId === currencyId)) {
        extraCurrencies.push({ currencyId, qtyPerTry });
      }
    };

    // 1. Paired currencies strictly matching PoE 2 mechanics
    if (cid === 'orb-of-augmentation' && actLow.includes('transmute')) {
      addExtraIfMissing('orb-of-transmutation', 1);
    }
    if (actLow.includes('regal') && cid !== 'curr-regal-orb') {
      addExtraIfMissing('curr-regal-orb', 1);
    }
    if (
      cid === 'omen-sinistral-exaltation' ||
      cid === 'omen-dextral-exaltation' ||
      cid === 'omen-greater-exaltation'
    ) {
      // Every Exaltation Omen modifies the next Exalted Orb (1 Exalt per Omen consumed)
      addExtraIfMissing('curr-exalted-orb', Math.max(1, rawStep.currencyQtyPerTry));
      // If action pairs Greater + Dextral/Sinistral Exaltation, include the paired Greater Omen
      if (actLow.includes('greater +') && cid !== 'omen-greater-exaltation') {
        addExtraIfMissing('omen-greater-exaltation', 1);
      }
    }
    if (cid === 'omen-whittling') {
      // In PoE 2, Omen of Whittling modifies the next Chaos Orb (NOT Annulment!)
      addExtraIfMissing('curr-chaos-orb', Math.max(1, rawStep.currencyQtyPerTry));
    }

    // 2. Honest failure-cascade & salvage recovery for non-retryable Step 2+ slams
    // Only Omen of Whittling + Chaos Orb is genuinely retryable in-place on a 6-affix Rare.
    const isRepeatableInPlace =
      idx === 0 || cid === 'omen-whittling' || (rawStep.fallbackHitChance ?? 0) >= 0.99;

    const resetsToStep1OnFail =
      rawStep.resetsToStep1OnFail !== undefined
        ? rawStep.resetsToStep1OnFail
        : !isRepeatableInPlace;

    let salvageRecoveryRate = rawStep.salvageRecoveryRate;
    if (resetsToStep1OnFail && salvageRecoveryRate === undefined) {
      if (rawStep.salvageKind === 'liquidate-market') {
        // Semi-finished rares (e.g. +4 Wand, 35% MS + Life Boots, 280+ ES Focus) liquidate on Trade
        salvageRecoveryRate = seed.entryStrategy === 'magic-essence' ? 0.45 : 0.4;
      } else if (rawStep.salvageKind === 'reforge-3to1') {
        // 3 bricked Rare Jewels -> 1 fresh Rare Jewel on Reforging Bench
        salvageRecoveryRate = 0.33;
      } else if (rawStep.salvageKind === 'keep-as-is') {
        salvageRecoveryRate = 0.35;
      } else {
        // Disenchant / vendor recovers negligible Regal Shards (~0% of craft cost)
        salvageRecoveryRate = 0;
      }
    }

    return {
      ...rawStep,
      ...(extraCurrencies.length > 0 ? { extraCurrencies } : {}),
      ...(resetsToStep1OnFail ? { resetsToStep1OnFail: true } : {}),
      ...(typeof salvageRecoveryRate === 'number' && salvageRecoveryRate > 0
        ? { salvageRecoveryRate }
        : {}),
    };
  });
}

const MERGED_DUPLICATE_SEED_IDS = new Set([
  'boots-ev-ms-life-reforge',
  'boots-es-ms-def-reforge',
  'wand-plus-spell-skills',
  'focus-magic-es-essence',
]);

function inferWhiteBaseLabelFilter(seed: BlueprintSeed, classId: string): string | undefined {
  if (seed.boughtMagicModGroup !== 'IncreaseSocketedGemLevel') return undefined;
  if (classId === 'wand') {
    return 'Lightning Spell Skills|Fire Spell Skills|Cold Spell Skills|Chaos Spell Skills|all Spell Skills';
  }
  if (classId === 'sceptre' || (classId === 'helmet' && seed.id.includes('minion'))) {
    return 'Minion Skills';
  }
  if (classId === 'gloves' && seed.id.includes('melee')) {
    return 'Melee Skills';
  }
  if (classId === 'amulet') {
    return 'Spell Skills|Minion Skills|Projectile Skills|Melee Skills';
  }
  return undefined;
}

function inferMagicEssenceForClass(
  seed: BlueprintSeed,
  classId: string
): { currencyId: string; boughtModGroup: string; labelEn: string; labelPt: string } | null {
  if (classId === 'bow' || classId === 'crossbow' || classId === 'spear' || classId === 'quarterstaff' || classId === 'two_hand_mace') {
    return {
      currencyId: 'essence-greater-abrasion',
      boughtModGroup: 'LocalPhysicalDamagePercent',
      labelEn: 'Greater Essence of Abrasion',
      labelPt: 'Essência Maior da Abrasão',
    };
  }
  if (classId === 'sceptre') {
    return {
      currencyId: 'essence-greater-command',
      boughtModGroup: 'IncreaseSocketedGemLevel',
      labelEn: 'Greater Essence of Command',
      labelPt: 'Essência Maior do Comando',
    };
  }
  if (classId === 'wand' || classId === 'staff') {
    return {
      currencyId: 'essence-greater-sorcery',
      boughtModGroup: 'IncreaseSocketedGemLevel',
      labelEn: 'Greater Essence of Sorcery',
      labelPt: 'Essência Maior da Feitiçaria',
    };
  }
  if (classId === 'focus') {
    return {
      currencyId: 'essence-greater-enhancement',
      boughtModGroup: 'BaseLocalDefences',
      labelEn: 'Greater Essence of Enhancement',
      labelPt: 'Essência Maior do Aprimoramento',
    };
  }
  if (classId === 'amulet') {
    return {
      currencyId: 'essence-greater-body',
      boughtModGroup: 'IncreaseSocketedGemLevel',
      labelEn: 'Greater Essence of the Body',
      labelPt: 'Essência Maior do Corpo',
    };
  }
  if (classId === 'quiver') {
    return {
      currencyId: 'essence-greater-abrasion',
      boughtModGroup: 'ProjectileSpeed',
      labelEn: 'Greater Essence of Abrasion',
      labelPt: 'Essência Maior da Abrasão',
    };
  }
  if (classId === 'boots') {
    const isEs = seed.baseItemEn.toLowerCase().includes('sekhema');
    return isEs
      ? {
          currencyId: 'essence-greater-enhancement',
          boughtModGroup: 'MovementVelocity',
          labelEn: 'Greater Essence of Enhancement',
          labelPt: 'Essência Maior do Aprimoramento',
        }
      : {
          currencyId: 'essence-greater-body',
          boughtModGroup: 'MovementVelocity',
          labelEn: 'Greater Essence of the Body',
          labelPt: 'Essência Maior do Corpo',
        };
  }
  return null;
}

function buildMultiRoutesForBlueprint(
  seed: BlueprintSeed,
  enrichedSteps: CraftStep[],
  classId: string,
  filters: BuiltBlueprintFilters
): BlueprintAlternativeRoute[] {
  const routes: BlueprintAlternativeRoute[] = [];
  const isPrimaryMagic = seed.entryStrategy === 'magic-essence';
  const whiteBaseFallback = Math.max(
    1,
    Math.min(18, Number((seed.baseCostExaltedFallback * (isPrimaryMagic ? 0.08 : 1)).toFixed(1)))
  );

  // 1. Primary curated route
  routes.push({
    id: isPrimaryMagic ? 'magic-essence' : 'white-base',
    kind: isPrimaryMagic ? 'magic-essence' : 'white-base',
    labelEn: isPrimaryMagic ? 'Magic Base + Essence' : 'White Base (3:1 Reforge)',
    labelPt: isPrimaryMagic ? 'Base Mágica + Essência' : 'Base Branca (Reforja 3:1)',
    entryRarity: isPrimaryMagic ? 'magic' : 'normal',
    ...(seed.boughtMagicModGroup ? { boughtMagicModGroup: seed.boughtMagicModGroup } : {}),
    baseCostExaltedFallback: seed.baseCostExaltedFallback,
    baseTradeFilter: isPrimaryMagic ? filters.magicTradeFilter : filters.whiteTradeFilter,
    steps: enrichedSteps,
  });

  // 2. Complementary entry route: White Base 3:1 for Magic+Essence seeds, OR Magic+Essence for White-Base/Omen seeds
  if (isPrimaryMagic && seed.boughtMagicModGroup) {
    const labelFilter = inferWhiteBaseLabelFilter(seed, classId);
    const whiteRollStep: CraftStep = {
      order: 1,
      action: `Transmute + Augment (${seed.baseItemEn} ilvl ${seed.minIlvl}+)`,
      currencyId: 'orb-of-augmentation',
      currencyQtyPerTry: 1,
      extraCurrencies: [{ currencyId: 'orb-of-transmutation', qtyPerTry: 1 }],
      consumesBaseOnFail: true,
      reforgeThreeToOne: true,
      targetModGroup: seed.boughtMagicModGroup,
      ...(labelFilter ? { targetModLabelContains: labelFilter } : {}),
      targetMaxTier:
        seed.boughtMagicModGroup === 'IncreaseSocketedGemLevel' ||
        seed.boughtMagicModGroup === 'MovementVelocity'
          ? 1
          : 2,
      fallbackHitChance: 0.025,
      instructionEn: `Buy Normal (white) ilvl ${seed.minIlvl}+ ${seed.baseItemEn} bases and roll Transmutation + Augmentation until hitting the T1 target magic mod instead of paying Trade premium for a pre-rolled Magic base.`,
      instructionPt: `Compre bases Normais (brancas) ${seed.baseItemEn} ilvl ${seed.minIlvl}+ e role Transmutation + Augmentation até bater o mod T1 desejado, economizando o prêmio da base mágica pronta.`,
      stopConditionEn: 'Recycle every base that misses the T1 primary mod on the Reforging Bench.',
      stopConditionPt: 'Recicle toda base que não bater o mod T1 principal na Bancada de Reforja.',
      salvageKind: 'reforge-3to1',
      salvageNoteEn: 'Reforge 3-to-1 failed magic bases to cut net base spend by 33%.',
      salvageNotePt: 'Reforja 3-para-1 nas bases mágicas falhas corta 33% do gasto de bases.',
    };
    const shiftedSteps: CraftStep[] = enrichedSteps.map((st, idx) => ({
      ...st,
      order: idx + 2,
      action: idx === 0 ? st.action.replace(/^Buy Magic [^+]+\+\s*/i, 'Apply ') : st.action,
    }));
    routes.push({
      id: 'white-base',
      kind: 'white-base',
      labelEn: 'White Base (3:1 Reforge)',
      labelPt: 'Base Branca (Reforja 3:1)',
      entryRarity: 'normal',
      baseCostExaltedFallback: whiteBaseFallback,
      baseTradeFilter: filters.whiteTradeFilter,
      steps: [whiteRollStep, ...shiftedSteps],
    });
  } else if (!isPrimaryMagic && filters.magicTradeFilter) {
    const ess = inferMagicEssenceForClass(seed, classId);
    const rule = ess ? POE2_ESSENCE_RULES[ess.currencyId] : undefined;
    if (
      ess &&
      rule &&
      rule.allowedClasses.includes(classId) &&
      !rule.modGroups.includes(ess.boughtModGroup)
    ) {
      const finishingSteps = enrichedSteps.slice(1).map((st, idx) => ({
        ...st,
        order: idx + 2,
      }));
      const magicEssenceSteps: CraftStep[] = [
        {
          order: 1,
          action: `Buy Magic ${seed.baseItemEn} + ${ess.labelEn}`,
          currencyId: ess.currencyId,
          currencyQtyPerTry: 1,
          consumesBaseOnFail: false,
          fallbackHitChance: 1.0,
          instructionEn: `Skip white-base RNG: buy a Magic ilvl ${seed.minIlvl}+ ${seed.baseItemEn} already carrying the primary T1 mod, then upgrade deterministically to Rare with ${ess.labelEn}.`,
          instructionPt: `Pule o RNG de base branca: compre um(a) ${seed.baseItemEn} Mágico(a) ilvl ${seed.minIlvl}+ já com o mod T1 principal e aplique ${ess.labelPt} para virar Raro de forma determinística.`,
          stopConditionEn: 'Deterministic Step 1 (100%): compare live Magic Base + Essence cost against White Base EV.',
          stopConditionPt: 'Passo 1 determinístico (100%): compare o custo da Base Mágica + Essência contra o EV da Base Branca.',
          salvageKind: 'keep-as-is',
          salvageNoteEn: 'Zero base loss on Step 1.',
          salvageNotePt: 'Zero perda de base no Passo 1.',
        },
        ...finishingSteps,
      ];
      routes.push({
        id: 'magic-essence',
        kind: 'magic-essence',
        labelEn: 'Magic Base + Essence',
        labelPt: 'Base Mágica + Essência',
        entryRarity: 'magic',
        boughtMagicModGroup: ess.boughtModGroup,
        baseCostExaltedFallback: Math.round(
          Math.max(25, seed.estimatedBaselineSellEx * 0.22)
        ),
        baseTradeFilter: filters.magicTradeFilter,
        steps: magicEssenceSteps,
      });
    }
  }

  // 3. Semi-Finished Rare + Omen Finish route (when a clean mid-stage Rare exists on Trade 2)
  if (filters.semiRareTradeFilter) {
    const finalOmenId =
      classId === 'focus' || classId === 'body_armour' || classId === 'helmet'
        ? 'omen-dextral-exaltation'
        : classId === 'sceptre'
        ? 'omen-sinistral-exaltation'
        : classId === 'bow' ||
          classId === 'crossbow' ||
          classId === 'spear' ||
          classId === 'quarterstaff' ||
          classId === 'two_hand_mace'
        ? 'omen-dextral-exaltation'
        : 'omen-greater-exaltation';

    const semiStep: CraftStep = {
      order: 1,
      action: `Buy Semi-Finished Rare + Omen Finish`,
      currencyId: finalOmenId,
      currencyQtyPerTry: 1,
      extraCurrencies: [{ currencyId: 'curr-exalted-orb', qtyPerTry: 2 }],
      consumesBaseOnFail: false,
      resetsToStep1OnFail: false,
      fallbackHitChance: 0.48,
      instructionEn: `Buy a partially crafted Rare ${seed.baseItemEn} already holding the core primary mod(s) with open affix slot(s), then target-slam the finishing mod with Omen + Exalted Orbs.`,
      instructionPt: `Compre um(a) ${seed.baseItemEn} Raro(a) semi-pronto(a) já com o(s) mod(s) principal(is) e espaço aberto, e finalize com Presságio + Exalted Orbs.`,
      stopConditionEn: 'Only buy Semi-Rares with at least 1-2 open affix slots and uncorrupted status; resell missed slams to recover ~55%.',
      stopConditionPt: 'Só compre Raros semi-prontos não-corrompidos com 1-2 espaços abertos; revenda slams fracos para recuperar ~55%.',
      salvageKind: 'liquidate-market',
      salvageNoteEn: 'Liquidate missed slams on Trade — preserves ~50-65% of the semi-rare purchase price.',
      salvageNotePt: 'Liquide slams fracos no Trade — preserva ~50-65% do valor da peça semi-pronta.',
    };

    // Wrap into 2-step structure (Step 1: deterministic semi-rare purchase; Step 2: Omen finish with cascade + 55% salvage!)
    const semiBuyStep: CraftStep = {
      order: 1,
      action: `Buy Semi-Finished Rare ${seed.baseItemEn}`,
      currencyId: 'curr-exalted-orb',
      currencyQtyPerTry: 0,
      consumesBaseOnFail: false,
      fallbackHitChance: 1.0,
      instructionEn: `Search Trade 2 for an uncorrupted Rare ${seed.baseItemEn} already carrying the primary core mod(s) with an open prefix/suffix slot.`,
      instructionPt: `Busque no Trade 2 um(a) ${seed.baseItemEn} Raro(a) não-corrompido(a) já com os mods principais e espaço aberto de prefixo/sufixo.`,
      stopConditionEn: 'Verify at least 1 open affix before buying (press Alt / inspect modifiers).',
      stopConditionPt: 'Confirme ao menos 1 afixo aberto antes de comprar.',
      salvageKind: 'keep-as-is',
      salvageNoteEn: 'Zero base loss on purchase.',
      salvageNotePt: 'Zero perda na compra.',
    };

    const semiFinishStep: CraftStep = {
      ...semiStep,
      order: 2,
      resetsToStep1OnFail: true,
      salvageRecoveryRate: 0.55,
    };

    routes.push({
      id: 'semi-rare-omen',
      kind: 'semi-rare-omen',
      labelEn: 'Semi-Rare + Omen',
      labelPt: 'Raro Semi-Pronto + Omen',
      entryRarity: 'rare',
      baseCostExaltedFallback: Math.round(Math.max(15, seed.estimatedBaselineSellEx * 0.45)),
      baseTradeFilter: filters.semiRareTradeFilter,
      steps: [semiBuyStep, semiFinishStep],
    });
  }

  return routes;
}

async function run(): Promise<void> {
  const craftingRaw = await fs.readFile(CRAFTING_PATH, 'utf8');
  const crafting = JSON.parse(craftingRaw) as CraftingDataset;

  let activeLeagueName = 'Conquerors of Wraeclast';
  try {
    const meta = JSON.parse(await fs.readFile(META_PATH, 'utf8')) as MetaData;
    const activeInfo = meta.availableLeagues.find((l) => l.slug === meta.activeLeague);
    if (activeInfo?.name) activeLeagueName = activeInfo.name;
  } catch {
    // Keep default if meta.json absent
  }

  const baseByEn = new Map<
    string,
    { classId: string; baseId: string; pt: string; dropLevel: number; tags: string[] }
  >();
  for (const cls of crafting.itemClasses) {
    for (const b of cls.bases) {
      baseByEn.set(b.en.toLowerCase(), {
        classId: cls.id,
        baseId: b.id,
        pt: b.pt,
        dropLevel: b.dropLevel,
        tags: b.tags ?? [],
      });
    }
  }

  const [maxrollGuides, poeNinjaMeta, statCatalog] = await Promise.all([
    fetchMaxrollMetaGuides(),
    fetchPoENinjaMetaState(activeLeagueName),
    fetchTrade2StatCatalog(),
  ]);

  const metaSourceParts: string[] = [];
  if (poeNinjaMeta) {
    metaSourceParts.push(
      `poe.ninja (${poeNinjaMeta.totalCharacters.toLocaleString()} ${poeNinjaMeta.leagueName} builds)`
    );
  }
  if (maxrollGuides.length > 0) {
    metaSourceParts.push(`Maxroll (${maxrollGuides.length} guides)`);
  }
  const metaSource =
    metaSourceParts.length > 0
      ? metaSourceParts.join(' · ')
      : `PoE 2 Patch ${crafting.patch} Meta`;

  const output: ProfitBlueprint[] = [];
  const existingIds = new Set<string>();
  const existingClasses = new Set<string>();

  for (const seed of BLUEPRINT_SEEDS) {
    if (MERGED_DUPLICATE_SEED_IDS.has(seed.id)) continue;

    const resolvedBase = baseByEn.get(seed.baseItemEn.toLowerCase());
    if (!resolvedBase) {
      throw new Error(
        `[sync-meta-blueprints] Base "${seed.baseItemEn}" (blueprint "${seed.id}") not found in crafting-mods.json!`
      );
    }

    const filters = buildBlueprintTradeFilters(seed, resolvedBase.classId);
    const enrichedSteps = enrichBlueprintSteps(seed);
    const routes = buildMultiRoutesForBlueprint(seed, enrichedSteps, resolvedBase.classId, filters);

    // Strict PoE 2 Essence mechanics check across ALL routes (allowed item class + zero Magic-base collision)
    for (const route of routes) {
      if (route.kind === 'magic-essence') {
        const step1Cid = route.steps[0]?.currencyId.toLowerCase() ?? '';
        const rule = POE2_ESSENCE_RULES[step1Cid];
        if (!rule) {
          throw new Error(
            `[sync-meta-blueprints] Blueprint "${seed.id}" route "${route.id}" uses undocumented Essence "${step1Cid}"!`
          );
        }
        if (!rule.allowedClasses.includes(resolvedBase.classId)) {
          throw new Error(
            `[sync-meta-blueprints] Invalid PoE 2 mechanic on "${seed.id}" route "${route.id}": Essence "${step1Cid}" CANNOT be applied to class "${resolvedBase.classId}"!`
          );
        }
        if (route.boughtMagicModGroup && rule.modGroups.includes(route.boughtMagicModGroup)) {
          throw new Error(
            `[sync-meta-blueprints] Essence collision on "${seed.id}" route "${route.id}": Magic base modGroup "${route.boughtMagicModGroup}" collides with "${step1Cid}"!`
          );
        }
      }
    }

    const maxrollMatched = matchMaxrollBuilds(maxrollGuides, seed.metaKeywords, seed.fallbackBuilds);
    const ninjaMatched = formatPoENinjaDemandTags(poeNinjaMeta, [
      ...seed.metaKeywords,
      ...seed.fallbackBuilds,
    ]);
    const combinedMetaBuilds = Array.from(new Set([...ninjaMatched, ...maxrollMatched])).slice(
      0,
      3
    );

    const bp: ProfitBlueprint = {
      id: seed.id,
      patch: crafting.patch,
      titleEn: seed.titleEn,
      titlePt: seed.titlePt,
      tier: seed.tier,
      entryStrategy: seed.entryStrategy,
      entryRarity: seed.entryRarity,
      ...(seed.boughtMagicModGroup ? { boughtMagicModGroup: seed.boughtMagicModGroup } : {}),
      whiteTradeFilter: filters.whiteTradeFilter,
      ...(filters.magicTradeFilter ? { magicTradeFilter: filters.magicTradeFilter } : {}),
      ...(filters.semiRareTradeFilter ? { semiRareTradeFilter: filters.semiRareTradeFilter } : {}),
      rareTradeFilter: filters.rareTradeFilter,
      routes,
      metaBuilds: combinedMetaBuilds,
      metaSource,
      itemClassId: resolvedBase.classId,
      baseId: resolvedBase.baseId,
      baseItemEn: seed.baseItemEn,
      baseItemPt: resolvedBase.pt,
      minIlvl: seed.minIlvl,
      baseCostExaltedFallback: seed.baseCostExaltedFallback,
      targetModsEn: seed.targetModsEn,
      tradeQueryUrl: buildOfficialPoE2TradeUrl({
        leagueName: activeLeagueName,
        itemNameEn: seed.baseItemEn,
        baseTypeEn: seed.baseItemEn,
        rarity: 'rare',
        minIlvl: seed.minIlvl,
        filterSpec: filters.rareTradeFilter,
      }),
      steps: enrichedSteps,
    };

    // Strict validation: every step with targetModGroup across ALL routes MUST resolve dynamically
    for (const route of routes) {
      for (const step of route.steps) {
        if (step.targetModGroup) {
          const prob = resolveDynamicStepProbability(bp, step, crafting);
          if (prob.source !== 'dynamic_weight') {
            throw new Error(
              `[sync-meta-blueprints] Blueprint "${bp.id}" route "${route.id}" step ${step.order} targetModGroup="${step.targetModGroup}" failed to resolve dynamically on base "${bp.baseItemEn}" (ilvl ${bp.minIlvl})!`
            );
          }
        }
      }
    }

    output.push(bp);
    existingIds.add(bp.id);
    existingClasses.add(resolvedBase.classId);
  }

  // Zero-LLM Autonomous Blueprint Generation: automatically expand to high-demand uncovered PoE 2 classes
  const autonomousBlueprints = generateAutonomousBlueprints({
    crafting,
    existingIds,
    existingClasses,
    poeNinjaMeta,
    statCatalog,
    activeLeagueName,
  });

  for (const autoBp of autonomousBlueprints) {
    output.push(autoBp);
  }

  await fs.writeFile(OUTPUT_PATH, JSON.stringify(output), 'utf8');
  console.log(
    `[sync-meta-blueprints] Wrote ${output.length} validated multi-route Patch ${crafting.patch} blueprints (${autonomousBlueprints.length} auto-generated zero-LLM) to public/data/profit-blueprints.json.`
  );
}

const isDirectRun = process.argv[1]?.endsWith('sync-meta-blueprints.ts');
if (isDirectRun) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
