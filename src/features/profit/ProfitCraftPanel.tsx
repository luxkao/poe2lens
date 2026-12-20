import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Coins,
  ExternalLink,
  Hammer,
  Info,
  Loader2,
  Pencil,
  Plus,
  Recycle,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { BottomSheet } from '../../components/BottomSheet';
import { GameItemIcon } from '../../components/GameItemIcon';
import {
  solveMarkovCraftingPlan,
  type SlottedTargetMod,
} from '../../services/crafting/markovCraftEngine';
import { getAvailableModsForClass } from '../../services/crafting/oddsCalculator';
import { fetchMarketValidation } from '../../services/profit/marketValidation';
import { calculateBlueprintProfit } from '../../services/profit/profitCalculator';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import type {
  CraftingDataset,
  GameLanguageCode,
  LeagueEconomyData,
} from '../../types/poe2';
import { formatPriceSmart, formatRelativeTimeEn } from '../../utils/formatters';
import type {
  BudgetRiskMode,
  CraftRouteKind,
  CraftStep,
  EntryStrategy,
  LeagueProfitPricesDataset,
  MarketValidationSnapshot,
  ProfitBlueprint,
  ProfitBlueprintMetrics,
  ProfitSortKey,
  RiskTier,
  SalvageKind,
} from './types';

interface ProfitCraftPanelProps {
  blueprints: ProfitBlueprint[];
  customBlueprints: ProfitBlueprint[];
  profitPrices: LeagueProfitPricesDataset | null;
  priceOverrides: Record<string, number>;
  baseOverrides: Record<string, number>;
  economy: LeagueEconomyData;
  crafting: CraftingDataset | null;
  leagueName: string;
  patch: string;
  gameLang: GameLanguageCode;
  initialBlueprintId?: string;
  initialBlueprintNonce?: number;
  onSetPriceOverride: (blueprintId: string, priceExalted: number | null) => void;
  onSetBaseOverride: (blueprintId: string, baseCostExalted: number | null) => void;
  onSaveCustomBlueprint: (blueprint: ProfitBlueprint) => void;
  onDeleteCustomBlueprint: (blueprintId: string) => void;
  onOpenInCrafting: (itemClassId?: string, baseId?: string, minIlvl?: number) => void;
}

const TIER_META: Record<RiskTier, { label: string; badgeClass: string }> = {
  entry: {
    label: 'Entry',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  intermediate: {
    label: 'Intermediate',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  'high-end': {
    label: 'High-End',
    badgeClass: 'border-violet-400/40 bg-violet-500/15 text-violet-200',
  },
};

const STRATEGY_META: Record<EntryStrategy, { label: string; badgeClass: string }> = {
  'magic-essence': {
    label: 'Magic + Essence',
    badgeClass: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  },
  'white-base': {
    label: 'Base + Reforge',
    badgeClass: 'border-teal-500/40 bg-teal-500/15 text-teal-300',
  },
  'omen-craft': {
    label: 'Omen Craft',
    badgeClass: 'border-fuchsia-500/35 bg-fuchsia-500/15 text-fuchsia-200',
  },
  midgame: {
    label: 'Mid-Game',
    badgeClass: 'border-stone-500/40 bg-stone-500/15 text-stone-300',
  },
};

const SALVAGE_META: Record<SalvageKind, { label: string; className: string }> = {
  'reforge-3to1': {
    label: 'Reforge 3-to-1',
    className: 'border-teal-500/35 bg-teal-500/10 text-teal-200',
  },
  'salvage-bench': {
    label: 'Salvage Bench',
    className: 'border-sky-500/35 bg-sky-500/10 text-sky-200',
  },
  disenchant: {
    label: 'Disenchant (Regal)',
    className: 'border-violet-400/35 bg-violet-500/10 text-violet-200',
  },
  'liquidate-market': {
    label: 'Sell on Market',
    className: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200',
  },
  'keep-as-is': {
    label: 'No Discard',
    className: 'border-[#332E28] bg-[#161519] text-[#B9B1A3]',
  },
};

const QUICK_CURRENCIES = [
  { id: 'orb-of-augmentation', label: 'Transmute / Augment' },
  { id: 'curr-orb-of-alchemy', label: 'Orb of Alchemy' },
  { id: 'curr-regal-orb', label: 'Regal Orb' },
  { id: 'curr-exalted-orb', label: 'Exalted Orb' },
  { id: 'curr-chaos-orb', label: 'Chaos Orb' },
  { id: 'curr-orb-of-annulment', label: 'Orb of Annulment' },
  { id: 'essence-greater-body', label: 'Greater Essence of the Body' },
  { id: 'essence-greater-haste', label: 'Greater Essence of Haste' },
  { id: 'essence-greater-abrasion', label: 'Greater Essence of Abrasion' },
  { id: 'essence-greater-sorcery', label: 'Greater Essence of Sorcery' },
  { id: 'essence-greater-enhancement', label: 'Greater Essence of Enhancement' },
  { id: 'omen-greater-exaltation', label: 'Omen of Greater Exaltation' },
  { id: 'omen-sinistral-exaltation', label: 'Omen of Sinistral Exaltation' },
  { id: 'omen-dextral-exaltation', label: 'Omen of Dextral Exaltation' },
  { id: 'omen-whittling', label: 'Omen of Whittling' },
];

function formatCompactPrice(exalted: number, divineRate: number): string {
  const smart = formatPriceSmart(Math.abs(exalted), divineRate);
  return exalted < 0 ? `-${smart.primary}` : smart.primary;
}

export function ProfitCraftPanel({
  blueprints,
  customBlueprints,
  profitPrices,
  priceOverrides,
  baseOverrides,
  economy,
  crafting,
  leagueName,
  patch,
  gameLang,
  initialBlueprintId,
  initialBlueprintNonce = 0,
  onSetPriceOverride,
  onSetBaseOverride,
  onSaveCustomBlueprint,
  onDeleteCustomBlueprint,
  onOpenInCrafting,
}: ProfitCraftPanelProps) {
  const divineRate = economy.rates.divineInExalted || 300;
  const marketAbortRef = useRef<AbortController | null>(null);
  const activeDrawerBpIdRef = useRef<string | null>(null);

  // Top Control Bar state
  const [budgetRaw, setBudgetRaw] = useState('');
  const deferredBudgetRaw = useDeferredValue(budgetRaw);
  const [budgetUnit, setBudgetUnit] = useState<'ex' | 'div'>('ex');
  const [riskMode, setRiskMode] = useState<BudgetRiskMode>('p90');
  const [sortKey, setSortKey] = useState<ProfitSortKey>('profit');
  const [tierFilter, setTierFilter] = useState<RiskTier | 'all'>('all');
  const [strategyFilter, setStrategyFilter] = useState<EntryStrategy | 'all'>('all');

  // Detail Drawer state (Progressive Disclosure: override editor & math accordion start collapsed)
  const [selectedBlueprintId, setSelectedBlueprintId] = useState<string | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [overrideInput, setOverrideInput] = useState('');
  const [overrideUnit, setOverrideUnit] = useState<'ex' | 'div'>('ex');
  const [baseOverrideInput, setBaseOverrideInput] = useState('');
  const [baseOverrideUnit, setBaseOverrideUnit] = useState<'ex' | 'div'>('ex');
  const [baseDirty, setBaseDirty] = useState(false);
  const [showOverrideEditor, setShowOverrideEditor] = useState(false);
  const [showMathDetails, setShowMathDetails] = useState(false);
  const [marketValidation, setMarketValidation] = useState<MarketValidationSnapshot | null>(null);
  const [routeBaseValidation, setRouteBaseValidation] = useState<{
    label: string;
    snapshot: MarketValidationSnapshot;
  } | null>(null);
  const [liveRouteBases, setLiveRouteBases] = useState<
    Partial<Record<Exclude<CraftRouteKind, 'buy-direct'>, number | null>>
  >({});
  const [liveBuyDirectAsk, setLiveBuyDirectAsk] = useState<number | null>(null);
  const [isCheckingMarket, setIsCheckingMarket] = useState(false);
  const lastOpenedNonceRef = useRef<number>(0);

  // Custom Blueprint Creator Modal state
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftTier, setDraftTier] = useState<RiskTier>('intermediate');
  const [draftBaseName, setDraftBaseName] = useState('');
  const [draftIlvl, setDraftIlvl] = useState('82');
  const [draftBaseCost, setDraftBaseCost] = useState('10');
  const [draftSellPrice, setDraftSellPrice] = useState('250');
  const [draftSellUnit, setDraftSellUnit] = useState<'ex' | 'div'>('ex');
  const [draftConsumesBase, setDraftConsumesBase] = useState(true);
  const [draftSteps, setDraftSteps] = useState<
    Array<{
      action: string;
      currencyId: string;
      qty: string;
      hitPct: string;
      instruction: string;
      stopCondition: string;
    }>
  >([
    {
      action: 'Transmute + Augment',
      currencyId: 'orb-of-augmentation',
      qty: '1',
      hitPct: '12',
      instruction: 'Roll ilvl 82+ base fishing for T1 primary mod.',
      stopCondition: 'Discard or reforge base if primary mod misses.',
    },
    {
      action: 'Regal + Exalted Slam',
      currencyId: 'curr-exalted-orb',
      qty: '2',
      hitPct: '35',
      instruction: 'Upgrade with Regal and slam Exalted Orbs to finish.',
      stopCondition: 'List as-is if 3+ useful mods land.',
    },
  ]);

  // Base icon lookup from crafting dataset
  const baseLookup = useMemo(() => {
    const byName = new Map<string, { iconUrl?: string; classId: string; baseId: string }>();
    for (const cls of crafting?.itemClasses ?? []) {
      for (const b of cls.bases) {
        byName.set(b.en.toLowerCase(), {
          iconUrl: b.iconUrl ?? cls.iconUrl,
          classId: cls.id,
          baseId: b.id,
        });
      }
    }
    return byName;
  }, [crafting]);

  // Parse user budget in Exalted Orbs (null = empty/unfiltered)
  const budgetExalted = useMemo(() => {
    const trimmed = deferredBudgetRaw.trim().replace(',', '.');
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return budgetUnit === 'div' ? parsed * divineRate : parsed;
  }, [deferredBudgetRaw, budgetUnit, divineRate]);

  // Merge official + custom blueprints and compute EV / P90 / Profit / ROI
  const allMetrics = useMemo<ProfitBlueprintMetrics[]>(() => {
    const merged = [...customBlueprints, ...blueprints];
    return merged.map((bp) =>
      calculateBlueprintProfit({
        blueprint: bp,
        economy,
        crafting,
        leagueProfitPrices: profitPrices,
        manualSellPriceOverrideExalted:
          typeof priceOverrides[bp.id] === 'number' ? priceOverrides[bp.id] : null,
        manualBaseCostOverrideExalted:
          typeof baseOverrides[bp.id] === 'number' ? baseOverrides[bp.id] : null,
      })
    );
  }, [blueprints, customBlueprints, economy, crafting, profitPrices, priceOverrides, baseOverrides]);

  // Filter by tier + route strategy + budget/risk profile, then sort
  const visibleMetrics = useMemo(() => {
    const filtered = allMetrics.filter((m) => {
      if (tierFilter !== 'all' && m.blueprint.tier !== tierFilter) return false;
      if (strategyFilter !== 'all' && m.blueprint.entryStrategy !== strategyFilter) return false;
      if (budgetExalted !== null) {
        if (riskMode === 'p90' && m.p90BudgetExalted > budgetExalted) return false;
        if (riskMode === 'ev' && m.evCostExalted > budgetExalted) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortKey === 'cost') {
        return a.evCostExalted - b.evCostExalted;
      }
      // Keep verified profitable crafts ranked above unverified fallback-base estimates
      if (a.hasUnverifiedBaseWarning !== b.hasUnverifiedBaseWarning) {
        return a.hasUnverifiedBaseWarning ? 1 : -1;
      }
      if (sortKey === 'roi') {
        const aRoi = a.roiPercent ?? -Infinity;
        const bRoi = b.roiPercent ?? -Infinity;
        return bRoi - aRoi;
      }
      const aProf = a.netProfitExalted ?? -Infinity;
      const bProf = b.netProfitExalted ?? -Infinity;
      return bProf - aProf;
    });
  }, [allMetrics, tierFilter, strategyFilter, budgetExalted, riskMode, sortKey]);

  const selectedMetrics = useMemo(() => {
    if (!selectedBlueprintId) return null;
    const baseItem = allMetrics.find((m) => m.blueprint.id === selectedBlueprintId);
    if (!baseItem) return null;
    const hasLiveOrRouteSelection =
      selectedRouteId !== null ||
      Object.keys(liveRouteBases).length > 0 ||
      liveBuyDirectAsk !== null;
    if (!hasLiveOrRouteSelection) return baseItem;
    return calculateBlueprintProfit({
      blueprint: baseItem.blueprint,
      economy,
      crafting,
      leagueProfitPrices: profitPrices,
      manualSellPriceOverrideExalted:
        typeof priceOverrides[baseItem.blueprint.id] === 'number'
          ? priceOverrides[baseItem.blueprint.id]
          : null,
      manualBaseCostOverrideExalted:
        typeof baseOverrides[baseItem.blueprint.id] === 'number'
          ? baseOverrides[baseItem.blueprint.id]
          : null,
      selectedRouteId,
      liveRouteBasePrices: liveRouteBases,
      liveBuyDirectAskExalted: liveBuyDirectAsk,
    });
  }, [
    allMetrics,
    selectedBlueprintId,
    selectedRouteId,
    liveRouteBases,
    liveBuyDirectAsk,
    economy,
    crafting,
    profitPrices,
    priceOverrides,
    baseOverrides,
  ]);

  // On-demand Markov MDP Recovery Advisor (runs ONLY for the single open drawer blueprint, <1.5ms!)
  const selectedMarkovRecovery = useMemo(() => {
    if (!selectedMetrics || !crafting) return null;
    const bp = selectedMetrics.blueprint;
    const cls = crafting.itemClasses.find((c) => c.id === bp.itemClassId);
    if (!cls) return null;
    const baseObj = cls.bases.find(
      (b) => b.id === bp.baseId || b.en.toLowerCase() === bp.baseItemEn.toLowerCase()
    );
    const allMods = getAvailableModsForClass(
      crafting.modGroups,
      cls.id,
      bp.minIlvl,
      undefined,
      baseObj?.tags
    );

    // Align Markov Recovery targets strictly with the ACTIVE route's steps & targetMaxTier!
    const targetSpecs = new Map<string, number | null>();
    const activeRouteSpec = (bp.routes ?? []).find((r) => r.id === selectedMetrics.activeRouteId);
    if (activeRouteSpec?.boughtMagicModGroup) {
      targetSpecs.set(activeRouteSpec.boughtMagicModGroup.toLowerCase(), null);
    } else if (!activeRouteSpec && bp.boughtMagicModGroup) {
      targetSpecs.set(bp.boughtMagicModGroup.toLowerCase(), null);
    }
    for (const sm of selectedMetrics.stepMetrics) {
      if (sm.step.targetModGroup) {
        const key = sm.step.targetModGroup.toLowerCase();
        const maxTier =
          typeof sm.step.targetMaxTier === 'number' && sm.step.targetMaxTier >= 1
            ? sm.step.targetMaxTier
            : null;
        if (!targetSpecs.has(key)) {
          targetSpecs.set(key, maxTier);
        }
      }
    }

    const targets: SlottedTargetMod[] = [];
    let pCount = 0;
    let sCount = 0;
    for (const [mg, maxTier] of targetSpecs.entries()) {
      const match = allMods.find((m) => m.group.modGroup.toLowerCase() === mg);
      if (!match) continue;
      if (match.group.slot === 'prefix' && pCount >= 2) continue;
      if (match.group.slot === 'suffix' && sCount >= 2) continue;
      if (match.group.slot === 'prefix') pCount++;
      else sCount++;

      const eligibleTiers =
        maxTier !== null
          ? match.availableTiers.filter((t) => t.tier <= maxTier)
          : match.availableTiers;
      const targetWeight =
        eligibleTiers.reduce((acc, t) => acc + t.weight, 0) || match.totalGroupWeight;
      targets.push({
        groupId: match.group.id,
        modGroup: match.group.modGroup,
        slot: match.group.slot,
        labelEn: match.group.labelEn,
        targetWeight,
        groupWeight: match.totalGroupWeight,
        minIlvl: eligibleTiers[0]?.minIlvl ?? bp.minIlvl,
        tierNum: maxTier === 1 ? 1 : null,
      });
    }
    if (targets.length === 0) return null;

    const plan = solveMarkovCraftingPlan({
      itemClassId: cls.id,
      allClassMods: allMods,
      slottedTargets: targets,
      economy,
      baseCostExalted: Math.max(1, selectedMetrics.baseCostExalted),
    });
    return plan.recoveryAdvice;
  }, [selectedMetrics, crafting, economy]);

  const syncSellInputFromEx = (ex: number | null) => {
    if (ex !== null && Number.isFinite(ex)) {
      if (ex >= divineRate) {
        setOverrideUnit('div');
        setOverrideInput((ex / divineRate).toFixed(2));
      } else {
        setOverrideUnit('ex');
        setOverrideInput(String(Math.round(ex)));
      }
    } else {
      setOverrideUnit('ex');
      setOverrideInput('');
    }
  };

  const syncBaseInputFromEx = (ex: number) => {
    if (ex >= divineRate) {
      setBaseOverrideUnit('div');
      setBaseOverrideInput((ex / divineRate).toFixed(2));
    } else {
      setBaseOverrideUnit('ex');
      setBaseOverrideInput(String(Number(ex.toFixed(1))));
    }
  };

  const closeDetailDrawer = () => {
    marketAbortRef.current?.abort();
    marketAbortRef.current = null;
    activeDrawerBpIdRef.current = null;
    setSelectedBlueprintId(null);
    setSelectedRouteId(null);
    setLiveRouteBases({});
    setLiveBuyDirectAsk(null);
    setIsCheckingMarket(false);
  };

  const openDetailDrawer = (metrics: ProfitBlueprintMetrics) => {
    marketAbortRef.current?.abort();
    marketAbortRef.current = null;
    activeDrawerBpIdRef.current = metrics.blueprint.id;
    setSelectedBlueprintId(metrics.blueprint.id);
    setSelectedRouteId(null); // Always open directly on the mathematically optimal route!
    setLiveRouteBases({});
    setLiveBuyDirectAsk(null);
    setShowMathDetails(false);
    setMarketValidation(null);
    setRouteBaseValidation(null);
    setBaseDirty(false);
    setIsCheckingMarket(false);
    setShowOverrideEditor(metrics.sellPriceExalted === null);
    syncSellInputFromEx(metrics.sellPriceExalted);
    syncBaseInputFromEx(metrics.baseCostExalted);
  };

  // Auto-open blueprint drawer when jumped from Scanner's Profit Craft Base Banner!
  useEffect(() => {
    if (
      !initialBlueprintId ||
      initialBlueprintNonce <= 0 ||
      initialBlueprintNonce === lastOpenedNonceRef.current
    ) {
      return;
    }
    const found = allMetrics.find((m) => m.blueprint.id === initialBlueprintId);
    if (found) {
      lastOpenedNonceRef.current = initialBlueprintNonce;
      openDetailDrawer(found);
    }
  }, [initialBlueprintId, initialBlueprintNonce, allMetrics]);

  const applyManualOverride = () => {
    if (!selectedMetrics) return;
    const parsedSell = Number(overrideInput.replace(',', '.'));
    if (!overrideInput.trim() || !Number.isFinite(parsedSell) || parsedSell < 0) {
      onSetPriceOverride(selectedMetrics.blueprint.id, null);
    } else {
      const exVal = overrideUnit === 'div' ? parsedSell * divineRate : parsedSell;
      onSetPriceOverride(selectedMetrics.blueprint.id, Number(exVal.toFixed(2)));
    }

    // Only write Base override if the user actually modified the Base field (prevents accidental phantom overrides!)
    if (baseDirty) {
      const parsedBase = Number(baseOverrideInput.replace(',', '.'));
      if (!baseOverrideInput.trim() || !Number.isFinite(parsedBase) || parsedBase < 0) {
        onSetBaseOverride(selectedMetrics.blueprint.id, null);
      } else {
        const baseExVal = baseOverrideUnit === 'div' ? parsedBase * divineRate : parsedBase;
        onSetBaseOverride(selectedMetrics.blueprint.id, Number(baseExVal.toFixed(2)));
      }
      setBaseDirty(false);
    }
  };

  const handleCheckLiveMarket = async () => {
    if (!selectedMetrics || isCheckingMarket) return;
    marketAbortRef.current?.abort();
    const controller = new AbortController();
    marketAbortRef.current = controller;
    const targetBpId = selectedMetrics.blueprint.id;
    activeDrawerBpIdRef.current = targetBpId;

    setIsCheckingMarket(true);
    const bp = selectedMetrics.blueprint;
    const activeRoute = selectedMetrics.evaluatedRoutes.find(
      (r) => r.id === selectedMetrics.activeRouteId
    );
    try {
      const rareRes = await fetchMarketValidation({
        league: leagueName,
        baseItemEn: bp.baseItemEn,
        rarity: 'rare',
        minIlvl: bp.rareTradeFilter?.minIlvl ?? bp.minIlvl,
        filterSpec: bp.rareTradeFilter,
        signal: controller.signal,
      });
      if (controller.signal.aborted || activeDrawerBpIdRef.current !== targetBpId) return;
      setMarketValidation(rareRes);
      if (rareRes.available && rareRes.medianExalted !== null) {
        setLiveBuyDirectAsk(rareRes.medianExalted);
      }

      if (
        rareRes.available &&
        activeRoute &&
        activeRoute.kind !== 'buy-direct' &&
        activeRoute.basePriceSource === 'fallback'
      ) {
        await new Promise((r) => setTimeout(r, 2400));
        if (controller.signal.aborted || activeDrawerBpIdRef.current !== targetBpId) return;
        const rRes = await fetchMarketValidation({
          league: leagueName,
          baseItemEn: bp.baseItemEn,
          rarity: activeRoute.entryRarity,
          minIlvl: activeRoute.baseTradeFilter?.minIlvl ?? bp.minIlvl,
          filterSpec: activeRoute.baseTradeFilter,
          signal: controller.signal,
        });
        if (controller.signal.aborted || activeDrawerBpIdRef.current !== targetBpId) return;
        if (rRes.available && rRes.medianExalted !== null) {
          setLiveRouteBases((prev) => ({
            ...prev,
            [activeRoute.kind]: rRes.medianExalted,
          }));
        }
        const routeBaseLabel =
          activeRoute.kind === 'magic-essence'
            ? 'Magic Base'
            : activeRoute.kind === 'semi-rare-omen'
            ? 'Semi-Rare Base'
            : 'Normal Base';
        setRouteBaseValidation({ label: routeBaseLabel, snapshot: rRes });
      }
    } catch {
      if (controller.signal.aborted || activeDrawerBpIdRef.current !== targetBpId) return;
      setMarketValidation({
        available: false,
        reason: 'network_error',
        league: leagueName,
        baseItemEn: bp.baseItemEn,
        rarity: 'rare',
        minIlvl: bp.minIlvl,
        lowestListingExalted: null,
        medianExalted: null,
        conservativeSellExalted: null,
        listingCount: 0,
        liquidity: 'low',
        checkedAt: new Date().toISOString(),
      });
    } finally {
      if (activeDrawerBpIdRef.current === targetBpId) {
        setIsCheckingMarket(false);
      }
    }
  };

  const handleCreateCustomBlueprint = () => {
    const title = draftTitle.trim();
    const baseName = draftBaseName.trim();
    if (!title || !baseName) return;

    const ilvl = Math.max(1, Math.min(100, Number(draftIlvl) || 82));
    const baseCost = Math.max(0, Number(draftBaseCost.replace(',', '.')) || 0);
    const sellParsed = Number(draftSellPrice.replace(',', '.'));
    const sellEx =
      draftSellPrice.trim() && Number.isFinite(sellParsed) && sellParsed >= 0
        ? draftSellUnit === 'div'
          ? sellParsed * divineRate
          : sellParsed
        : undefined;

    const matchedBase = baseLookup.get(baseName.toLowerCase());

    const steps: CraftStep[] = draftSteps
      .filter((s) => s.action.trim().length > 0)
      .map((s, idx) => {
        const pct = Math.max(0.5, Math.min(100, Number(s.hitPct.replace(',', '.')) || 25));
        const qty = Math.max(0.1, Number(s.qty.replace(',', '.')) || 1);
        const instr = s.instruction.trim() || s.action.trim();
        const stop = s.stopCondition.trim() || 'Stop once target modifiers land.';
        return {
          order: idx + 1,
          action: s.action.trim(),
          currencyId: s.currencyId,
          currencyQtyPerTry: qty,
          consumesBaseOnFail: idx === 0 ? draftConsumesBase : false,
          fallbackHitChance: Number((pct / 100).toFixed(4)),
          instructionEn: instr,
          instructionPt: instr,
          stopConditionEn: stop,
          stopConditionPt: stop,
        };
      });

    if (steps.length === 0) return;

    const newBp: ProfitBlueprint = {
      id: `custom-bp-${Date.now()}`,
      patch,
      titleEn: title,
      titlePt: title,
      tier: draftTier,
      itemClassId: matchedBase?.classId,
      baseId: matchedBase?.baseId,
      baseItemEn: baseName,
      baseItemPt: baseName,
      minIlvl: ilvl,
      baseCostExaltedFallback: baseCost,
      targetModsEn: steps.map((s) => s.action),
      tradeQueryUrl: buildOfficialPoE2TradeUrl({
        leagueName,
        itemNameEn: baseName,
        baseTypeEn: baseName,
        rarity: 'rare',
        minIlvl: ilvl,
      }),
      steps,
      isCustom: true,
      manualSellPriceExalted: sellEx,
    };

    onSaveCustomBlueprint(newBp);
    setCreatorOpen(false);
    setDraftTitle('');
    setDraftBaseName('');
  };

  const usePtText = gameLang === 'pt-BR';

  return (
    <div className="flex flex-col gap-3">
      {/* 5.1 TOP CONTROL BAR: Budget + Risk Profile + Sort + Create */}
      <section className="poe-tooltip-frame rounded-2xl p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Coins className="h-4 w-4 text-[#C8A45D]" />
            <h2 className="poe-serif text-sm font-bold text-[#E5C682]">Profit Crafting</h2>
            <span className="rounded-full border border-[#2A2622] bg-[#0B0B0D] px-2 py-0.5 font-mono text-[10px] text-[#9E9587]">
              {visibleMetrics.length}/{allMetrics.length}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setCreatorOpen(true)}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#C8A45D]/60 bg-[#C8A45D]/20 px-2.5 text-[11px] font-bold text-[#F3DFAF] active:scale-95"
          >
            <Plus className="h-3.5 w-3.5" />
            My Blueprint
          </button>
        </div>

        {/* Budget Input + Ex/Div Switch */}
        <div className="mt-2.5 flex items-center gap-2">
          <div className="relative flex-1">
            <input
              type="number"
              inputMode="decimal"
              min="0"
              value={budgetRaw}
              onChange={(e) => setBudgetRaw(e.target.value)}
              placeholder="My Budget (empty = show all)"
              aria-label="My Budget"
              className="h-10 w-full rounded-xl border border-[#2A2622] bg-[#0B0B0D] px-3 pr-16 text-xs font-semibold text-[#E8E2D5] placeholder:font-normal placeholder:text-[#736B60] focus:border-[#C8A45D] focus:outline-none"
            />
            {budgetRaw && (
              <button
                type="button"
                onClick={() => setBudgetRaw('')}
                aria-label="Clear budget"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#8E867A] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex h-10 shrink-0 rounded-xl border border-[#2A2622] bg-[#0B0B0D] p-0.5">
            <button
              type="button"
              onClick={() => setBudgetUnit('ex')}
              className={`rounded-lg px-2.5 text-xs font-bold transition ${
                budgetUnit === 'ex'
                  ? 'bg-[#C8A45D] text-[#0B0B0D]'
                  : 'text-[#9E9587]'
              }`}
            >
              Ex
            </button>
            <button
              type="button"
              onClick={() => setBudgetUnit('div')}
              className={`rounded-lg px-2.5 text-xs font-bold transition ${
                budgetUnit === 'div'
                  ? 'bg-[#C8A45D] text-[#0B0B0D]'
                  : 'text-[#9E9587]'
              }`}
            >
              Div
            </button>
          </div>
        </div>

        {/* Risk Profile Toggle (Safe P90 vs Aggressive EV) */}
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setRiskMode('p90')}
            className={`flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border text-[11px] font-semibold transition ${
              riskMode === 'p90'
                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                : 'border-[#2A2622] bg-[#101014] text-[#9E9587]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Safe (P90 Budget)
          </button>
          <button
            type="button"
            onClick={() => setRiskMode('ev')}
            className={`flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border text-[11px] font-semibold transition ${
              riskMode === 'ev'
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                : 'border-[#2A2622] bg-[#101014] text-[#9E9587]'
            }`}
          >
            <TrendingUp className="h-3.5 w-3.5" />
            Aggressive (EV Avg)
          </button>
        </div>

        {/* Sort + Tier Filter Chips */}
        <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {(
            [
              { id: 'profit', label: 'Highest Profit' },
              { id: 'roi', label: 'Highest ROI %' },
              { id: 'cost', label: 'Lowest Cost' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSortKey(opt.id)}
              className={`min-h-[30px] shrink-0 rounded-full border px-2.5 text-[11px] font-semibold ${
                sortKey === opt.id
                  ? 'border-[#C8A45D] bg-[#C8A45D] text-[#0B0B0D]'
                  : 'border-[#2A2622] bg-[#121216] text-[#B9B1A3]'
              }`}
            >
              {opt.label}
            </button>
          ))}
          <span className="mx-0.5 h-4 w-px shrink-0 bg-[#2A2622]" />
          {(['all', 'entry', 'intermediate', 'high-end'] as const).map((tier) => (
            <button
              key={tier}
              type="button"
              onClick={() => setTierFilter(tier)}
              className={`min-h-[30px] shrink-0 rounded-full border px-2.5 text-[11px] font-medium ${
                tierFilter === tier
                  ? 'border-[#C8A45D]/70 bg-[#C8A45D]/20 text-[#E5C682]'
                  : 'border-[#2A2622] bg-[#101014] text-[#8E867A]'
              }`}
            >
              {tier === 'all' ? 'All Tiers' : TIER_META[tier].label}
            </button>
          ))}
        </div>

        {/* Route / Entry Strategy Chips */}
        <div className="mt-1.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {(
            ['all', 'magic-essence', 'white-base', 'omen-craft', 'midgame'] as const
          ).map((strat) => (
            <button
              key={strat}
              type="button"
              onClick={() => setStrategyFilter(strat)}
              className={`min-h-[26px] shrink-0 rounded-full border px-2.5 text-[10px] font-semibold ${
                strategyFilter === strat
                  ? 'border-sky-400/70 bg-sky-500/20 text-sky-200'
                  : 'border-[#24211D] bg-[#0E0E12] text-[#8E867A]'
              }`}
            >
              {strat === 'all' ? 'All Routes' : STRATEGY_META[strat].label}
            </button>
          ))}
        </div>
      </section>

      {/* 5.2 OPPORTUNITY CARDS LIST */}
      {visibleMetrics.length === 0 ? (
        <div className="poe-card rounded-2xl p-6 text-center">
          <p className="text-xs font-semibold text-[#D6CFC2]">
            No blueprints match your current budget and risk profile.
          </p>
          <p className="mt-1 text-[11px] text-[#8E867A]">
            Try switching from Safe (P90) to Aggressive (EV), increasing your budget, or creating a
            custom blueprint.
          </p>
          {budgetExalted !== null && riskMode === 'p90' && (
            <button
              type="button"
              onClick={() => setRiskMode('ev')}
              className="mt-3 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-300"
            >
              Switch to Aggressive (EV)
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {visibleMetrics.map((m) => {
            const bp = m.blueprint;
            const tierMeta = TIER_META[bp.tier];
            const baseInfo = baseLookup.get(bp.baseItemEn.toLowerCase());
            const isSafeP90 =
              budgetExalted !== null && budgetExalted >= m.p90BudgetExalted;
            const isRiskyEv =
              budgetExalted !== null &&
              !isSafeP90 &&
              budgetExalted >= m.evCostExalted;
            const profitPositive = (m.netProfitExalted ?? 0) >= 0;

            return (
              <button
                key={bp.id}
                type="button"
                onClick={() => openDetailDrawer(m)}
                className="poe-card poe-list-item poe-press w-full rounded-2xl p-3.5 text-left hover:border-[#C8A45D]/50"
              >
                {/* Header: Icon + Title + Tier + Safety Badge */}
                <div className="flex items-start gap-2.5">
                  <GameItemIcon
                    src={baseInfo?.iconUrl}
                    alt={bp.baseItemEn}
                    category="base"
                    rarity="rare"
                    size="md"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${tierMeta.badgeClass}`}
                      >
                        {tierMeta.label}
                      </span>
                      {m.buyDirectBeatsCrafting ? (
                        <span className="rounded-md border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[9px] font-bold text-rose-300">
                          Buy Direct Cheaper
                        </span>
                      ) : (
                        <span className="rounded-md border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-sky-200">
                          ★ {usePtText ? m.optimalRouteLabelPt : m.optimalRouteLabelEn}
                        </span>
                      )}
                      {m.liquidity && m.priceSourceKind === 'live_trade' && (
                        <span
                          className={`rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${
                            m.liquidity === 'high'
                              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                              : m.liquidity === 'medium'
                              ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                              : 'border-rose-500/35 bg-rose-500/10 text-rose-300'
                          }`}
                        >
                          {m.liquidity} liq
                        </span>
                      )}
                      {m.hasUnverifiedBaseWarning && (
                        <span className="rounded-md border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-200">
                          Base Est.
                        </span>
                      )}
                      {bp.isCustom && (
                        <span className="rounded-md border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#E5C682]">
                          Custom
                        </span>
                      )}
                      {isSafeP90 && (
                        <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[9px] font-bold text-emerald-300">
                          🟢 Safe (P90)
                        </span>
                      )}
                      {isRiskyEv && (
                        <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[9px] font-bold text-amber-300">
                          🟡 Risky (EV)
                        </span>
                      )}
                    </div>

                    <div className="poe-serif mt-1 truncate text-sm font-bold text-[#F3E5C8]">
                      {bp.titleEn}
                    </div>
                    <div className="truncate text-[11px] text-[#9E9587]">
                      {bp.baseItemEn}
                      {usePtText && bp.baseItemPt !== bp.baseItemEn ? ` (${bp.baseItemPt})` : ''} •
                      ilvl {bp.minIlvl}+
                    </div>
                    {bp.metaBuilds && bp.metaBuilds.length > 0 && (
                      <div className="mt-0.5 truncate text-[10px] text-[#7D756A]">
                        Meta: {bp.metaBuilds.slice(0, 2).join(' · ')}
                      </div>
                    )}
                  </div>
                </div>

                {/* 3 Compact Financial Metric Columns */}
                <div className="mt-3 grid grid-cols-3 gap-1.5 rounded-xl border border-[#24211D] bg-[#0B0B0D]/85 p-2">
                  <div>
                    <div className="text-[9px] uppercase tracking-wide text-[#8E867A]">EV Cost</div>
                    <div className="mt-0.5 text-xs font-bold text-[#E8E2D5]">
                      {formatCompactPrice(m.evCostExalted, divineRate)}
                    </div>
                    <div className="text-[10px] text-[#7D756A]">
                      P90: {formatCompactPrice(m.p90BudgetExalted, divineRate)}
                    </div>
                  </div>

                  <div className="border-x border-[#23201C] px-2">
                    <div className="flex items-center gap-1 text-[9px] uppercase tracking-wide text-[#8E867A]">
                      <span>Est. Sell</span>
                      {m.isManualPriceOverride && (
                        <Pencil className="h-2.5 w-2.5 text-[#E5C682]" />
                      )}
                    </div>
                    {m.sellPriceExalted !== null ? (
                      <>
                        <div className="mt-0.5 text-xs font-bold text-[#E5C682]">
                          {formatCompactPrice(m.sellPriceExalted, divineRate)}
                        </div>
                        <div
                          className={`text-[10px] ${
                            m.priceSourceKind === 'live_trade'
                              ? 'text-emerald-400/90'
                              : m.priceSourceKind === 'manual_override'
                              ? 'text-[#E5C682]'
                              : 'text-amber-300/85'
                          }`}
                        >
                          {m.priceSourceKind === 'manual_override'
                            ? 'Manual'
                            : m.priceSourceKind === 'live_trade'
                            ? `Live Trade (${m.sampleSize})`
                            : 'Est. baseline'}
                        </div>
                      </>
                    ) : (
                      <div className="mt-1 text-[11px] font-semibold text-amber-300">
                        Set price →
                      </div>
                    )}
                  </div>

                  <div className="pl-1 text-right">
                    <div className="text-[9px] uppercase tracking-wide text-[#8E867A]">
                      Profit / ROI
                    </div>
                    {m.netProfitExalted !== null ? (
                      <>
                        <div
                          className={`mt-0.5 text-xs font-bold ${
                            profitPositive ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {profitPositive ? '+' : ''}
                          {formatCompactPrice(m.netProfitExalted, divineRate)}
                        </div>
                        <div
                          className={`font-mono text-[10px] font-semibold ${
                            profitPositive ? 'text-emerald-300/85' : 'text-rose-300/85'
                          }`}
                        >
                          {m.roiPercent !== null
                            ? `${m.roiPercent >= 0 ? '+' : ''}${m.roiPercent}% ROI`
                            : '—'}
                        </div>
                      </>
                    ) : (
                      <div className="mt-1 text-xs text-[#7D756A]">—</div>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* ================================================================= */}
      {/* 5.3 BLUEPRINT DETAIL DRAWER (Override + Trade + Craft Stepper)    */}
      {/* ================================================================= */}
      <BottomSheet
        open={Boolean(selectedMetrics)}
        onClose={closeDetailDrawer}
        maxHeightClass="max-h-[88dvh]"
        header={
          selectedMetrics && (
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                      TIER_META[selectedMetrics.blueprint.tier].badgeClass
                    }`}
                  >
                    {TIER_META[selectedMetrics.blueprint.tier].label}
                  </span>
                  {selectedMetrics.blueprint.entryStrategy && (
                    <span
                      className={`rounded-md border px-1.5 py-0.5 text-[9px] font-semibold ${
                        STRATEGY_META[selectedMetrics.blueprint.entryStrategy].badgeClass
                      }`}
                    >
                      {STRATEGY_META[selectedMetrics.blueprint.entryStrategy].label}
                    </span>
                  )}
                  <span className="text-[10px] text-[#9E9587]">
                    Patch {selectedMetrics.blueprint.patch} • ilvl{' '}
                    {selectedMetrics.blueprint.minIlvl}+
                  </span>
                </div>
                <h3 className="poe-serif mt-0.5 text-base font-bold text-[#F3E5C8]">
                  {selectedMetrics.blueprint.titleEn}
                </h3>
                <p className="text-xs text-[#A8A092]">
                  Base: {selectedMetrics.blueprint.baseItemEn}
                  {usePtText &&
                  selectedMetrics.blueprint.baseItemPt !== selectedMetrics.blueprint.baseItemEn
                    ? ` (${selectedMetrics.blueprint.baseItemPt})`
                    : ''}{' '}
                  • ~{formatCompactPrice(selectedMetrics.baseCostExalted, divineRate)}/base
                  {selectedMetrics.usesReforgeRecycling
                    ? ' (3:1 Reforge)'
                    : selectedMetrics.baseConsumedOnStep1Fail
                    ? ' (cycled)'
                    : ''}
                </p>
                {selectedMetrics.blueprint.metaBuilds &&
                  selectedMetrics.blueprint.metaBuilds.length > 0 && (
                    <p className="mt-0.5 text-[10px] text-[#8E867A]">
                      Meta demand: {selectedMetrics.blueprint.metaBuilds.join(' · ')}
                    </p>
                  )}
              </div>
              <button
                type="button"
                onClick={() => closeDetailDrawer()}
                aria-label="Close blueprint details"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D] text-[#9E9587]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )
        }
      >
        {selectedMetrics && (
          <div className="mt-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pr-0.5">
              {/* Clean Financial Summary + Collapsible Sell Price Override */}
              <div className="rounded-xl border border-[#2A2622] bg-[#0B0B0D]/90 p-3">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div>
                    <div className="text-[10px] text-[#8E867A]">EV Cost</div>
                    <div className="text-sm font-bold text-[#E8E2D5]">
                      {formatCompactPrice(selectedMetrics.evCostExalted, divineRate)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#8E867A]">P90 Budget</div>
                    <div className="text-sm font-bold text-amber-300">
                      {formatCompactPrice(selectedMetrics.p90BudgetExalted, divineRate)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#8E867A]">Net Profit</div>
                    <div
                      className={`text-sm font-bold ${
                        (selectedMetrics.netProfitExalted ?? 0) >= 0
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {selectedMetrics.netProfitExalted !== null
                        ? `${selectedMetrics.netProfitExalted >= 0 ? '+' : ''}${formatCompactPrice(
                            selectedMetrics.netProfitExalted,
                            divineRate
                          )}`
                        : '—'}
                    </div>
                    {selectedMetrics.roiPercent !== null && (
                      <div className="font-mono text-[10px] text-[#9E9587]">
                        {selectedMetrics.roiPercent >= 0 ? '+' : ''}
                        {selectedMetrics.roiPercent}% ROI
                      </div>
                    )}
                  </div>
                </div>

                {/* Unverified Base Cost Guardrail Warning */}
                {selectedMetrics.hasUnverifiedBaseWarning && (
                  <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[10px] leading-snug text-amber-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                    <span>
                      <strong>Base price is still an estimate (Est.).</strong> Check the real Magic
                      / Semi-Rare base price on Trade below and tap <strong>Sell / Edit</strong> to
                      set the real base cost before crafting.
                    </span>
                  </div>
                )}

                {/* Slim Status Row: Cost < Sell + Median P50 + Tap-to-Edit Base & Sell */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#23201D] pt-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {selectedMetrics.profitProbabilityPercent !== null && (
                      <span
                        title="Probability that a single run's craft cost stays below sell price (not market liquidity)"
                        className={`rounded-full border px-2 py-0.5 font-mono font-semibold ${
                          selectedMetrics.profitProbabilityPercent >= 70
                            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                            : selectedMetrics.profitProbabilityPercent >= 45
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                            : 'border-rose-500/35 bg-rose-500/10 text-rose-300'
                        }`}
                      >
                        Cost &lt; Sell: {selectedMetrics.profitProbabilityPercent}%
                      </span>
                    )}
                    <span className="rounded-full border border-[#2A2622] bg-[#141418] px-2 py-0.5 font-mono text-[#B9B1A3]">
                      P50: {formatCompactPrice(selectedMetrics.p50CostExalted, divineRate)}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowOverrideEditor((prev) => !prev)}
                    className="inline-flex items-center gap-1 rounded-full border border-[#2A2622] bg-[#141418] px-2.5 py-1 text-[10px] font-semibold text-[#E5C682] transition hover:border-[#C8A45D]/60"
                  >
                    <span>
                      Sell:{' '}
                      {selectedMetrics.sellPriceExalted !== null
                        ? formatCompactPrice(selectedMetrics.sellPriceExalted, divineRate)
                        : 'Set'}
                    </span>
                    <span
                      className={
                        selectedMetrics.priceSourceKind === 'live_trade'
                          ? 'text-emerald-400'
                          : selectedMetrics.priceSourceKind === 'manual_override'
                          ? 'text-[#C8A45D]'
                          : 'text-amber-300'
                      }
                    >
                      (
                      {selectedMetrics.priceSourceKind === 'manual_override'
                        ? 'Manual'
                        : selectedMetrics.priceSourceKind === 'live_trade'
                        ? `Live ${selectedMetrics.sampleSize}`
                        : 'Est.'}
                      )
                    </span>
                    <Pencil className="h-2.5 w-2.5 text-[#C8A45D]" />
                  </button>
                </div>

                {/* Collapsible Base & Sell Price Override Editor */}
                {showOverrideEditor && (
                  <div className="poe-anim-pop mt-2.5 flex flex-col gap-2 border-t border-[#23201D] pt-2.5">
                    <div className="flex items-center justify-between text-[11px] text-[#9E9587]">
                      <span className="font-medium text-[#D6CFC2]">Edit Base &amp; Sell Prices</span>
                      {(selectedMetrics.isManualPriceOverride ||
                        selectedMetrics.isManualBaseOverride) && (
                        <button
                          type="button"
                          onClick={() => {
                            onSetPriceOverride(selectedMetrics.blueprint.id, null);
                            onSetBaseOverride(selectedMetrics.blueprint.id, null);
                            setBaseDirty(false);
                            setOverrideInput('');
                            setBaseOverrideInput(
                              String(selectedMetrics.blueprint.baseCostExaltedFallback)
                            );
                            setBaseOverrideUnit('ex');
                          }}
                          className="inline-flex items-center gap-1 text-[10px] text-[#C8A45D] hover:underline"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reset both
                        </button>
                      )}
                    </div>

                    {selectedMetrics.priceSourceKind === 'estimated_baseline' && (
                      <p className="text-[10px] leading-snug text-amber-200/85">
                        Seed baseline — verify Magic/Rare listings on PoE 2 Trade and enter your
                        real Base &amp; Sell prices below.
                      </p>
                    )}

                    {/* Base Price Row */}
                    <div className="flex items-center gap-1.5">
                      <span className="w-10 shrink-0 text-[10px] font-semibold text-[#9E9587]">
                        Base
                      </span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        value={baseOverrideInput}
                        onChange={(e) => {
                          setBaseOverrideInput(e.target.value);
                          setBaseDirty(true);
                        }}
                        placeholder="Base cost..."
                        className="h-8 flex-1 rounded-lg border border-[#2A2622] bg-[#141418] px-2.5 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
                      />
                      <div className="flex h-8 rounded-lg border border-[#2A2622] bg-[#141418] p-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setBaseOverrideUnit('ex');
                            setBaseDirty(true);
                          }}
                          className={`rounded px-2 text-[10px] font-bold ${
                            baseOverrideUnit === 'ex'
                              ? 'bg-[#C8A45D] text-[#0B0B0D]'
                              : 'text-[#8E867A]'
                          }`}
                        >
                          Ex
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setBaseOverrideUnit('div');
                            setBaseDirty(true);
                          }}
                          className={`rounded px-2 text-[10px] font-bold ${
                            baseOverrideUnit === 'div'
                              ? 'bg-[#C8A45D] text-[#0B0B0D]'
                              : 'text-[#8E867A]'
                          }`}
                        >
                          Div
                        </button>
                      </div>
                    </div>

                    {/* Sell Price Row + Apply */}
                    <div className="flex items-center gap-1.5">
                      <span className="w-10 shrink-0 text-[10px] font-semibold text-[#9E9587]">
                        Sell
                      </span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        value={overrideInput}
                        onChange={(e) => setOverrideInput(e.target.value)}
                        placeholder="Sell price..."
                        className="h-8 flex-1 rounded-lg border border-[#2A2622] bg-[#141418] px-2.5 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
                      />
                      <div className="flex h-8 rounded-lg border border-[#2A2622] bg-[#141418] p-0.5">
                        <button
                          type="button"
                          onClick={() => setOverrideUnit('ex')}
                          className={`rounded px-2 text-[10px] font-bold ${
                            overrideUnit === 'ex'
                              ? 'bg-[#C8A45D] text-[#0B0B0D]'
                              : 'text-[#8E867A]'
                          }`}
                        >
                          Ex
                        </button>
                        <button
                          type="button"
                          onClick={() => setOverrideUnit('div')}
                          className={`rounded px-2 text-[10px] font-bold ${
                            overrideUnit === 'div'
                              ? 'bg-[#C8A45D] text-[#0B0B0D]'
                              : 'text-[#8E867A]'
                          }`}
                        >
                          Div
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          applyManualOverride();
                          setShowOverrideEditor(false);
                        }}
                        className="h-8 rounded-lg bg-[#C8A45D] px-3 text-xs font-bold text-[#0B0B0D] active:scale-95"
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Automatic Multi-Route Optimizer Switcher (Opens on Optimal Route by Default) */}
              {selectedMetrics.evaluatedRoutes.length > 1 && (
                <div className="rounded-xl border border-[#2A2622] bg-[#0E0E13] p-2.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-[#E5C682]">
                      Route Optimizer
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[9px] font-bold ${
                        selectedMetrics.buyDirectBeatsCrafting
                          ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                          : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {selectedMetrics.buyDirectBeatsCrafting
                        ? 'Cheaper to Buy Direct'
                        : `Optimal: ${
                            usePtText
                              ? selectedMetrics.optimalRouteLabelPt
                              : selectedMetrics.optimalRouteLabelEn
                          }`}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {selectedMetrics.evaluatedRoutes.map((route) => {
                      const isBuyDirect = route.kind === 'buy-direct';
                      const isSelected = !isBuyDirect && route.id === selectedMetrics.activeRouteId;
                      const label = usePtText ? route.labelPt : route.labelEn;

                      if (isBuyDirect) {
                        return (
                          <div
                            key={route.id}
                            className={`rounded-lg border px-2.5 py-1.5 text-left ${
                              route.isOptimal
                                ? 'border-rose-500/55 bg-rose-500/15'
                                : 'border-[#25221E] bg-[#141418]/70'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 text-[10px] font-semibold text-[#D6CFC2]">
                              <span className="truncate">{label}</span>
                              {route.isOptimal && (
                                <span className="shrink-0 rounded bg-rose-500/25 px-1 text-[8px] font-bold text-rose-200">
                                  ★ BEST
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] font-bold text-[#F3E5C8]">
                              {formatCompactPrice(route.evCostExalted, divineRate)}
                            </div>
                            <div className="text-[9px] text-[#8E867A]">Zero RNG · Market Ask</div>
                          </div>
                        );
                      }

                      return (
                        <button
                          key={route.id}
                          type="button"
                          onClick={() => {
                            setSelectedRouteId(route.id);
                            setBaseDirty(false);
                            syncBaseInputFromEx(route.baseCostExalted);
                          }}
                          className={`rounded-lg border px-2.5 py-1.5 text-left transition active:scale-[0.98] ${
                            isSelected
                              ? 'border-[#C8A45D] bg-[#C8A45D]/15 shadow-xs'
                              : 'border-[#25221E] bg-[#141418]/80 hover:border-[#3A352E]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px] font-semibold text-[#F3E5C8]">
                            <span className="truncate">{label}</span>
                            {route.isBestCraftingRoute && (
                              <span className="shrink-0 rounded bg-emerald-500/25 px-1 text-[8px] font-bold text-emerald-300">
                                {route.isOptimal ? '★ BEST' : 'BEST CRAFT'}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] font-bold text-[#E5C682]">
                            EV {formatCompactPrice(route.evCostExalted, divineRate)}
                          </div>
                          <div className="font-mono text-[9px] text-[#8E867A]">
                            Base {formatCompactPrice(route.baseCostExalted, divineRate)}
                            {route.basePriceSource === 'live_trade'
                              ? ' · Live'
                              : route.basePriceSource === 'manual_override'
                              ? ' · Manual'
                              : ' · Est'}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Target Mods Chips */}
              {selectedMetrics.blueprint.targetModsEn.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedMetrics.blueprint.targetModsEn.map((mod) => (
                    <span
                      key={mod}
                      className="rounded-lg border border-[#5D7CE8]/35 bg-[#121936] px-2 py-1 text-[11px] font-medium text-[#C5D1FF]"
                    >
                      {mod}
                    </span>
                  ))}
                </div>
              )}

              {/* Clean Execution-First Craft Stepper */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#E5C682]">
                  <Sparkles className="h-3.5 w-3.5 text-[#C8A45D]" />
                  Crafting Steps
                </div>

                {selectedMetrics.stepMetrics.map((sm) => {
                  const pctLabel = `${Number((sm.hitChance * 100).toFixed(1))}%`;
                  const instruction = usePtText
                    ? sm.step.instructionPt
                    : sm.step.instructionEn ?? sm.step.instructionPt;
                  const stopRule = usePtText
                    ? sm.step.stopConditionPt
                    : sm.step.stopConditionEn ?? sm.step.stopConditionPt;
                  const salvageNote = usePtText
                    ? sm.step.salvageNotePt ?? sm.step.salvageNoteEn
                    : sm.step.salvageNoteEn ?? sm.step.salvageNotePt;
                  const salvageMeta = sm.step.salvageKind
                    ? SALVAGE_META[sm.step.salvageKind]
                    : null;

                  return (
                    <div
                      key={sm.step.order}
                      className="rounded-xl border border-[#2A2622] bg-[#111116] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#C8A45D] font-mono text-xs font-bold text-[#0B0B0D]">
                            {sm.step.order}
                          </span>
                          <div>
                            <div className="text-xs font-bold text-[#F3E5C8]">
                              {sm.step.action}
                            </div>
                            <div className="flex flex-wrap items-center gap-1 text-[10px] text-[#9E9587]">
                              {sm.currencyIconUrl && (
                                <GameItemIcon
                                  src={sm.currencyIconUrl}
                                  alt={sm.currencyNameEn}
                                  category="currency"
                                  size="xs"
                                />
                              )}
                              <span>
                                {sm.costPerTryExalted > 0
                                  ? `${sm.currencyBreakdown
                                      .filter((c) => c.qtyPerTry > 0)
                                      .map((c) => `${c.qtyPerTry}× ${c.nameEn}`)
                                      .join(' + ')} (${formatCompactPrice(
                                      sm.costPerTryExalted,
                                      divineRate
                                    )}/try)`
                                  : 'Base purchase step (cost counted in Bases)'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 text-right font-mono text-[10px]">
                          <div className="font-bold text-[#E5C682]">{pctLabel}</div>
                          <div className="text-[#9E9587]">
                            {sm.expectedTries <= 1.05
                              ? 'Guaranteed'
                              : `EV ${sm.expectedTries.toFixed(1)}×`}
                          </div>
                        </div>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-[#CFC7B8]">{instruction}</p>

                      {/* Stop Rule */}
                      <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-snug text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span>
                          <strong className="font-semibold text-amber-300">Stop: </strong>
                          {stopRule}
                        </span>
                      </div>

                      {/* Optimal Reject / Salvage Mitigation */}
                      {(salvageMeta || salvageNote) && (
                        <div
                          className={`mt-1.5 flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug ${
                            salvageMeta?.className ??
                            'border-teal-500/30 bg-teal-500/10 text-teal-200'
                          }`}
                        >
                          <Recycle className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-85" />
                          <span>
                            <strong className="font-semibold">
                              {salvageMeta ? `${salvageMeta.label}: ` : 'Rejects: '}
                            </strong>
                            {salvageNote}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Progressive Disclosure Accordion: Math, Weights & Risk Details */}
                <div className="rounded-xl border border-[#24211D] bg-[#0B0B0D]/80">
                  <button
                    type="button"
                    onClick={() => setShowMathDetails((prev) => !prev)}
                    className="flex w-full items-center justify-between px-3 py-2.5 text-[11px] font-semibold text-[#B9B1A3]"
                  >
                    <span className="flex items-center gap-1.5">
                      <Info className="h-3.5 w-3.5 text-[#C8A45D]" />
                      Math, Weights &amp; Risk Breakdown
                    </span>
                    {showMathDetails ? (
                      <ChevronUp className="h-3.5 w-3.5 text-[#8E867A]" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 text-[#8E867A]" />
                    )}
                  </button>

                  {showMathDetails && (
                    <div className="poe-anim-pop flex flex-col gap-2 border-t border-[#201D19] px-3 py-2.5 text-[10px] leading-relaxed text-[#9E9587]">
                      <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-[#23201C] bg-[#111116] p-2 text-center font-mono">
                        <div>
                          <div className="text-[9px] text-[#7D756A]">P50 Median</div>
                          <div className="font-bold text-[#E8E2D5]">
                            {formatCompactPrice(selectedMetrics.p50CostExalted, divineRate)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] text-[#7D756A]">EV Mean</div>
                          <div className="font-bold text-[#E8E2D5]">
                            {formatCompactPrice(selectedMetrics.evCostExalted, divineRate)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] text-[#7D756A]">Cost &lt; Sell</div>
                          <div className="font-bold text-emerald-300">
                            {selectedMetrics.profitProbabilityPercent !== null
                              ? `${selectedMetrics.profitProbabilityPercent}%`
                              : '—'}
                          </div>
                        </div>
                      </div>

                      {/* Exact Line-by-Line EV Cost Decomposition */}
                      <div className="rounded-lg border border-[#23201C] bg-[#111116] p-2 font-mono">
                        <div className="mb-1 text-[9px] font-bold uppercase tracking-wide text-[#C8A45D]">
                          EV Cost Breakdown
                        </div>
                        <div className="flex items-center justify-between text-[#CFC7B8]">
                          <span>
                            Bases
                            {selectedMetrics.cascadesOnStep2Fail
                              ? ` (${formatCompactPrice(selectedMetrics.baseCostExalted, divineRate)} × ${selectedMetrics.cascadeMultiplierEv} cycles)`
                              : selectedMetrics.usesReforgeRecycling
                              ? ' (3:1 Reforge)'
                              : ''}
                          </span>
                          <span>
                            {formatCompactPrice(selectedMetrics.evBaseComponentExalted, divineRate)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[#CFC7B8]">
                          <span>
                            Currencies / Omens
                            {selectedMetrics.cascadesOnStep2Fail
                              ? ` (× ${selectedMetrics.cascadeMultiplierEv} cycles)`
                              : ''}
                          </span>
                          <span>
                            {formatCompactPrice(selectedMetrics.evStepsComponentExalted, divineRate)}
                          </span>
                        </div>
                        {selectedMetrics.evSalvageCreditExalted > 0 && (
                          <div className="flex items-center justify-between text-emerald-300/90">
                            <span>Est. Salvage Resale Credit</span>
                            <span>
                              −
                              {formatCompactPrice(
                                selectedMetrics.evSalvageCreditExalted,
                                divineRate
                              )}
                            </span>
                          </div>
                        )}
                        <div className="mt-1 flex items-center justify-between border-t border-[#26231F] pt-1 font-bold text-[#F3E5C8]">
                          <span>Total EV Cost</span>
                          <span>{formatCompactPrice(selectedMetrics.evCostExalted, divineRate)}</span>
                        </div>
                        {selectedMetrics.cascadesOnStep2Fail && (
                          <div className="mt-1 font-sans text-[9px] text-amber-200/80">
                            Non-retryable slam failure restarts from Step 1 (net cycle cost ×{' '}
                            {selectedMetrics.cascadeMultiplierEv}× avg, accounting for partial
                            salvage resale).
                          </div>
                        )}
                      </div>

                      <div className="flex flex-col gap-1 font-mono">
                        {selectedMetrics.stepMetrics.map((sm) => (
                          <div
                            key={sm.step.order}
                            className="flex flex-wrap items-center justify-between gap-1 rounded bg-[#111116] px-2 py-1"
                          >
                            <span className="text-[#D6CFC2]">
                              S{sm.step.order}:{' '}
                              {sm.probabilitySource === 'dynamic_weight' &&
                              sm.targetWeightUsed !== undefined &&
                              sm.poolWeightUsed !== undefined
                                ? `w=${sm.targetWeightUsed.toLocaleString()}/${sm.poolWeightUsed.toLocaleString()}`
                                : `est. ${Number((sm.hitChance * 100).toFixed(1))}%`}
                            </span>
                            <span className="text-[#8E867A]">
                              P50 {sm.p50Tries}× · EV {sm.expectedTries.toFixed(1)}× · P90{' '}
                              {sm.p90Tries}×
                            </span>
                          </div>
                        ))}
                      </div>

                      {selectedMarkovRecovery && (
                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2">
                          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-bold text-amber-200">
                            <span>
                              Markov Recovery Policy: {selectedMarkovRecovery.bestLabel}
                            </span>
                            {selectedMarkovRecovery.savingsVsRestartExalted > 0 && (
                              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                                −{formatCompactPrice(selectedMarkovRecovery.savingsVsRestartExalted, divineRate)} EV
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-[9.5px] leading-snug text-amber-100/85">
                            {selectedMarkovRecovery.explanationEn}
                          </p>
                          <div className="mt-1.5 grid grid-cols-3 gap-1 text-center font-mono text-[9px]">
                            <div
                              className={`rounded border px-1 py-0.5 ${
                                selectedMarkovRecovery.bestAction === 'restart'
                                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                                  : 'border-[#26231F] bg-[#0B0B0D]/80 text-[#9E9587]'
                              }`}
                            >
                              Restart {formatCompactPrice(selectedMarkovRecovery.restartEvExalted, divineRate)}
                            </div>
                            <div
                              className={`rounded border px-1 py-0.5 ${
                                selectedMarkovRecovery.bestAction === 'annul'
                                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                                  : 'border-[#26231F] bg-[#0B0B0D]/80 text-[#9E9587]'
                              }`}
                            >
                              Annul {formatCompactPrice(selectedMarkovRecovery.annulEvExalted, divineRate)}
                            </div>
                            <div
                              className={`rounded border px-1 py-0.5 ${
                                selectedMarkovRecovery.bestAction === 'whittling'
                                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                                  : 'border-[#26231F] bg-[#0B0B0D]/80 text-[#9E9587]'
                              }`}
                            >
                              Whittling {formatCompactPrice(selectedMarkovRecovery.whittlingEvExalted, divineRate)}
                            </div>
                          </div>
                        </div>
                      )}

                      <p className="text-[#8E867A]">
                        Patch {selectedMetrics.blueprint.patch} RePoE pools.{' '}
                        {selectedMetrics.usesReforgeRecycling
                          ? '3:1 Reforge Bench reduces failed base consumption by 33%. '
                          : ''}
                        <code className="text-[#C8A45D]">E[N]=1/p</code>,{' '}
                        <code className="text-[#C8A45D]">P90=⌈ln(0.1)/ln(1−p)⌉</code>. Cost &lt;
                        Sell measures crafting-cost variance (not market sell speed). PoE 2 server
                        weights are not exposed in client files; tier weights are calibrated
                        estimates.
                        {selectedMetrics.blueprint.metaSource
                          ? ` Source: ${selectedMetrics.blueprint.metaSource}.`
                          : ''}
                      </p>
                    </div>
                  )}
                </div>

                {/* Live Market Validation (Cloudflare Pages Dynamic Proxy) */}
                <div className="rounded-xl border border-[#24211D] bg-[#0B0B0D]/80 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#D6CFC2]">
                        <Activity className="h-3.5 w-3.5 text-emerald-400" />
                        Market Validation
                      </span>
                      {selectedMetrics.priceUpdatedAt && (
                        <div className="text-[9px] text-[#8E867A]">
                          Last synced {formatRelativeTimeEn(selectedMetrics.priceUpdatedAt)}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={isCheckingMarket}
                      onClick={() => void handleCheckLiveMarket()}
                      className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 text-[10px] font-bold text-emerald-300 active:scale-95 disabled:opacity-60"
                    >
                      {isCheckingMarket ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Checking...
                        </>
                      ) : (
                        'Refresh Live Now'
                      )}
                    </button>
                  </div>

                  {marketValidation && marketValidation.available && (
                    <div className="mt-2 flex flex-col gap-2">
                      <div className="grid grid-cols-4 gap-1 rounded-lg border border-[#23201C] bg-[#111116] p-2 text-center font-mono text-[10px]">
                        <div>
                          <div className="text-[9px] text-[#7D756A]">Lowest</div>
                          <div className="font-bold text-[#E8E2D5]">
                            {marketValidation.lowestListingExalted !== null
                              ? formatCompactPrice(
                                  marketValidation.lowestListingExalted,
                                  divineRate
                                )
                              : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] text-[#7D756A]">Median</div>
                          <div className="font-bold text-[#E5C682]">
                            {marketValidation.medianExalted !== null
                              ? formatCompactPrice(marketValidation.medianExalted, divineRate)
                              : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] text-[#7D756A]">Listings</div>
                          <div className="font-bold text-[#E8E2D5]">
                            {marketValidation.listingCount}
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] text-[#7D756A]">Liquidity</div>
                          <div
                            className={`font-bold uppercase ${
                              marketValidation.liquidity === 'high'
                                ? 'text-emerald-400'
                                : marketValidation.liquidity === 'medium'
                                ? 'text-amber-300'
                                : 'text-rose-300'
                            }`}
                          >
                            {marketValidation.liquidity}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1 text-[9px] text-[#8E867A]">
                        <span>
                          {marketValidation.statusUsed === 'securable'
                            ? 'Instant Buyout (Merchant Tabs)'
                            : 'Instant Buyout + Online'}
                          {typeof marketValidation.uniqueSellerCount === 'number'
                            ? ` · ${marketValidation.uniqueSellerCount} unique sellers`
                            : ''}
                        </span>
                        {typeof marketValidation.medianListingAgeHours === 'number' && (
                          <span className="font-mono">
                            Med. age:{' '}
                            {marketValidation.medianListingAgeHours < 24
                              ? `${Math.round(marketValidation.medianListingAgeHours)}h`
                              : `${(marketValidation.medianListingAgeHours / 24).toFixed(1)}d`}
                          </span>
                        )}
                      </div>

                      {marketValidation.conservativeSellExalted !== null && (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                          <span className="text-[#9E9587]">
                            Conservative sell (90% median):{' '}
                            <strong className="font-mono text-[#E5C682]">
                              {formatCompactPrice(
                                marketValidation.conservativeSellExalted,
                                divineRate
                              )}
                            </strong>
                          </span>
                          <div className="flex items-center gap-1.5">
                            {marketValidation.tradeSearchUrl && (
                              <a
                                href={marketValidation.tradeSearchUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 rounded-md border border-[#2A2622] bg-[#141418] px-2 py-1 text-[#CFC7B8]"
                              >
                                <ExternalLink className="h-2.5 w-2.5" />
                                Search
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                if (marketValidation.conservativeSellExalted !== null) {
                                  onSetPriceOverride(
                                    selectedMetrics.blueprint.id,
                                    marketValidation.conservativeSellExalted
                                  );
                                  syncSellInputFromEx(marketValidation.conservativeSellExalted);
                                }
                              }}
                              className="rounded-md border border-[#C8A45D]/50 bg-[#C8A45D]/20 px-2 py-1 font-semibold text-[#F3DFAF] active:scale-95"
                            >
                              Use Sell
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Route Comparison: Craft EV vs Buy Finished Directly (3 consistent regimes) */}
                      {marketValidation.medianExalted !== null && (() => {
                        const medianAsk = marketValidation.medianExalted;
                        const conservativeNet =
                          marketValidation.conservativeSellExalted ?? medianAsk * 0.9;
                        const ev = selectedMetrics.evCostExalted;
                        const beatsSell = ev < conservativeNet;
                        const beatsBuyOnly = !beatsSell && ev < medianAsk;

                        return (
                          <div
                            className={`rounded-lg border px-2.5 py-1.5 text-[10px] ${
                              beatsSell
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                                : beatsBuyOnly
                                ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                            }`}
                          >
                            {beatsSell ? (
                              <>
                                <strong>Profitable to Craft:</strong> EV{' '}
                                {formatCompactPrice(ev, divineRate)} vs conservative sell{' '}
                                {formatCompactPrice(conservativeNet, divineRate)} (+
                                {formatCompactPrice(conservativeNet - ev, divineRate)} margin;
                                median ask {formatCompactPrice(medianAsk, divineRate)}).
                              </>
                            ) : beatsBuyOnly ? (
                              <>
                                <strong>Thin Flip Margin (Self-Use OK):</strong> EV{' '}
                                {formatCompactPrice(ev, divineRate)} is below Buy-Direct ask (
                                {formatCompactPrice(medianAsk, divineRate)}), but above 90%
                                fast-sell price ({formatCompactPrice(conservativeNet, divineRate)}).
                              </>
                            ) : (
                              <>
                                <strong>Cheaper to Buy Direct right now:</strong> Craft EV (
                                {formatCompactPrice(ev, divineRate)}) ≥ median market ask (
                                {formatCompactPrice(medianAsk, divineRate)}).
                              </>
                            )}
                          </div>
                        );
                      })()}

                      {/* Active Route Base Live Check (Magic, Normal, or Semi-Rare) */}
                      {routeBaseValidation && routeBaseValidation.snapshot.available && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[10px] text-sky-100">
                          <span>
                            <strong>{routeBaseValidation.label}:</strong>{' '}
                            {routeBaseValidation.snapshot.medianExalted !== null
                              ? `${formatCompactPrice(
                                  routeBaseValidation.snapshot.medianExalted,
                                  divineRate
                                )} median`
                              : 'No listings'}{' '}
                            ({routeBaseValidation.snapshot.listingCount} listed)
                          </span>
                          <div className="flex items-center gap-1.5">
                            {routeBaseValidation.snapshot.tradeSearchUrl && (
                              <a
                                href={routeBaseValidation.snapshot.tradeSearchUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 rounded border border-sky-400/35 bg-[#0B0B0D]/60 px-2 py-0.5 text-sky-200"
                              >
                                <ExternalLink className="h-2.5 w-2.5" />
                                Base
                              </a>
                            )}
                            {routeBaseValidation.snapshot.medianExalted !== null && (
                              <button
                                type="button"
                                onClick={() => {
                                  const med = routeBaseValidation.snapshot.medianExalted;
                                  if (med !== null) {
                                    onSetBaseOverride(selectedMetrics.blueprint.id, med);
                                    setBaseDirty(false);
                                    syncBaseInputFromEx(med);
                                  }
                                }}
                                className="rounded border border-sky-400/50 bg-sky-400/20 px-2 py-0.5 font-semibold text-sky-100 active:scale-95"
                              >
                                Use Base
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {marketValidation && !marketValidation.available && (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] leading-snug text-[#9E9587]">
                      <span className="min-w-0 flex-1">
                        {marketValidation.reason === 'ggg_rate_limited'
                          ? `GGG Trade rate limit on shared proxy IP${
                              marketValidation.retryAfterSeconds
                                ? ` (retry in ~${marketValidation.retryAfterSeconds}s)`
                                : ''
                            }${
                              marketValidation.listingCount > 0
                                ? ` · ${marketValidation.listingCount} listings found`
                                : ''
                            }.`
                          : `Trade API temporarily unavailable (${
                              marketValidation.reason ?? 'network'
                            }).`}
                      </span>
                      {marketValidation.tradeSearchUrl && (
                        <a
                          href={marketValidation.tradeSearchUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#C8A45D]/45 bg-[#C8A45D]/15 px-2 py-1 font-semibold text-[#F3DFAF]"
                        >
                          <ExternalLink className="h-2.5 w-2.5" />
                          Open Search
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons: Open Base in Forge + Active Route Base Search + Official PoE 2 Trade */}
              {(() => {
                const activeRouteObj = selectedMetrics.evaluatedRoutes.find(
                  (r) => r.id === selectedMetrics.activeRouteId
                );
                const baseFilter =
                  activeRouteObj?.baseTradeFilter ??
                  (selectedMetrics.activeRouteKind === 'magic-essence'
                    ? selectedMetrics.blueprint.magicTradeFilter
                    : selectedMetrics.activeRouteKind === 'semi-rare-omen'
                    ? selectedMetrics.blueprint.semiRareTradeFilter
                    : selectedMetrics.blueprint.whiteTradeFilter);
                const baseRarity = activeRouteObj?.entryRarity ?? 'normal';
                const baseBtnLabel =
                  selectedMetrics.activeRouteKind === 'magic-essence'
                    ? 'Magic Base'
                    : selectedMetrics.activeRouteKind === 'semi-rare-omen'
                    ? 'Semi-Rare'
                    : 'White Base';

                return (
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        const bp = selectedMetrics.blueprint;
                        const lookup = baseLookup.get(bp.baseItemEn.toLowerCase());
                        closeDetailDrawer();
                        onOpenInCrafting(
                          bp.itemClassId ?? lookup?.classId,
                          bp.baseId ?? lookup?.baseId,
                          bp.minIlvl
                        );
                      }}
                      className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-[#C8A45D]/60 bg-[#C8A45D]/20 px-2.5 text-xs font-semibold text-[#E5C682] active:scale-95"
                    >
                      <Hammer className="h-3.5 w-3.5" />
                      Forge
                    </button>

                    <a
                      href={buildOfficialPoE2TradeUrl({
                        leagueName,
                        itemNameEn: selectedMetrics.blueprint.baseItemEn,
                        baseTypeEn: selectedMetrics.blueprint.baseItemEn,
                        rarity: baseRarity,
                        minIlvl: baseFilter?.minIlvl ?? selectedMetrics.blueprint.minIlvl,
                        filterSpec: baseFilter,
                      })}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-[42px] items-center justify-center gap-1 rounded-xl border border-sky-500/50 bg-sky-500/15 px-2.5 text-xs font-semibold text-sky-200 active:scale-95"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {baseBtnLabel}
                    </a>

                    <a
                      href={buildOfficialPoE2TradeUrl({
                        leagueName,
                        itemNameEn: selectedMetrics.blueprint.baseItemEn,
                        baseTypeEn: selectedMetrics.blueprint.baseItemEn,
                        rarity: 'rare',
                        minIlvl: selectedMetrics.blueprint.minIlvl,
                        filterSpec: selectedMetrics.blueprint.rareTradeFilter,
                      })}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-[#C8A45D] px-2.5 text-xs font-bold text-[#0B0B0D] active:scale-95"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Rare Price
                    </a>
                  </div>
                );
              })()}

              {selectedMetrics.blueprint.isCustom && (
                <button
                  type="button"
                  onClick={() => {
                    onDeleteCustomBlueprint(selectedMetrics.blueprint.id);
                    closeDetailDrawer();
                  }}
                  className="flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 text-xs font-semibold text-rose-300 active:scale-95"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Custom Blueprint
                </button>
              )}
          </div>
        )}
      </BottomSheet>

      {/* ================================================================= */}
      {/* 5.4 CUSTOM BLUEPRINT CREATOR MODAL (+ My Blueprint)               */}
      {/* ================================================================= */}
      <BottomSheet
        open={creatorOpen}
        onClose={() => setCreatorOpen(false)}
        maxHeightClass="max-h-[88dvh]"
        header={
          <div className="flex items-center justify-between gap-2">
            <h3 className="poe-serif text-base font-bold text-[#E5C682]">
              Create Personal Blueprint
            </h3>
            <button
              type="button"
              onClick={() => setCreatorOpen(false)}
              aria-label="Close creator"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D] text-[#9E9587]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        }
      >
        <div className="mt-1 flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain pr-0.5">
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Craft Title (e.g. Chaos Res + Life Belt)"
                className="h-10 rounded-xl border border-[#2A2622] bg-[#0B0B0D] px-3 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
              />

              <div className="grid grid-cols-3 gap-1.5">
                {(['entry', 'intermediate', 'high-end'] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => setDraftTier(tier)}
                    className={`min-h-[34px] rounded-xl border text-[11px] font-semibold ${
                      draftTier === tier
                        ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                        : 'border-[#2A2622] bg-[#101014] text-[#8E867A]'
                    }`}
                  >
                    {TIER_META[tier].label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={draftBaseName}
                  onChange={(e) => setDraftBaseName(e.target.value)}
                  placeholder="Base Item (e.g. Gemini Bow)"
                  className="h-10 rounded-xl border border-[#2A2622] bg-[#0B0B0D] px-3 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
                />
                <input
                  type="number"
                  inputMode="numeric"
                  value={draftIlvl}
                  onChange={(e) => setDraftIlvl(e.target.value)}
                  placeholder="Min ilvl (82)"
                  className="h-10 rounded-xl border border-[#2A2622] bg-[#0B0B0D] px-3 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-[#9E9587]">Base Cost (Exalted)</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    value={draftBaseCost}
                    onChange={(e) => setDraftBaseCost(e.target.value)}
                    className="mt-0.5 h-9 w-full rounded-xl border border-[#2A2622] bg-[#0B0B0D] px-2.5 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-[#9E9587]">Target Sell Price</label>
                  <div className="mt-0.5 flex gap-1">
                    <input
                      type="number"
                      inputMode="decimal"
                      value={draftSellPrice}
                      onChange={(e) => setDraftSellPrice(e.target.value)}
                      className="h-9 min-w-0 flex-1 rounded-xl border border-[#2A2622] bg-[#0B0B0D] px-2.5 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setDraftSellUnit((u) => (u === 'ex' ? 'div' : 'ex'))}
                      className="h-9 rounded-xl border border-[#C8A45D]/50 bg-[#C8A45D]/15 px-2.5 text-[11px] font-bold text-[#E5C682]"
                    >
                      {draftSellUnit.toUpperCase()}
                    </button>
                  </div>
                </div>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-[#CFC7B8]">
                <input
                  type="checkbox"
                  checked={draftConsumesBase}
                  onChange={(e) => setDraftConsumesBase(e.target.checked)}
                  className="accent-[#C8A45D]"
                />
                Step 1 discards base on fail (multiplies base cost in EV &amp; P90)
              </label>

              {/* Dynamic Steps */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#E5C682]">Craft Steps</span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftSteps((prev) => [
                        ...prev,
                        {
                          action: `Step ${prev.length + 1}`,
                          currencyId: 'curr-exalted-orb',
                          qty: '1',
                          hitPct: '30',
                          instruction: '',
                          stopCondition: '',
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C8A45D]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Step
                  </button>
                </div>

                {draftSteps.map((step, idx) => (
                  <div
                    key={idx}
                    className="flex flex-col gap-1.5 rounded-xl border border-[#2A2622] bg-[#0E0E13] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase text-[#C8A45D]">
                        Step {idx + 1}
                      </span>
                      {draftSteps.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setDraftSteps((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-[10px] text-rose-400"
                        >
                          Remove
                        </button>
                      )}
                    </div>

                    <input
                      type="text"
                      value={step.action}
                      onChange={(e) =>
                        setDraftSteps((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, action: e.target.value } : s))
                        )
                      }
                      placeholder="Step action (e.g. Regal + Exalted)"
                      className="h-9 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-2.5 text-xs text-[#E8E2D5]"
                    />

                    <div className="grid grid-cols-3 gap-1.5">
                      <select
                        value={step.currencyId}
                        onChange={(e) =>
                          setDraftSteps((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, currencyId: e.target.value } : s
                            )
                          )
                        }
                        className="col-span-2 h-9 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-2 text-[11px] text-[#E8E2D5]"
                      >
                        {QUICK_CURRENCIES.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>

                      <input
                        type="number"
                        inputMode="decimal"
                        value={step.qty}
                        onChange={(e) =>
                          setDraftSteps((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, qty: e.target.value } : s))
                          )
                        }
                        placeholder="Qty"
                        aria-label="Quantity per try"
                        className="h-9 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-2 text-xs text-[#E8E2D5]"
                      />
                    </div>

                    <div className="flex items-center gap-2">
                      <label className="shrink-0 text-[10px] text-[#9E9587]">Est. Hit Chance (%)</label>
                      <input
                        type="number"
                        inputMode="decimal"
                        value={step.hitPct}
                        onChange={(e) =>
                          setDraftSteps((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, hitPct: e.target.value } : s))
                          )
                        }
                        className="h-8 w-20 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-2 text-xs text-[#E5C682]"
                      />
                    </div>

                    <input
                      type="text"
                      value={step.stopCondition}
                      onChange={(e) =>
                        setDraftSteps((prev) =>
                          prev.map((s, i) =>
                            i === idx ? { ...s, stopCondition: e.target.value } : s
                          )
                        )
                      }
                      placeholder="Stop / discard rule"
                      className="h-8 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-2.5 text-[11px] text-amber-200 placeholder:text-[#736B60]"
                    />
                  </div>
                ))}
              </div>

              <button
                type="button"
                disabled={!draftTitle.trim() || !draftBaseName.trim()}
                onClick={handleCreateCustomBlueprint}
                className="mt-1 min-h-[44px] shrink-0 rounded-xl bg-[#C8A45D] text-xs font-bold text-[#0B0B0D] disabled:opacity-40 active:scale-95"
              >
                Save Personal Blueprint
              </button>
        </div>
      </BottomSheet>
    </div>
  );
}
