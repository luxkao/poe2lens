import {
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Dices,
  ExternalLink,
  RotateCcw,
  Search,
  Sparkles,
  Square,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { GameItemIcon } from '../../components/GameItemIcon';
import {
  calculateCraftingOdds,
  getAvailableModsForClass,
} from '../../services/crafting/oddsCalculator';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import type {
  CraftingDataset,
  CraftingItemClass,
  GameLanguageCode,
  ModSlot,
} from '../../types/poe2';

interface CraftingTabProps {
  crafting: CraftingDataset | null;
  leagueName: string;
  gameLang: GameLanguageCode;
  localizedNames: Record<string, string>;
  preselectedClassId?: string;
  preselectedBaseId?: string;
}

const ILVL_PRESETS = [45, 65, 75, 81, 82, 84];

const SLOT_GROUPS: Array<{ id: CraftingItemClass['slotGroup']; label: string }> = [
  { id: 'weapon', label: 'Weapons' },
  { id: 'armour', label: 'Armour & Off-Hand' },
  { id: 'jewellery', label: 'Jewellery & Flasks' },
];

export function CraftingTab({
  crafting,
  leagueName,
  gameLang,
  localizedNames,
  preselectedClassId,
  preselectedBaseId,
}: CraftingTabProps) {
  const [slotGroup, setSlotGroup] = useState<CraftingItemClass['slotGroup']>('weapon');
  const [selectedClassId, setSelectedClassId] = useState<string>('wand');
  const [selectedBaseId, setSelectedBaseId] = useState<string>('');
  const [baseSearch, setBaseSearch] = useState('');
  const [ilvl, setIlvl] = useState<number>(82);
  const [activeSlot, setActiveSlot] = useState<ModSlot>('prefix');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [selectedTargets, setSelectedTargets] = useState<Set<string>>(() => new Set());
  const [specialModifierId, setSpecialModifierId] = useState<string | null>(null);

  useEffect(() => {
    if (!crafting) return;
    if (preselectedClassId) {
      const targetClass = crafting.itemClasses.find((c) => c.id === preselectedClassId);
      if (targetClass) {
        setSlotGroup(targetClass.slotGroup);
        setSelectedClassId(targetClass.id);
        setSelectedTargets(new Set());
        setBaseSearch('');
      }
    }
    if (preselectedBaseId) {
      setSelectedBaseId(preselectedBaseId);
    }
  }, [crafting, preselectedClassId, preselectedBaseId]);

  const classesInSlot = useMemo(() => {
    if (!crafting) return [];
    return crafting.itemClasses.filter((c) => c.slotGroup === slotGroup);
  }, [crafting, slotGroup]);

  const activeClass = useMemo(() => {
    if (!crafting) return null;
    return (
      crafting.itemClasses.find((c) => c.id === selectedClassId) ??
      classesInSlot[0] ??
      crafting.itemClasses[0] ??
      null
    );
  }, [crafting, selectedClassId, classesInSlot]);

  const getBaseLocalized = (baseId: string, ptFallback: string, enName: string) => {
    if (gameLang === 'en') return null;
    const loc = localizedNames[baseId] ?? (gameLang === 'pt-BR' ? ptFallback : null);
    if (!loc || loc.toLowerCase() === enName.toLowerCase()) return null;
    return loc;
  };

  const filteredBases = useMemo(() => {
    if (!activeClass) return [];
    const q = baseSearch.trim().toLowerCase();
    if (!q) return activeClass.bases;
    return activeClass.bases.filter((b) => {
      const loc = getBaseLocalized(b.id, b.pt, b.en) ?? '';
      return b.en.toLowerCase().includes(q) || loc.toLowerCase().includes(q);
    });
  }, [activeClass, baseSearch, gameLang, localizedNames]);

  const activeBase = useMemo(() => {
    if (!activeClass) return null;
    return (
      filteredBases.find((b) => b.id === selectedBaseId) ??
      filteredBases[0] ??
      activeClass.bases[0] ??
      null
    );
  }, [activeClass, filteredBases, selectedBaseId]);

  const allClassMods = useMemo(() => {
    if (!crafting || !activeClass) return [];
    return getAvailableModsForClass(
      crafting.modGroups,
      activeClass.id,
      ilvl,
      undefined,
      activeBase?.tags
    );
  }, [crafting, activeClass, activeBase, ilvl]);

  const visibleMods = useMemo(() => {
    return allClassMods.filter(({ group }) => {
      if (group.slot !== activeSlot) return false;
      if (selectedTags.length === 0) return true;
      return selectedTags.some((tag) => group.tags.includes(tag));
    });
  }, [allClassMods, activeSlot, selectedTags]);

  const activeSpecialModifier = useMemo(() => {
    if (!crafting || !specialModifierId) return null;
    return crafting.specialModifiers.find((m) => m.id === specialModifierId) ?? null;
  }, [crafting, specialModifierId]);

  const odds = useMemo(
    () =>
      calculateCraftingOdds({
        allClassMods,
        selectedTargetKeys: selectedTargets,
        specialModifier: activeSpecialModifier,
      }),
    [allClassMods, selectedTargets, activeSpecialModifier]
  );

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const toggleGroupTarget = (groupId: string) => {
    setSelectedTargets((prev) => {
      const next = new Set(prev);
      const groupKey = `group:${groupId}`;
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        for (const k of Array.from(next)) {
          if (k.startsWith(`tier:${groupId}:`)) next.delete(k);
        }
        next.add(groupKey);
      }
      return next;
    });
  };

  const toggleTierTarget = (groupId: string, tierNum: number) => {
    setSelectedTargets((prev) => {
      const next = new Set(prev);
      const groupKey = `group:${groupId}`;
      const tierKey = `tier:${groupId}:${tierNum}`;
      if (next.has(groupKey)) next.delete(groupKey);
      if (next.has(tierKey)) next.delete(tierKey);
      else next.add(tierKey);
      return next;
    });
  };

  if (!crafting || !activeClass) {
    return (
      <div className="poe-card rounded-xl p-6 text-center text-sm text-[#9E9587]">
        Loading Path of Exile 2 crafting data...
      </div>
    );
  }

  const prefixCount = allClassMods.filter((m) => m.group.slot === 'prefix').length;
  const suffixCount = allClassMods.filter((m) => m.group.slot === 'suffix').length;
  const totalBaseCount = crafting.itemClasses.reduce((s, c) => s + c.bases.length, 0);

  return (
    <div className="flex flex-col gap-3">
      {/* Cascading Selection: Slot Group -> Class -> Base -> ilvl */}
      <section className="poe-card rounded-xl p-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="poe-serif text-sm font-bold text-[#E5C682]">1. Item Class & Base</h2>
          <span className="text-[10px] text-[#8E867A]">
            {crafting.itemClasses.length} classes • {totalBaseCount} bases
          </span>
        </div>

        {/* Slot Group Tabs (Weapons / Armour / Jewellery) */}
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {SLOT_GROUPS.map((sg) => {
            const active = sg.id === slotGroup;
            return (
              <button
                key={sg.id}
                type="button"
                onClick={() => {
                  setSlotGroup(sg.id);
                  const first = crafting.itemClasses.find((c) => c.slotGroup === sg.id);
                  if (first) {
                    setSelectedClassId(first.id);
                    setSelectedBaseId(first.bases[0]?.id ?? '');
                    setBaseSearch('');
                    setSelectedTargets(new Set());
                  }
                }}
                className={`min-h-[34px] rounded-lg border px-2 text-[11px] font-semibold transition ${
                  active
                    ? 'border-[#C8A45D] bg-[#C8A45D] text-[#0B0B0D]'
                    : 'border-[#2A2622] bg-[#0E0E12] text-[#9E9587]'
                }`}
              >
                {sg.label}
              </button>
            );
          })}
        </div>

        {/* Horizontal Item Class Chips with PoE 2 Icons */}
        <div className="mt-2.5 flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          {classesInSlot.map((cls) => {
            const active = cls.id === activeClass.id;
            return (
              <button
                key={cls.id}
                type="button"
                onClick={() => {
                  setSelectedClassId(cls.id);
                  setSelectedBaseId(cls.bases[0]?.id ?? '');
                  setBaseSearch('');
                  setSelectedTargets(new Set());
                }}
                className={`flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border pl-1.5 pr-3 text-xs font-semibold transition active:scale-95 ${
                  active
                    ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                    : 'border-[#2A2622] bg-[#101014] text-[#9E9587]'
                }`}
              >
                <GameItemIcon src={cls.iconUrl} alt={cls.en} category="base" size="xs" />
                <span>{cls.en}</span>
                <span className="text-[10px] opacity-65">({cls.bases.length})</span>
              </button>
            );
          })}
        </div>

        {/* Base Search + Specific Base Selector */}
        <div className="mt-2.5 flex flex-col gap-1.5">
          {activeClass.bases.length > 12 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#C8A45D]" />
              <input
                type="search"
                value={baseSearch}
                onChange={(e) => setBaseSearch(e.target.value)}
                placeholder={`Filter ${activeClass.bases.length} ${activeClass.en} bases...`}
                className="h-9 w-full rounded-lg border border-[#2A2622] bg-[#0B0B0D] pl-8 pr-3 text-xs text-[#E8E2D5] placeholder:text-[#736B60] focus:border-[#C8A45D] focus:outline-none"
              />
            </div>
          )}

          <select
            id="crafting-base-select"
            aria-label="Select Base Item"
            value={activeBase?.id ?? ''}
            onChange={(e) => {
              setSelectedBaseId(e.target.value);
              setSelectedTargets(new Set());
            }}
            className="h-11 w-full rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-3 text-sm font-medium text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
          >
            {filteredBases.map((base) => {
              const loc = getBaseLocalized(base.id, base.pt, base.en);
              return (
                <option key={base.id} value={base.id}>
                  {base.en}
                  {loc ? ` (${loc})` : ''} • Lvl {base.dropLevel}
                </option>
              );
            })}
          </select>
        </div>

        {/* Base Implicit, Icon & Requirements */}
        {activeBase && (
          <div className="mt-2.5 flex items-center gap-2.5 rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 p-2.5 text-xs">
            <GameItemIcon src={activeBase.iconUrl} alt={activeBase.en} category="base" size="md" />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-[#8888FF]">
                {activeBase.implicitEn ?? 'No fixed implicit'}
              </div>
              {getBaseLocalized(activeBase.id, activeBase.pt, activeBase.en) && (
                <div className="text-[11px] text-[#CFC7B8]">
                  In-game ({gameLang}):{' '}
                  {getBaseLocalized(activeBase.id, activeBase.pt, activeBase.en)}
                </div>
              )}
              {activeBase.requirements && (
                <div className="mt-0.5 text-[11px] text-[#9E9587]">
                  Req:
                  {activeBase.requirements.level ? ` Lvl ${activeBase.requirements.level}` : ''}
                  {activeBase.requirements.str ? ` • ${activeBase.requirements.str} Str` : ''}
                  {activeBase.requirements.dex ? ` • ${activeBase.requirements.dex} Dex` : ''}
                  {activeBase.requirements.int ? ` • ${activeBase.requirements.int} Int` : ''}
                </div>
              )}
            </div>
            <a
              href={buildOfficialPoE2TradeUrl({
                leagueName,
                itemNameEn: activeBase.en,
                baseTypeEn: activeBase.en,
              })}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#C8A45D]/40 bg-[#C8A45D]/10 px-2 py-1.5 text-[10px] font-semibold text-[#E5C682]"
            >
              <ExternalLink className="h-3 w-3" />
              Trade
            </a>
          </div>
        )}

        {/* Item Level Slider (1 to 84+) */}
        <div className="mt-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#D6CFC2]">Item Level (ilvl)</span>
            <span className="rounded bg-[#C8A45D]/20 px-2 py-0.5 font-mono text-xs font-bold text-[#E5C682]">
              ilvl {ilvl >= 84 ? '84+' : ilvl}
            </span>
          </div>
          <input
            type="range"
            min={1}
            max={84}
            value={ilvl}
            onChange={(e) => setIlvl(Number(e.target.value))}
            className="poe-slider mt-2 h-2 w-full cursor-pointer"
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
                    : 'border-[#2A2622] bg-[#101014] text-[#9E9587]'
                }`}
              >
                {preset === 84 ? '84+' : preset}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Real-Time Odds Calculator + Omen / Essence Simulator */}
      <section className="poe-tooltip-frame rounded-xl p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Dices className="h-4 w-4 text-[#C8A45D]" />
            <h2 className="poe-serif text-sm font-bold text-[#E5C682]">Odds Calculator</h2>
          </div>
          {selectedTargets.size > 0 && (
            <button
              type="button"
              onClick={() => {
                setSelectedTargets(new Set());
                setSpecialModifierId(null);
              }}
              className="inline-flex items-center gap-1 text-[11px] text-[#9E9587] hover:text-[#E5C682]"
            >
              <RotateCcw className="h-3 w-3" />
              Clear ({selectedTargets.size})
            </button>
          )}
        </div>

        <div className="mt-2.5 grid grid-cols-3 gap-2">
          <div className="rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 p-2 text-center">
            <div className="text-[10px] text-[#9E9587]">Est. Chance</div>
            <div className="mt-0.5 text-base font-bold text-[#E5C682]">
              {odds.probabilityPercent > 0 ? `${odds.probabilityPercent}%` : '—'}
            </div>
          </div>
          <div className="rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 p-2 text-center">
            <div className="text-[10px] text-[#9E9587]">Avg Attempts</div>
            <div className="mt-0.5 text-base font-bold text-[#E8E2D5]">
              {odds.averageAttempts ? `~${odds.averageAttempts}` : '—'}
            </div>
          </div>
          <div className="rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 p-2 text-center">
            <div className="text-[10px] text-[#9E9587]">Target / Pool</div>
            <div className="mt-0.5 font-mono text-[11px] font-semibold text-[#AA9E82]">
              {odds.targetWeight}/{odds.totalPoolWeight}
            </div>
          </div>
        </div>

        {/* Omen & Essence Simulator */}
        <div className="mt-3">
          <div className="flex items-center gap-1 text-[11px] text-[#9E9587]">
            <Sparkles className="h-3 w-3 text-[#C8A45D]" />
            Simulate Omen or Greater Essence:
          </div>
          <div className="mt-1.5 flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            <button
              type="button"
              onClick={() => setSpecialModifierId(null)}
              className={`min-h-[34px] shrink-0 rounded-full border px-3 text-[11px] font-medium ${
                specialModifierId === null
                  ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                  : 'border-[#2A2622] bg-[#101014] text-[#9E9587]'
              }`}
            >
              Normal Pool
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
                      : 'border-[#2A2622] bg-[#101014] text-[#B9B1A3]'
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

      {/* Horizontal Tag Filter Chips */}
      <div className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
        {crafting.availableTags.map((tag) => {
          const active = selectedTags.includes(tag);
          return (
            <button
              key={tag}
              type="button"
              onClick={() => toggleTag(tag)}
              className={`min-h-[34px] shrink-0 rounded-full border px-3 text-xs font-medium transition ${
                active
                  ? 'border-[#C8A45D] bg-[#C8A45D] font-bold text-[#0B0B0D]'
                  : 'border-[#2A2622] bg-[#141418] text-[#B9B1A3]'
              }`}
            >
              {tag}
            </button>
          );
        })}
      </div>

      {/* Prefix / Suffix Tabs */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setActiveSlot('prefix')}
          className={`min-h-[44px] rounded-xl border text-xs font-bold transition ${
            activeSlot === 'prefix'
              ? 'border-[#8888FF]/70 bg-[#8888FF]/15 text-[#B4B4FF]'
              : 'border-[#2A2622] bg-[#141418] text-[#9E9587]'
          }`}
        >
          Prefixes ({prefixCount})
        </button>
        <button
          type="button"
          onClick={() => setActiveSlot('suffix')}
          className={`min-h-[44px] rounded-xl border text-xs font-bold transition ${
            activeSlot === 'suffix'
              ? 'border-[#C8A45D]/70 bg-[#C8A45D]/15 text-[#E5C682]'
              : 'border-[#2A2622] bg-[#141418] text-[#9E9587]'
          }`}
        >
          Suffixes ({suffixCount})
        </button>
      </div>

      {/* Expandable Mod Groups */}
      <div className="flex flex-col gap-2">
        {visibleMods.length === 0 ? (
          <div className="poe-card rounded-xl p-5 text-center text-xs text-[#9E9587]">
            No modifiers available for this base, ilvl, and tag filter combination.
          </div>
        ) : (
          visibleMods.map(({ group, availableTiers, totalGroupWeight }) => {
            const isExpanded = Boolean(expandedGroups[group.id]);
            const isGroupChecked = selectedTargets.has(`group:${group.id}`);
            const checkedTiersCount = availableTiers.filter((t) =>
              selectedTargets.has(`tier:${group.id}:${t.tier}`)
            ).length;

            return (
              <div key={group.id} className="poe-card overflow-hidden rounded-xl">
                <div className="flex items-center gap-2 p-3">
                  <button
                    type="button"
                    onClick={() => toggleGroupTarget(group.id)}
                    aria-label={`Select ${group.labelEn} as target`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#2A2622] bg-[#0B0B0D] text-[#C8A45D] active:scale-95"
                  >
                    {isGroupChecked ? (
                      <CheckSquare className="h-5 w-5 text-[#E5C682]" />
                    ) : (
                      <Square className="h-5 w-5 text-[#6D655A]" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedGroups((prev) => ({ ...prev, [group.id]: !prev[group.id] }))
                    }
                    className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#E8E2D5]">{group.labelEn}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#9E9587]">
                        <span>{availableTiers.length} tiers</span>
                        <span>•</span>
                        <span>Weight: {totalGroupWeight}</span>
                        {checkedTiersCount > 0 && !isGroupChecked && (
                          <span className="rounded bg-[#C8A45D]/20 px-1.5 text-[#E5C682]">
                            {checkedTiersCount} tier(s) targeted
                          </span>
                        )}
                        {group.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-[#1E1D22] px-1.5 py-0.5 text-[10px] text-[#AA9E82]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>
                    {isExpanded ? (
                      <ChevronUp className="h-5 w-5 shrink-0 text-[#9E9587]" />
                    ) : (
                      <ChevronDown className="h-5 w-5 shrink-0 text-[#9E9587]" />
                    )}
                  </button>
                </div>

                {isExpanded && (
                  <div className="border-t border-[#2A2622] bg-[#0E0E12] px-3 py-2">
                    <div className="flex flex-col divide-y divide-[#23201D]">
                      {availableTiers.map((tier) => {
                        const tierSelected =
                          isGroupChecked ||
                          selectedTargets.has(`tier:${group.id}:${tier.tier}`);
                        return (
                          <button
                            key={tier.tier}
                            type="button"
                            onClick={() => toggleTierTarget(group.id, tier.tier)}
                            className="flex items-center justify-between gap-2 py-2.5 text-left active:opacity-80"
                          >
                            <div className="flex min-w-0 items-start gap-2">
                              {tierSelected ? (
                                <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-[#E5C682]" />
                              ) : (
                                <Square className="mt-0.5 h-4 w-4 shrink-0 text-[#5C554C]" />
                              )}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="rounded bg-[#C8A45D]/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#E5C682]">
                                    T{tier.tier}
                                  </span>
                                  <span className="truncate text-xs font-semibold text-[#D6CFC2]">
                                    {tier.nameEn}
                                  </span>
                                </div>
                                <div className="mt-0.5 text-xs text-[#8888FF]">{tier.statEn}</div>
                              </div>
                            </div>
                            <div className="shrink-0 text-right font-mono text-[11px] text-[#9E9587]">
                              <div>ilvl {tier.minIlvl}+</div>
                              <div className="text-[#AA9E82]">W: {tier.weight}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
