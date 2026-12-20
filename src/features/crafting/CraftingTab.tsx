import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardPlus,
  Dices,
  ExternalLink,
  Hammer,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { BottomSheet } from '../../components/BottomSheet';
import { GameItemIcon } from '../../components/GameItemIcon';
import {
  computeExactJointSlotOdds,
  solveMarkovCraftingPlan,
  type SlottedTargetMod,
} from '../../services/crafting/markovCraftEngine';
import {
  calculateCraftingOdds,
  getAvailableModsForClass,
  type AvailableModGroup,
} from '../../services/crafting/oddsCalculator';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import type {
  CraftingDataset,
  CraftingItemClass,
  EconomyCategory,
  GameLanguageCode,
  LeagueEconomyData,
  ModSlot,
} from '../../types/poe2';
import { formatPriceSmart } from '../../utils/formatters';

interface CraftingTabProps {
  crafting: CraftingDataset | null;
  economy?: LeagueEconomyData | null;
  leagueName: string;
  gameLang: GameLanguageCode;
  localizedNames: Record<string, string>;
  preselectedClassId?: string;
  preselectedBaseId?: string;
  preselectedIlvl?: number;
  prefillNonce?: number;
  onAddMatsToPlanner?: (item: {
    economyItemId?: string;
    en: string;
    pt: string;
    category: EconomyCategory | 'custom';
    iconUrl?: string;
    quantity?: number;
    notes?: string;
  }) => void;
}

type ForgeRarity = 'magic' | 'rare';

interface SlottedMod {
  groupId: string;
  tierNum: number | null; // null = any tier in this mod group
}

const ILVL_PRESETS = [45, 65, 75, 81, 82, 84];

const SLOT_GROUPS: Array<{ id: CraftingItemClass['slotGroup']; label: string }> = [
  { id: 'weapon', label: 'Weapons' },
  { id: 'armour', label: 'Armour' },
  { id: 'jewellery', label: 'Jewellery' },
];

const EMPTY_THREE: [SlottedMod | null, SlottedMod | null, SlottedMod | null] = [null, null, null];

export function CraftingTab({
  crafting,
  economy = null,
  leagueName,
  gameLang,
  localizedNames,
  preselectedClassId,
  preselectedBaseId,
  preselectedIlvl,
  prefillNonce = 0,
  onAddMatsToPlanner,
}: CraftingTabProps) {
  const divineRate = economy?.rates.divineInExalted ?? 300;
  const lastAppliedNonceRef = useRef<number>(0);
  const [matsAddedToast, setMatsAddedToast] = useState(false);
  // Diegetic Forge state: starts empty until user taps '+' (or arrives from Scanner/Glossary)
  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);
  const [selectedBaseId, setSelectedBaseId] = useState<string | null>(null); // null = Any base of class
  const [rarity, setRarity] = useState<ForgeRarity>('rare');
  const [ilvl, setIlvl] = useState<number>(82);
  const [showIlvlDrawer, setShowIlvlDrawer] = useState(false);
  const [showMarkovPlan, setShowMarkovPlan] = useState(true);

  // 3 Prefix slots + 3 Suffix slots
  const [prefixSlots, setPrefixSlots] =
    useState<[SlottedMod | null, SlottedMod | null, SlottedMod | null]>(EMPTY_THREE);
  const [suffixSlots, setSuffixSlots] =
    useState<[SlottedMod | null, SlottedMod | null, SlottedMod | null]>(EMPTY_THREE);
  const [specialModifierId, setSpecialModifierId] = useState<string | null>(null);

  // Item Forge Picker Modal (Step 1: Class -> Step 2: Optional Base)
  const [itemPickerOpen, setItemPickerOpen] = useState(false);
  const [pickerSlotGroup, setPickerSlotGroup] = useState<CraftingItemClass['slotGroup']>('weapon');
  const [pickerStep, setPickerStep] = useState<'class' | 'base'>('class');
  const [pickerClassId, setPickerClassId] = useState<string | null>(null);
  const [baseSearch, setBaseSearch] = useState('');
  const deferredBaseSearch = useDeferredValue(baseSearch);

  // Mod Slot Picker Modal (opened by tapping any Prefix or Suffix slot)
  const [modPickerTarget, setModPickerTarget] = useState<{
    slot: ModSlot;
    index: 0 | 1 | 2;
  } | null>(null);
  const [modSearch, setModSearch] = useState('');
  const deferredModSearch = useDeferredValue(modSearch);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [expandedModGroupId, setExpandedModGroupId] = useState<string | null>(null);

  // Handle one-shot deep-link from Scanner, Glossary, or Profit Craft (normalizing base-* <-> b-* IDs!)
  useEffect(() => {
    if (!crafting || prefillNonce <= 0 || prefillNonce === lastAppliedNonceRef.current) return;
    lastAppliedNonceRef.current = prefillNonce;
    if (preselectedClassId) {
      const targetClass = crafting.itemClasses.find((c) => c.id === preselectedClassId);
      if (targetClass) {
        setSelectedClassId(targetClass.id);
        setPickerSlotGroup(targetClass.slotGroup);
        let resolvedBaseId: string | null = null;
        if (preselectedBaseId) {
          const stripPrefix = (s: string) => s.replace(/^(base-|b-)/i, '').toLowerCase();
          const wantedSlug = stripPrefix(preselectedBaseId);
          const matchedBase = targetClass.bases.find(
            (b) =>
              b.id === preselectedBaseId ||
              stripPrefix(b.id) === wantedSlug ||
              b.en.toLowerCase().replace(/[^a-z0-9]+/g, '-') === wantedSlug
          );
          resolvedBaseId = matchedBase?.id ?? null;
        }
        setSelectedBaseId(resolvedBaseId);
        setPrefixSlots(EMPTY_THREE);
        setSuffixSlots(EMPTY_THREE);
        setSpecialModifierId(null);
      }
    }
    if (typeof preselectedIlvl === 'number' && preselectedIlvl >= 1) {
      setIlvl(Math.min(84, preselectedIlvl));
    }
  }, [crafting, preselectedClassId, preselectedBaseId, preselectedIlvl, prefillNonce]);

  const activeClass = useMemo(() => {
    if (!crafting || !selectedClassId) return null;
    return crafting.itemClasses.find((c) => c.id === selectedClassId) ?? null;
  }, [crafting, selectedClassId]);

  const activeBase = useMemo(() => {
    if (!activeClass || !selectedBaseId) return null;
    return activeClass.bases.find((b) => b.id === selectedBaseId) ?? null;
  }, [activeClass, selectedBaseId]);

  const getBaseLocalized = (baseId: string, ptFallback: string, enName: string) => {
    if (gameLang === 'en') return null;
    const loc = localizedNames[baseId] ?? (gameLang === 'pt-BR' ? ptFallback : null);
    if (!loc || loc.toLowerCase() === enName.toLowerCase()) return null;
    return loc;
  };

  // Union of all base tags for this class so "Any Base" shows the complete class mod pool
  const classUnionTags = useMemo(() => {
    if (!activeClass) return undefined;
    const set = new Set<string>([activeClass.id]);
    for (const base of activeClass.bases) {
      for (const tag of base.tags ?? []) {
        set.add(tag);
      }
    }
    return Array.from(set);
  }, [activeClass]);

  // All eligible mods for placed item (if specific base chosen, filters by base spawnTags; else union of all class bases)
  const allClassMods = useMemo(() => {
    if (!crafting || !activeClass) return [];
    return getAvailableModsForClass(
      crafting.modGroups,
      activeClass.id,
      ilvl,
      undefined,
      activeBase?.tags ?? classUnionTags
    );
  }, [crafting, activeClass, activeBase, classUnionTags, ilvl]);

  const modById = useMemo(() => {
    const map = new Map<string, AvailableModGroup>();
    for (const item of allClassMods) {
      map.set(item.group.id, item);
    }
    return map;
  }, [allClassMods]);

  // Reconcile slotted mods when ilvl drops so locked higher tiers cleanly fall back to ANY eligible tier!
  useEffect(() => {
    const reconcile = (
      slots: [SlottedMod | null, SlottedMod | null, SlottedMod | null]
    ): [SlottedMod | null, SlottedMod | null, SlottedMod | null] => {
      let changed = false;
      const next = slots.map((s) => {
        if (!s || s.tierNum === null) return s;
        const entry = modById.get(s.groupId);
        if (!entry) return s;
        if (!entry.availableTiers.some((t) => t.tier === s.tierNum)) {
          changed = true;
          return { ...s, tierNum: null };
        }
        return s;
      }) as [SlottedMod | null, SlottedMod | null, SlottedMod | null];
      return changed ? next : slots;
    };
    setPrefixSlots((prev) => reconcile(prev));
    setSuffixSlots((prev) => reconcile(prev));
  }, [modById]);

  const activeSpecialModifier = useMemo(() => {
    if (!crafting || !specialModifierId) return null;
    return crafting.specialModifiers.find((m) => m.id === specialModifierId) ?? null;
  }, [crafting, specialModifierId]);

  // Convert active slotted mods into target keys for the Odds Calculator
  const activeSlottedTargetKeys = useMemo(() => {
    const keys = new Set<string>();
    const activePrefixes = rarity === 'magic' ? prefixSlots.slice(0, 1) : prefixSlots;
    const activeSuffixes = rarity === 'magic' ? suffixSlots.slice(0, 1) : suffixSlots;
    for (const s of [...activePrefixes, ...activeSuffixes]) {
      if (!s) continue;
      if (!modById.has(s.groupId)) continue;
      if (s.tierNum !== null) {
        keys.add(`tier:${s.groupId}:${s.tierNum}`);
      } else {
        keys.add(`group:${s.groupId}`);
      }
    }
    return keys;
  }, [rarity, prefixSlots, suffixSlots, modById]);

  const odds = useMemo(
    () =>
      calculateCraftingOdds({
        allClassMods,
        selectedTargetKeys: activeSlottedTargetKeys,
        specialModifier: activeSpecialModifier,
      }),
    [allClassMods, activeSlottedTargetKeys, activeSpecialModifier]
  );

  // Build structured targets for Exact Joint Multi-Mod Odds & Absorbing Markov Chain MDP solver
  const slottedTargets = useMemo<SlottedTargetMod[]>(() => {
    const activePrefixes = rarity === 'magic' ? prefixSlots.slice(0, 1) : prefixSlots;
    const activeSuffixes = rarity === 'magic' ? suffixSlots.slice(0, 1) : suffixSlots;
    const out: SlottedTargetMod[] = [];
    for (const s of [...activePrefixes, ...activeSuffixes]) {
      if (!s) continue;
      const entry = modById.get(s.groupId);
      if (!entry) continue;
      const tierObj =
        s.tierNum !== null
          ? entry.availableTiers.find((t) => t.tier === s.tierNum)
          : null;
      const targetWeight = tierObj ? tierObj.weight : entry.totalGroupWeight;
      const minIlvl = tierObj
        ? tierObj.minIlvl
        : entry.availableTiers[0]?.minIlvl ?? 1;
      out.push({
        groupId: entry.group.id,
        modGroup: entry.group.modGroup,
        slot: entry.group.slot,
        labelEn: entry.group.labelEn,
        targetWeight,
        groupWeight: entry.totalGroupWeight,
        minIlvl,
        tierNum: s.tierNum,
      });
    }
    return out;
  }, [rarity, prefixSlots, suffixSlots, modById]);

  const jointOdds = useMemo(
    () =>
      computeExactJointSlotOdds({
        allClassMods,
        slottedTargets,
        rarity,
        specialModifier: activeSpecialModifier,
      }),
    [allClassMods, slottedTargets, rarity, activeSpecialModifier]
  );

  const markovPlan = useMemo(() => {
    if (!activeClass || slottedTargets.length === 0) return null;
    return solveMarkovCraftingPlan({
      itemClassId: activeClass.id,
      allClassMods,
      slottedTargets,
      economy,
      rarity,
    });
  }, [activeClass, allClassMods, slottedTargets, economy, rarity]);

  // Pool totals per slot (used for individual slot roll % badge)
  const slotPoolWeights = useMemo(() => {
    let prefix = 0;
    let suffix = 0;
    for (const m of allClassMods) {
      if (m.group.slot === 'prefix') prefix += m.totalGroupWeight;
      else suffix += m.totalGroupWeight;
    }
    return { prefix, suffix, total: prefix + suffix };
  }, [allClassMods]);

  // Picker helpers
  const pickerClasses = useMemo(() => {
    if (!crafting) return [];
    return crafting.itemClasses.filter((c) => c.slotGroup === pickerSlotGroup);
  }, [crafting, pickerSlotGroup]);

  const pickerActiveClass = useMemo(() => {
    if (!crafting || !pickerClassId) return null;
    return crafting.itemClasses.find((c) => c.id === pickerClassId) ?? null;
  }, [crafting, pickerClassId]);

  const filteredPickerBases = useMemo(() => {
    if (!pickerActiveClass) return [];
    const q = deferredBaseSearch.trim().toLowerCase();
    if (!q) return pickerActiveClass.bases;
    return pickerActiveClass.bases.filter((b) => {
      const loc = getBaseLocalized(b.id, b.pt, b.en) ?? '';
      return b.en.toLowerCase().includes(q) || loc.toLowerCase().includes(q);
    });
  }, [pickerActiveClass, deferredBaseSearch, gameLang, localizedNames]);

  // Mod Picker filtered list (supports bilingual PT-BR search in addition to EN & tags!)
  const pickerModList = useMemo(() => {
    if (!modPickerTarget) return [];
    const q = deferredModSearch.trim().toLowerCase();
    return allClassMods.filter(({ group }) => {
      if (group.slot !== modPickerTarget.slot) return false;
      if (selectedTags.length > 0 && !selectedTags.some((t) => group.tags.includes(t))) {
        return false;
      }
      if (!q) return true;
      return (
        group.labelEn.toLowerCase().includes(q) ||
        (group.labelPt ? group.labelPt.toLowerCase().includes(q) : false) ||
        group.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [allClassMods, modPickerTarget, selectedTags, deferredModSearch]);

  const openItemPicker = () => {
    if (activeClass) {
      setPickerSlotGroup(activeClass.slotGroup);
      setPickerClassId(activeClass.id);
    }
    setPickerStep('class');
    setBaseSearch('');
    setItemPickerOpen(true);
  };

  const commitForgeItem = (classId: string, baseId: string | null) => {
    const classChanged = classId !== selectedClassId || baseId !== selectedBaseId;
    setSelectedClassId(classId);
    setSelectedBaseId(baseId);
    if (classChanged) {
      setPrefixSlots(EMPTY_THREE);
      setSuffixSlots(EMPTY_THREE);
      setSpecialModifierId(null);
    }
    setItemPickerOpen(false);
  };

  const clearForgeItem = () => {
    setSelectedClassId(null);
    setSelectedBaseId(null);
    setPrefixSlots(EMPTY_THREE);
    setSuffixSlots(EMPTY_THREE);
    setSpecialModifierId(null);
  };

  const openModPicker = (slot: ModSlot, index: 0 | 1 | 2) => {
    if (!activeClass) {
      openItemPicker();
      return;
    }
    // Single-tap UX: tapping a Magic-locked slot switches to Rare AND opens the picker immediately!
    if (rarity === 'magic' && index > 0) {
      setRarity('rare');
    }
    setModSearch('');
    setSelectedTags([]);
    setExpandedModGroupId(null);
    setModPickerTarget({ slot, index });
  };

  const setSlotMod = (slot: ModSlot, index: 0 | 1 | 2, mod: SlottedMod | null) => {
    if (slot === 'prefix') {
      setPrefixSlots((prev) => {
        const next: [SlottedMod | null, SlottedMod | null, SlottedMod | null] = [...prev];
        next[index] = mod;
        return next;
      });
    } else {
      setSuffixSlots((prev) => {
        const next: [SlottedMod | null, SlottedMod | null, SlottedMod | null] = [...prev];
        next[index] = mod;
        return next;
      });
    }
    if (mod !== null) {
      setModPickerTarget(null);
    }
  };

  const clearAllSlots = () => {
    setPrefixSlots(EMPTY_THREE);
    setSuffixSlots(EMPTY_THREE);
    setSpecialModifierId(null);
  };

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  if (!crafting) {
    return (
      <div className="poe-card rounded-xl p-6 text-center text-sm text-[#9E9587]">
        Loading Path of Exile 2 Forge data...
      </div>
    );
  }

  const totalBaseCount = crafting.itemClasses.reduce((s, c) => s + c.bases.length, 0);
  const prefixPoolCount = allClassMods.filter((m) => m.group.slot === 'prefix').length;
  const suffixPoolCount = allClassMods.filter((m) => m.group.slot === 'suffix').length;

  // Exclude the currently edited slot AND block duplicate RePoE modGroup across different slots!
  const otherSlottedGroupIds = new Set<string>();
  const otherSlottedModGroups = new Set<string>();
  prefixSlots.forEach((s, idx) => {
    if (!s) return;
    if (modPickerTarget?.slot === 'prefix' && modPickerTarget.index === idx) return;
    otherSlottedGroupIds.add(s.groupId);
    const mg = modById.get(s.groupId)?.group.modGroup;
    if (mg) otherSlottedModGroups.add(mg.toLowerCase());
  });
  suffixSlots.forEach((s, idx) => {
    if (!s) return;
    if (modPickerTarget?.slot === 'suffix' && modPickerTarget.index === idx) return;
    otherSlottedGroupIds.add(s.groupId);
    const mg = modById.get(s.groupId)?.group.modGroup;
    if (mg) otherSlottedModGroups.add(mg.toLowerCase());
  });

  const handleAddForgeMatsToPlanner = () => {
    if (!onAddMatsToPlanner || !markovPlan || !activeClass) return;
    const ecoById = new Map((economy?.items ?? []).map((i) => [i.id, i]));
    const addedIds = new Set<string>();

    const pushCurrency = (id: string, fallbackName: string, qty: number) => {
      if (addedIds.has(id)) return;
      addedIds.add(id);
      const live = ecoById.get(id);
      onAddMatsToPlanner({
        economyItemId: live?.id,
        en: live?.en ?? fallbackName,
        pt: live?.pt ?? fallbackName,
        category: live?.category ?? 'currency',
        iconUrl: live?.iconUrl,
        quantity: qty,
        notes: `Forge plan: ${activeBase?.en ?? activeClass.en} (ilvl ${ilvl}+)`,
      });
    };

    for (const step of markovPlan.recommendedSteps) {
      if (step.actionId.startsWith('essence:')) {
        const essId = step.actionId.slice('essence:'.length);
        pushCurrency(essId, markovPlan.compatibleEssenceName ?? 'Greater Essence', 1);
      } else if (step.actionId === 'regal') {
        pushCurrency('curr-regal-orb', 'Regal Orb', 2);
      } else if (step.actionId === 'exalt') {
        pushCurrency('curr-exalted-orb', 'Exalted Orb', 3);
      } else if (step.actionId === 'sinistral-exalt') {
        pushCurrency('omen-sinistral-exaltation', 'Omen of Sinistral Exaltation', 1);
        pushCurrency('curr-exalted-orb', 'Exalted Orb', 2);
      } else if (step.actionId === 'dextral-exalt') {
        pushCurrency('omen-dextral-exaltation', 'Omen of Dextral Exaltation', 1);
        pushCurrency('curr-exalted-orb', 'Exalted Orb', 2);
      } else if (step.actionId === 'annul') {
        pushCurrency('curr-orb-of-annulment', 'Orb of Annulment', 1);
      } else if (step.actionId === 'whittling') {
        pushCurrency('omen-whittling', 'Omen of Whittling', 1);
        pushCurrency('curr-chaos-orb', 'Chaos Orb', 1);
      }
    }

    if (addedIds.size === 0) {
      pushCurrency('curr-exalted-orb', 'Exalted Orb', 2);
    }

    setMatsAddedToast(true);
    window.setTimeout(() => setMatsAddedToast(false), 1800);
  };

  // Render a single diegetic Prefix or Suffix slot bar
  const renderModSlotRow = (slot: ModSlot, index: 0 | 1 | 2, slotted: SlottedMod | null) => {
    const isLockedByMagic = rarity === 'magic' && index > 0;
    const isRestrictedOut =
      activeSpecialModifier?.effect.restrictSlot &&
      activeSpecialModifier.effect.restrictSlot !== slot;
    const isPrefix = slot === 'prefix';

    // 1) Locked state (Magic items only hold 1 Prefix & 1 Suffix — single tap upgrades to Rare & opens picker!)
    if (isLockedByMagic) {
      return (
        <button
          key={`${slot}-${index}`}
          type="button"
          onClick={() => openModPicker(slot, index)}
          className="group flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg border border-[#2A241E]/80 bg-[#110F0D]/90 px-3 text-center transition hover:border-[#C8A45D]/40 active:scale-[0.99]"
        >
          <Lock className="h-3.5 w-3.5 text-[#756A5C] transition group-hover:text-[#C8A45D]" />
          <span className="poe-serif text-xs tracking-wide text-[#756A5C] transition group-hover:text-[#D6C6A5]">
            Tap to Switch to &ldquo;Rare&rdquo; &amp; Slot
          </span>
        </button>
      );
    }

    // 2) Filled state — arcane blue bar for Prefixes, gilded gold bar for Suffixes
    const resolved = slotted ? modById.get(slotted.groupId) : undefined;
    if (slotted && resolved) {
      const tierObj =
        slotted.tierNum !== null
          ? resolved.availableTiers.find((t) => t.tier === slotted.tierNum) ?? null
          : null;
      const weight = tierObj ? tierObj.weight : resolved.totalGroupWeight;
      const denom = isPrefix ? slotPoolWeights.prefix : slotPoolWeights.suffix;
      const singleSlotPct = denom > 0 ? Number(((weight / denom) * 100).toFixed(1)) : 0;

      return (
        <div
          key={`${slot}-${index}`}
          className={`flex min-h-[52px] items-center gap-2 rounded-lg border px-2.5 py-1.5 transition ${
            isRestrictedOut
              ? 'border-[#2A2622] bg-[#141418]/70 opacity-50'
              : isPrefix
              ? 'border-[#5D7CE8]/70 bg-gradient-to-r from-[#131C3E] via-[#172452] to-[#131C3E] shadow-[inset_0_1px_0_rgba(160,185,255,0.2)]'
              : 'border-[#C8A45D]/70 bg-gradient-to-r from-[#261E11] via-[#342815] to-[#261E11] shadow-[inset_0_1px_0_rgba(244,216,148,0.2)]'
          }`}
        >
          <button
            type="button"
            onClick={() => openModPicker(slot, index)}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex items-center gap-1.5">
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  isPrefix
                    ? 'bg-[#8888FF]/25 text-[#C7D2FF]'
                    : 'bg-[#C8A45D]/25 text-[#F4D99B]'
                }`}
              >
                {tierObj ? `T${tierObj.tier}` : 'ANY'}
              </span>
              <span
                className={`truncate text-xs font-semibold ${
                  isPrefix ? 'text-[#E3E9FF]' : 'text-[#FAF0D7]'
                }`}
              >
                {tierObj ? tierObj.statEn : resolved.group.labelEn}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-white/60">
              <span>{tierObj ? tierObj.nameEn : `${resolved.availableTiers.length} tiers`}</span>
              <span>•</span>
              <span className="font-mono text-[#E5C682]">~{singleSlotPct}% in {slot} pool</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSlotMod(slot, index, null)}
            aria-label={`Remove ${resolved.group.labelEn}`}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-white/10 bg-black/35 text-white/70 hover:text-white active:scale-90"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      );
    }

    // 3) Empty slot — tactile recessed Forge groove with '+' affordance
    const poolCount = isPrefix ? prefixPoolCount : suffixPoolCount;
    return (
      <button
        key={`${slot}-${index}`}
        type="button"
        disabled={!activeClass}
        onClick={() => openModPicker(slot, index)}
        className={`flex min-h-[48px] w-full items-center justify-between gap-2 rounded-lg border border-dashed px-3 text-left transition active:scale-[0.99] ${
          !activeClass
            ? 'cursor-not-allowed border-[#24201C] bg-[#0D0D10]/70 opacity-45'
            : isRestrictedOut
            ? 'border-[#26231F] bg-[#0E0E11] opacity-40'
            : isPrefix
            ? 'border-[#3B4268] bg-[#0E1019] hover:border-[#8888FF]/70'
            : 'border-[#463A28] bg-[#13100C] hover:border-[#C8A45D]/70'
        }`}
      >
        <div className="flex items-center gap-2">
          <span
            className={`flex h-6 w-6 items-center justify-center rounded-md border ${
              isPrefix
                ? 'border-[#8888FF]/35 bg-[#8888FF]/10 text-[#9DA9FF]'
                : 'border-[#C8A45D]/35 bg-[#C8A45D]/10 text-[#E5C682]'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
          </span>
          <span className="text-xs font-medium text-[#B8B0A2]">
            {activeClass ? `Add ${isPrefix ? 'Prefix' : 'Suffix'} #${index + 1}` : `${isPrefix ? 'Prefix' : 'Suffix'} Slot ${index + 1}`}
          </span>
        </div>

        {activeClass && (
          <span className="text-[10px] font-medium text-[#7F776B]">
            {poolCount} mods
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-3 pb-2">
      {/* 1. DIEGETIC FORGE ALTAR (Item Socket + Rarity + ilvl) */}
      <section className="poe-tooltip-frame relative overflow-hidden rounded-2xl p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Hammer className="h-4 w-4 text-[#C8A45D]" />
            <h2 className="poe-serif text-sm font-bold tracking-wide text-[#E5C682]">
              PoE 2 Crafting Forge
            </h2>
          </div>
          <span className="text-[10px] text-[#8E867A]">
            {crafting.itemClasses.length} classes • {totalBaseCount} bases
          </span>
        </div>

        {!activeClass ? (
          /* EMPTY FORGE ALTAR SOCKET */
          <button
            type="button"
            onClick={openItemPicker}
            className="group mt-3 flex w-full flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-[#C8A45D]/50 bg-[radial-gradient(circle_at_center,rgba(200,164,93,0.12)_0%,rgba(11,11,13,0.9)_75%)] px-4 py-6 text-center transition hover:border-[#E5C682] active:scale-[0.99]"
          >
            <div className="relative flex h-16 w-16 items-center justify-center rounded-xl border border-[#C8A45D]/60 bg-[#0B0B0D]/90 shadow-[0_0_24px_rgba(200,164,93,0.18)] transition group-hover:scale-105">
              <Plus className="h-7 w-7 text-[#E5C682]" />
              <span className="absolute -left-1 -top-1 h-2.5 w-2.5 border-l-2 border-t-2 border-[#C8A45D]" />
              <span className="absolute -right-1 -top-1 h-2.5 w-2.5 border-r-2 border-t-2 border-[#C8A45D]" />
              <span className="absolute -bottom-1 -left-1 h-2.5 w-2.5 border-b-2 border-l-2 border-[#C8A45D]" />
              <span className="absolute -bottom-1 -right-1 h-2.5 w-2.5 border-b-2 border-r-2 border-[#C8A45D]" />
            </div>
            <div>
              <div className="poe-serif text-sm font-bold text-[#F3E2BA]">
                Place an Item in the Forge
              </div>
              <p className="mt-0.5 text-[11px] text-[#9E9587]">
                Choose an item class first — specific base is optional
              </p>
            </div>
          </button>
        ) : (
          /* ACTIVE ITEM IN FORGE SOCKET */
          <div className="mt-3 flex flex-col gap-2.5">
            <div className="flex items-center gap-3 rounded-xl border border-[#C8A45D]/40 bg-[#0B0B0D]/90 p-2.5">
              <button
                type="button"
                onClick={openItemPicker}
                aria-label="Change forged item"
                className="relative shrink-0 rounded-xl border border-[#C8A45D]/50 bg-[#151419] p-1 shadow-[0_0_16px_rgba(200,164,93,0.18)] active:scale-95"
              >
                <GameItemIcon
                  src={activeBase?.iconUrl ?? activeClass.iconUrl}
                  alt={activeBase?.en ?? activeClass.en}
                  rarity={rarity}
                  category="base"
                  size="lg"
                />
              </button>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                      rarity === 'rare'
                        ? 'bg-[#FFFF77]/15 text-[#FFFF77]'
                        : 'bg-[#8888FF]/20 text-[#A7B2FF]'
                    }`}
                  >
                    {rarity}
                  </span>
                  <span className="truncate text-[10px] uppercase tracking-wider text-[#9E9587]">
                    {activeClass.en}
                  </span>
                </div>

                <div
                  className={`poe-serif mt-0.5 truncate text-sm font-bold ${
                    rarity === 'rare' ? 'text-[#FFFF99]' : 'text-[#A7B2FF]'
                  }`}
                >
                  {activeBase ? activeBase.en : `Any ${activeClass.en}`}
                </div>

                {activeBase ? (
                  <div className="mt-0.5 truncate text-[11px] text-[#8888FF]">
                    {activeBase.implicitEn ?? 'No fixed implicit'}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setPickerSlotGroup(activeClass.slotGroup);
                      setPickerClassId(activeClass.id);
                      setPickerStep('base');
                      setBaseSearch('');
                      setItemPickerOpen(true);
                    }}
                    className="mt-0.5 inline-flex items-center gap-0.5 text-[11px] text-[#C8A45D] hover:underline"
                  >
                    All {activeClass.bases.length} bases • Pick specific base
                    <ChevronRight className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="flex shrink-0 flex-col gap-1">
                <button
                  type="button"
                  onClick={openItemPicker}
                  className="rounded-lg border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-2.5 py-1 text-[10px] font-semibold text-[#E5C682] active:scale-95"
                >
                  Swap
                </button>
                <button
                  type="button"
                  onClick={clearForgeItem}
                  aria-label="Remove item from forge"
                  className="rounded-lg border border-[#2A2622] bg-[#141418] px-2.5 py-1 text-[10px] font-medium text-[#9E9587] active:scale-95"
                >
                  Clear
                </button>
              </div>
            </div>

            {/* Inline Forge Controls: Magic/Rare toggle + ilvl pill + Trade */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex rounded-lg border border-[#2A2622] bg-[#0B0B0D] p-0.5">
                <button
                  type="button"
                  onClick={() => setRarity('magic')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    rarity === 'magic'
                      ? 'bg-[#8888FF]/25 text-[#C1C8FF]'
                      : 'text-[#8E867A]'
                  }`}
                >
                  Magic (1P/1S)
                </button>
                <button
                  type="button"
                  onClick={() => setRarity('rare')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    rarity === 'rare'
                      ? 'bg-[#FFFF77]/20 text-[#FFFF99]'
                      : 'text-[#8E867A]'
                  }`}
                >
                  Rare (3P/3S)
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowIlvlDrawer((v) => !v)}
                  className="flex items-center gap-1 rounded-lg border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-2.5 py-1 font-mono text-[11px] font-bold text-[#E5C682] active:scale-95"
                >
                  ilvl {ilvl >= 84 ? '84+' : ilvl}
                  {showIlvlDrawer ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>

                {activeBase && (
                  <a
                    href={buildOfficialPoE2TradeUrl({
                      leagueName,
                      itemNameEn: activeBase.en,
                      baseTypeEn: activeBase.en,
                      minIlvl: ilvl,
                      rarity,
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 rounded-lg border border-[#2A2622] bg-[#141418] px-2.5 py-1 text-[11px] font-semibold text-[#D6CFC2]"
                  >
                    <ExternalLink className="h-3 w-3 text-[#C8A45D]" />
                    Trade
                  </a>
                )}
              </div>
            </div>

            {showIlvlDrawer && (
              <div className="rounded-xl border border-[#2A2622] bg-[#0B0B0D]/90 p-2.5">
                <input
                  type="range"
                  min={1}
                  max={84}
                  value={ilvl}
                  onChange={(e) => setIlvl(Number(e.target.value))}
                  className="poe-slider h-2 w-full cursor-pointer"
                  aria-label="Select Item Level"
                />
                <div className="mt-2 flex gap-1.5 overflow-x-auto no-scrollbar">
                  {ILVL_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setIlvl(preset)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                        ilvl === preset
                          ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                          : 'border-[#2A2622] bg-[#141418] text-[#9E9587]'
                      }`}
                    >
                      {preset === 84 ? '84+' : preset}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 2. DIEGETIC 6-SLOT AFFIX BENCH (3 PREFIXES + 3 SUFFIXES) */}
      <section className="poe-card overflow-hidden rounded-2xl p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="poe-serif text-xs font-bold tracking-wide text-[#D6CFC2]">
            Affix Slots
          </span>
          {activeSlottedTargetKeys.size > 0 && (
            <button
              type="button"
              onClick={clearAllSlots}
              className="inline-flex items-center gap-1 text-[11px] text-[#9E9587] hover:text-[#E5C682]"
            >
              <RotateCcw className="h-3 w-3" />
              Reset slots
            </button>
          )}
        </div>

        {/* PREFIXES RACK */}
        <div className="flex gap-2">
          <div className="flex w-6 shrink-0 flex-col items-center justify-center rounded-lg border border-[#5D7CE8]/35 bg-[#121830] py-2">
            <span
              className="poe-serif text-[10px] font-bold tracking-[0.22em] text-[#9EB2FF]"
              style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
            >
              PREFIX
            </span>
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            {([0, 1, 2] as const).map((idx) => renderModSlotRow('prefix', idx, prefixSlots[idx]))}
          </div>
        </div>

        {/* Subtle ornate divider between Prefixes & Suffixes */}
        <div className="my-2.5 flex items-center gap-2">
          <div className="h-px flex-1 bg-gradient-to-r from-transparent via-[#3B3328] to-transparent" />
          <span className="h-1.5 w-1.5 rotate-45 bg-[#C8A45D]/60" />
          <div className="h-px flex-1 bg-gradient-to-r from-transparent via-[#3B3328] to-transparent" />
        </div>

        {/* SUFFIXES RACK */}
        <div className="flex gap-2">
          <div className="flex w-6 shrink-0 flex-col items-center justify-center rounded-lg border border-[#C8A45D]/35 bg-[#211A10] py-2">
            <span
              className="poe-serif text-[10px] font-bold tracking-[0.22em] text-[#E5C682]"
              style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
            >
              SUFFIX
            </span>
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            {([0, 1, 2] as const).map((idx) => renderModSlotRow('suffix', idx, suffixSlots[idx]))}
          </div>
        </div>
      </section>

      {/* 3. LIVE ODDS READOUT & OMEN / ESSENCE SIMULATOR */}
      <section className="poe-card rounded-2xl p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Dices className="h-4 w-4 text-[#C8A45D]" />
            <h3 className="poe-serif text-xs font-bold tracking-wide text-[#E5C682]">
              Craft Roll Odds
            </h3>
          </div>
          <span className="text-[10px] text-[#8E867A]">
            {activeSlottedTargetKeys.size === 0
              ? 'Tap any slot to target mods'
              : `${activeSlottedTargetKeys.size} target(s) slotted`}
          </span>
        </div>

        <div className="mt-2 grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-[#C8A45D]/35 bg-[#0B0B0D]/85 p-2 text-center">
            <div className="text-[10px] text-[#9E9587]">
              {slottedTargets.length > 1
                ? `All ${slottedTargets.length} Mods`
                : 'Hit Chance'}
            </div>
            <div className="mt-0.5 text-base font-bold text-[#E5C682]">
              {jointOdds.allTogetherProbability > 0
                ? jointOdds.allTogetherPercent < 0.01
                  ? `${jointOdds.allTogetherPercent.toFixed(4)}%`
                  : `${jointOdds.allTogetherPercent}%`
                : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-[#2A2622] bg-[#0B0B0D]/85 p-2 text-center">
            <div className="text-[10px] text-[#9E9587]">
              {slottedTargets.length > 1 ? 'Avg Raw Rolls' : 'Avg Tries'}
            </div>
            <div className="mt-0.5 text-base font-bold text-[#E8E2D5]">
              {jointOdds.allTogetherAvgTries
                ? `~${jointOdds.allTogetherAvgTries.toLocaleString()}`
                : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-[#2A2622] bg-[#0B0B0D]/85 p-2 text-center">
            <div className="text-[10px] text-[#9E9587]">Any 1 Mod</div>
            <div className="mt-0.5 font-mono text-sm font-semibold text-[#AA9E82]">
              {odds.probabilityPercent > 0 ? `${odds.probabilityPercent}%` : '—'}
            </div>
          </div>
        </div>

        {slottedTargets.length > 1 && (
          <p className="mt-1.5 text-[10px] leading-snug text-[#8E867A]">
            Exact joint odds without replacement across{' '}
            {rarity === 'magic' ? '1P + 1S Magic' : '3P + 3S Rare'} slots. Use the Markov plan
            below for staged crafting cost with Essences &amp; Omens.
          </p>
        )}

        {/* Absorbing Markov Chain + MDP Optimal Crafting Plan (Live League Prices) */}
        {markovPlan && markovPlan.feasible && (
          <div className="mt-3 rounded-xl border border-[#C8A45D]/35 bg-[#0C0C10]/95 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowMarkovPlan((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#E5C682]">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#C8A45D]" />
                  <span>Markov Optimal Plan</span>
                  {markovPlan.compatibleEssenceName && (
                    <span className="truncate rounded bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-sky-200">
                      Essence Match
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-[10px] text-[#9E9587]">
                  EV{' '}
                  <strong className="font-mono text-[#E8E2D5]">
                    {formatPriceSmart(markovPlan.optimalEvCostExalted, divineRate).primary}
                  </strong>{' '}
                  · ≈P90{' '}
                  <strong className="font-mono text-amber-300">
                    {formatPriceSmart(markovPlan.p90CostExalted, divineRate).primary}
                  </strong>
                  {markovPlan.recoveryAdvice && (
                    <span> · Brick: {markovPlan.recoveryAdvice.bestLabel}</span>
                  )}
                </div>
              </div>
              {showMarkovPlan ? (
                <ChevronUp className="h-4 w-4 shrink-0 text-[#8E867A]" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0 text-[#8E867A]" />
              )}
            </button>

            {showMarkovPlan && (
              <div className="poe-anim-pop flex flex-col gap-2 border-t border-[#23201C] px-3 py-2.5 text-[11px]">
                <div className="flex flex-col gap-1.5">
                  {markovPlan.recommendedSteps.map((st) => (
                    <div
                      key={st.order}
                      className="flex items-start gap-2 rounded-lg border border-[#23201C] bg-[#121217] px-2.5 py-1.5"
                    >
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#C8A45D]/20 font-mono text-[9px] font-bold text-[#E5C682]">
                        {st.order}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-semibold text-[#E8E2D5]">
                            {st.titleEn}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-[#C8A45D]">
                            {formatPriceSmart(st.unitCostExalted, divineRate).primary}/try
                          </span>
                        </div>
                        <div className="text-[10px] leading-snug text-[#9E9587]">
                          {st.detailEn}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {markovPlan.recoveryAdvice && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-bold text-amber-200">
                      <span>On Bad Mod (Markov MDP): {markovPlan.recoveryAdvice.bestLabel}</span>
                      {markovPlan.recoveryAdvice.savingsVsRestartExalted > 0 && (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                          Saves{' '}
                          {
                            formatPriceSmart(
                              markovPlan.recoveryAdvice.savingsVsRestartExalted,
                              divineRate
                            ).primary
                          }
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[10px] leading-snug text-amber-100/85">
                      {markovPlan.recoveryAdvice.explanationEn}
                    </p>
                    <div className="mt-1.5 grid grid-cols-3 gap-1 text-center font-mono text-[9px]">
                      <div
                        className={`rounded border px-1.5 py-1 ${
                          markovPlan.recoveryAdvice.bestAction === 'restart'
                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                            : 'border-[#26231F] bg-[#0B0B0D]/80 text-[#9E9587]'
                        }`}
                      >
                        <div>Restart</div>
                        <div className="font-bold">
                          {
                            formatPriceSmart(
                              markovPlan.recoveryAdvice.restartEvExalted,
                              divineRate
                            ).primary
                          }
                        </div>
                      </div>
                      <div
                        className={`rounded border px-1.5 py-1 ${
                          markovPlan.recoveryAdvice.bestAction === 'annul'
                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                            : 'border-[#26231F] bg-[#0B0B0D]/80 text-[#9E9587]'
                        }`}
                      >
                        <div>Annul</div>
                        <div className="font-bold">
                          {
                            formatPriceSmart(
                              markovPlan.recoveryAdvice.annulEvExalted,
                              divineRate
                            ).primary
                          }
                        </div>
                      </div>
                      <div
                        className={`rounded border px-1.5 py-1 ${
                          markovPlan.recoveryAdvice.bestAction === 'whittling'
                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                            : 'border-[#26231F] bg-[#0B0B0D]/80 text-[#9E9587]'
                        }`}
                      >
                        <div>Whittling</div>
                        <div className="font-bold">
                          {
                            formatPriceSmart(
                              markovPlan.recoveryAdvice.whittlingEvExalted,
                              divineRate
                            ).primary
                          }
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {onAddMatsToPlanner && (
                  <button
                    type="button"
                    onClick={handleAddForgeMatsToPlanner}
                    className={`flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg border px-3 text-[11px] font-semibold transition active:scale-[0.99] ${
                      matsAddedToast
                        ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-300'
                        : 'border-[#C8A45D]/45 bg-[#C8A45D]/15 text-[#E5C682]'
                    }`}
                  >
                    {matsAddedToast ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        Craft Materials Added to Planner
                      </>
                    ) : (
                      <>
                        <ClipboardPlus className="h-3.5 w-3.5" />
                        Add Mats to Planner
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Omen & Greater Essence Strip */}
        <div className="mt-3">
          <div className="flex items-center gap-1 text-[11px] text-[#9E9587]">
            <Sparkles className="h-3 w-3 text-[#C8A45D]" />
            Omen / Greater Essence Modifier:
          </div>
          <div className="mt-1.5 flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            <button
              type="button"
              onClick={() => setSpecialModifierId(null)}
              className={`min-h-[34px] shrink-0 rounded-full border px-3 text-[11px] font-medium ${
                specialModifierId === null
                  ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                  : 'border-[#2A2622] bg-[#0F0F13] text-[#9E9587]'
              }`}
            >
              Standard Orb
            </button>
            {crafting.specialModifiers.map((mod) => {
              const active = specialModifierId === mod.id;
              return (
                <button
                  key={mod.id}
                  type="button"
                  onClick={() => setSpecialModifierId(active ? null : mod.id)}
                  className={`flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border pl-1.5 pr-3 text-[11px] font-medium ${
                    active
                      ? 'border-[#C8A45D] bg-[#C8A45D]/25 text-[#E5C682]'
                      : 'border-[#2A2622] bg-[#0F0F13] text-[#B9B1A3]'
                  }`}
                >
                  <GameItemIcon
                    src={mod.iconUrl}
                    alt={mod.en}
                    category={mod.kind === 'omen' ? 'omen' : 'currency'}
                    size="xs"
                    className="rounded-full"
                  />
                  <span>{mod.en.replace(/^Omen of |^Greater Essence of /, '')}</span>
                </button>
              );
            })}
          </div>
          {activeSpecialModifier && (
            <p className="mt-1 text-[11px] text-[#C8A45D]">
              {activeSpecialModifier.en}: {activeSpecialModifier.descriptionEn}
            </p>
          )}
        </div>
      </section>

      {/* =================================================================== */}
      {/* MODAL 1: DIEGETIC ITEM FORGE PICKER (Step 1 Class -> Step 2 Optional Base) */}
      {/* =================================================================== */}
      <BottomSheet
        open={itemPickerOpen}
        onClose={() => setItemPickerOpen(false)}
        maxHeightClass="max-h-[84dvh]"
        header={
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {pickerStep === 'base' && (
                <button
                  type="button"
                  onClick={() => setPickerStep('class')}
                  aria-label="Back to item classes"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D] text-[#E5C682]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
              )}
              <div>
                <h3 className="poe-serif text-base font-bold text-[#E5C682]">
                  {pickerStep === 'class'
                    ? 'Choose Item Type'
                    : `${pickerActiveClass?.en ?? 'Item'} Base (Optional)`}
                </h3>
                <p className="text-[11px] text-[#9E9587]">
                  {pickerStep === 'class'
                    ? 'Step 1 of 2 — Pick any PoE 2 weapon, armour, or jewellery class'
                    : 'Use all bases of this class or narrow to a specific base'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setItemPickerOpen(false)}
              aria-label="Close item picker"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D] text-[#9E9587]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        }
      >
        {pickerStep === 'class' ? (
          <div key="picker-step-class" className="poe-anim-back flex min-h-0 flex-1 flex-col">
            <div className="mt-1 grid shrink-0 grid-cols-3 gap-1.5">
              {SLOT_GROUPS.map((sg) => {
                const active = sg.id === pickerSlotGroup;
                return (
                  <button
                    key={sg.id}
                    type="button"
                    onClick={() => setPickerSlotGroup(sg.id)}
                    className={`min-h-[36px] rounded-xl border text-xs font-semibold transition active:scale-95 ${
                      active
                        ? 'border-[#C8A45D] bg-[#C8A45D] text-[#0B0B0D]'
                        : 'border-[#2A2622] bg-[#0F0F13] text-[#9E9587]'
                    }`}
                  >
                    {sg.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
              <div className="grid grid-cols-2 gap-2 pb-4">
                {pickerClasses.map((cls) => (
                  <button
                    key={cls.id}
                    type="button"
                    onClick={() => {
                      setPickerClassId(cls.id);
                      setBaseSearch('');
                      setPickerStep('base');
                    }}
                    className={`poe-press flex shrink-0 items-center gap-2.5 rounded-xl border p-2.5 text-left ${
                      cls.id === selectedClassId
                        ? 'border-[#C8A45D] bg-[#C8A45D]/15'
                        : 'border-[#2A2622] bg-[#0F0F13] hover:border-[#C8A45D]/50'
                    }`}
                  >
                    <GameItemIcon src={cls.iconUrl} alt={cls.en} category="base" size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold text-[#E8E2D5]">{cls.en}</div>
                      <div className="text-[10px] text-[#9E9587]">{cls.bases.length} bases</div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[#6F675C]" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          pickerActiveClass && (
            <div key={`picker-step-base-${pickerActiveClass.id}`} className="poe-anim-forward flex min-h-0 flex-1 flex-col">
              {/* Primary quick action: Skip specific base (optional!) */}
              <button
                type="button"
                onClick={() => commitForgeItem(pickerActiveClass.id, null)}
                className="mt-1 flex min-h-[46px] w-full shrink-0 items-center justify-between gap-2 rounded-xl border border-[#C8A45D] bg-[#C8A45D]/20 px-3.5 text-left active:scale-[0.99]"
              >
                <div className="flex items-center gap-2.5">
                  <GameItemIcon
                    src={pickerActiveClass.iconUrl}
                    alt={pickerActiveClass.en}
                    category="base"
                    size="sm"
                  />
                  <div>
                    <div className="text-xs font-bold text-[#F6E2B3]">
                      Any {pickerActiveClass.en} (Skip Base)
                    </div>
                    <div className="text-[10px] text-[#CFC3AA]">
                      Inspect full {pickerActiveClass.en} Prefix &amp; Suffix pool
                    </div>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#E5C682]" />
              </button>

              {pickerActiveClass.bases.length > 8 && (
                <div className="relative mt-2.5 shrink-0">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#C8A45D]" />
                  <input
                    type="text"
                    inputMode="search"
                    enterKeyHint="search"
                    value={baseSearch}
                    onChange={(e) => setBaseSearch(e.target.value)}
                    placeholder={`Filter ${pickerActiveClass.bases.length} ${pickerActiveClass.en} bases...`}
                    className="h-10 w-full rounded-xl border border-[#2A2622] bg-[#0B0B0D] pl-9 pr-9 text-xs text-[#E8E2D5] placeholder:text-[#736B60] focus:border-[#C8A45D] focus:outline-none"
                  />
                  {baseSearch && (
                    <button
                      type="button"
                      onClick={() => setBaseSearch('')}
                      aria-label="Clear base filter"
                      className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-[#9E9587] hover:text-[#E5C682]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}

              <div className="mt-2.5 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
                <div className="flex flex-col gap-1.5 pb-1">
                  {filteredPickerBases.map((base) => {
                    const loc = getBaseLocalized(base.id, base.pt, base.en);
                    const isCurrent = base.id === selectedBaseId;
                    return (
                      <button
                        key={base.id}
                        type="button"
                        onClick={() => commitForgeItem(pickerActiveClass.id, base.id)}
                        className={`flex shrink-0 items-center gap-2.5 rounded-xl border p-2.5 text-left transition active:scale-[0.99] ${
                          isCurrent
                            ? 'border-[#C8A45D] bg-[#C8A45D]/15'
                            : 'border-[#2A2622] bg-[#0F0F13]'
                        }`}
                      >
                        <GameItemIcon src={base.iconUrl} alt={base.en} category="base" size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-bold text-[#E8E2D5]">
                              {base.en}
                            </span>
                            <span className="shrink-0 rounded bg-[#1D1C22] px-1.5 py-0.5 font-mono text-[9px] text-[#9E9587]">
                              Lvl {base.dropLevel}
                            </span>
                          </div>
                          {loc && (
                            <div className="truncate text-[10px] text-[#B8B0A2]">{loc}</div>
                          )}
                          {base.implicitEn && (
                            <div className="truncate text-[10px] text-[#8888FF]">
                              {base.implicitEn}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )
        )}
      </BottomSheet>

      {/* =================================================================== */}
      {/* MODAL 2: MOD SLOT PICKER (Prefixes or Suffixes + Tier Selector)     */}
      {/* =================================================================== */}
      <BottomSheet
        open={Boolean(modPickerTarget)}
        onClose={() => setModPickerTarget(null)}
        maxHeightClass="max-h-[84dvh]"
        header={
          modPickerTarget && (
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3
                  className={`poe-serif text-base font-bold ${
                    modPickerTarget.slot === 'prefix' ? 'text-[#A7B6FF]' : 'text-[#E5C682]'
                  }`}
                >
                  Select {modPickerTarget.slot === 'prefix' ? 'Prefix' : 'Suffix'} (Slot #
                  {modPickerTarget.index + 1})
                </h3>
                <p className="text-[11px] text-[#9E9587]">
                  {activeBase ? activeBase.en : activeClass?.en} • ilvl{' '}
                  {ilvl >= 84 ? '84+' : ilvl} • {pickerModList.length} eligible mods
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModPickerTarget(null)}
                aria-label="Close modifier picker"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D] text-[#9E9587]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )
        }
      >
        {modPickerTarget && (
          <>
            {/* Search + Tag chips */}
            <div className="relative mt-1 shrink-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#C8A45D]" />
              <input
                type="text"
                inputMode="search"
                enterKeyHint="search"
                value={modSearch}
                onChange={(e) => setModSearch(e.target.value)}
                placeholder={`Search ${modPickerTarget.slot}es (e.g. Life, Fire, Crit, Speed)...`}
                className="h-10 w-full rounded-xl border border-[#2A2622] bg-[#0B0B0D] pl-9 pr-9 text-xs text-[#E8E2D5] placeholder:text-[#736B60] focus:border-[#C8A45D] focus:outline-none"
              />
              {modSearch && (
                <button
                  type="button"
                  onClick={() => setModSearch('')}
                  aria-label="Clear modifier search"
                  className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-[#9E9587] hover:text-[#E5C682]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="mt-2 flex shrink-0 gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              {crafting.availableTags.map((tag) => {
                const active = selectedTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleTag(tag)}
                    className={`min-h-[30px] shrink-0 rounded-full border px-2.5 text-[11px] font-medium transition ${
                      active
                        ? 'border-[#C8A45D] bg-[#C8A45D] font-bold text-[#0B0B0D]'
                        : 'border-[#2A2622] bg-[#101014] text-[#B9B1A3]'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>

            {/* Eligible Mod Groups — min-h-0 flex-1 + shrink-0 cards prevents vertical clipping/overlap */}
            <div className="mt-2 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
              <div className="flex flex-col gap-2 pb-1">
                {pickerModList.length === 0 ? (
                  <div className="rounded-xl border border-[#2A2622] bg-[#0B0B0D] p-5 text-center text-xs text-[#9E9587]">
                    No {modPickerTarget.slot}es match this filter at ilvl {ilvl}.
                  </div>
                ) : (
                  pickerModList.map(({ group, availableTiers, totalGroupWeight }) => {
                    const isExpanded = expandedModGroupId === group.id;
                    const usedElsewhere =
                      otherSlottedGroupIds.has(group.id) ||
                      otherSlottedModGroups.has(group.modGroup.toLowerCase());
                    const showPtSub =
                      gameLang === 'pt-BR' &&
                      group.labelPt &&
                      group.labelPt.toLowerCase() !== group.labelEn.toLowerCase();
                    const denom =
                      modPickerTarget.slot === 'prefix'
                        ? slotPoolWeights.prefix
                        : slotPoolWeights.suffix;
                    const pct = denom > 0 ? ((totalGroupWeight / denom) * 100).toFixed(1) : '0';

                    return (
                      <div
                        key={group.id}
                        className={`poe-list-item shrink-0 overflow-hidden rounded-xl border transition-colors ${
                          usedElsewhere
                            ? 'border-[#23201D] bg-[#0C0C0F] opacity-50'
                            : 'border-[#2A2622] bg-[#111116]'
                        }`}
                      >
                        <div className="flex items-center gap-2 p-2.5">
                          <button
                            type="button"
                            disabled={usedElsewhere}
                            onClick={() =>
                              setSlotMod(modPickerTarget.slot, modPickerTarget.index, {
                                groupId: group.id,
                                tierNum: null,
                              })
                            }
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="text-xs font-semibold leading-snug text-[#E8E2D5]">
                              {group.labelEn}
                            </div>
                            {showPtSub && (
                              <div className="truncate text-[10px] text-[#A8A092]">
                                ↔ {group.labelPt}
                              </div>
                            )}
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] leading-tight text-[#9E9587]">
                              <span className="font-mono text-[#E5C682]">~{pct}%</span>
                              <span>•</span>
                              <span>{availableTiers.length} tiers</span>
                              {group.tags.slice(0, 3).map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded bg-[#1D1C22] px-1.5 py-0.5 text-[9px] text-[#AA9E82]"
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setExpandedModGroupId((prev) => (prev === group.id ? null : group.id))
                            }
                            className="flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-2 text-[10px] font-semibold text-[#C8A45D]"
                          >
                            Tiers
                            {isExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>

                        {isExpanded && (
                          <div className="poe-anim-pop border-t border-[#26231F] bg-[#0B0B0E] px-2.5 py-1.5">
                            <div className="flex flex-col divide-y divide-[#1E1C19]">
                              {availableTiers.map((tier) => (
                                <button
                                  key={tier.tier}
                                  type="button"
                                  disabled={usedElsewhere}
                                  onClick={() =>
                                    setSlotMod(modPickerTarget.slot, modPickerTarget.index, {
                                      groupId: group.id,
                                      tierNum: tier.tier,
                                    })
                                  }
                                  className="flex items-center justify-between gap-2 py-2 text-left active:opacity-80"
                                >
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className="rounded bg-[#C8A45D]/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#E5C682]">
                                        T{tier.tier}
                                      </span>
                                      <span className="truncate text-xs font-medium text-[#D6CFC2]">
                                        {tier.nameEn}
                                      </span>
                                    </div>
                                    <div className="mt-0.5 text-[11px] text-[#8888FF]">
                                      {tier.statEn}
                                    </div>
                                  </div>
                                  <div className="shrink-0 text-right font-mono text-[10px] text-[#9E9587]">
                                    <div>ilvl {tier.minIlvl}+</div>
                                    <div className="text-[#AA9E82]">W: {tier.weight}</div>
                                  </div>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </>
        )}
      </BottomSheet>
    </div>
  );
}
