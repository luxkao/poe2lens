import {
  CheckCircle2,
  Circle,
  ExternalLink,
  FolderPlus,
  Minus,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { GameItemIcon } from '../../components/GameItemIcon';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import type {
  BuildPlan,
  EconomyItem,
  GameLanguageCode,
  LeagueEconomyData,
  PlannerItem,
} from '../../types/poe2';
import {
  formatDivine,
  formatExalted,
  getRarityColorClass,
} from '../../utils/formatters';

interface PlannerTabProps {
  plans: BuildPlan[];
  activePlanId: string;
  economy: LeagueEconomyData | null;
  leagueName: string;
  gameLang: GameLanguageCode;
  localizedNames: Record<string, string>;
  onSelectPlan: (planId: string) => void;
  onCreatePlan: (name: string) => void;
  onDeletePlan: (planId: string) => void;
  onToggleItemObtained: (planId: string, itemId: string) => void;
  onUpdateItemQty: (planId: string, itemId: string, delta: number) => void;
  onRemoveItem: (planId: string, itemId: string) => void;
  onAddEconomyItem: (planId: string, item: EconomyItem) => void;
  onAddCustomItem: (
    planId: string,
    payload: { name: string; priceExalted: number; quantity: number; notes?: string }
  ) => void;
}

export function PlannerTab({
  plans,
  activePlanId,
  economy,
  leagueName,
  gameLang,
  localizedNames,
  onSelectPlan,
  onCreatePlan,
  onDeletePlan,
  onToggleItemObtained,
  onUpdateItemQty,
  onRemoveItem,
  onAddEconomyItem,
  onAddCustomItem,
}: PlannerTabProps) {
  const [newPlanName, setNewPlanName] = useState('');
  const [showNewPlanInput, setShowNewPlanInput] = useState(false);

  const [addMode, setAddMode] = useState<'database' | 'custom'>('database');
  const [dbQuery, setDbQuery] = useState('');
  const [customName, setCustomName] = useState('');
  const [customPrice, setCustomPrice] = useState('');
  const [customCurrency, setCustomCurrency] = useState<'div' | 'ex'>('div');
  const [customNotes, setCustomNotes] = useState('');

  const activePlan = useMemo(
    () => plans.find((p) => p.id === activePlanId) ?? plans[0] ?? null,
    [plans, activePlanId]
  );

  const economyMap = useMemo(() => {
    const map = new Map<string, EconomyItem>();
    for (const item of economy?.items ?? []) {
      map.set(item.id, item);
    }
    return map;
  }, [economy]);

  const divineRate = economy?.rates.divineInExalted ?? 300;

  const getUnitPriceExalted = (item: PlannerItem): number => {
    if (item.economyItemId) {
      const live = economyMap.get(item.economyItemId);
      if (live) return live.priceExalted;
    }
    return item.manualPriceExalted ?? 0;
  };

  const totals = useMemo(() => {
    if (!activePlan) {
      return { totalEx: 0, remainingEx: 0, obtainedCount: 0, totalCount: 0, pct: 0 };
    }
    let totalEx = 0;
    let remainingEx = 0;
    let obtainedCount = 0;

    for (const item of activePlan.items) {
      const unitEx = getUnitPriceExalted(item);
      const lineTotal = unitEx * item.quantity;
      totalEx += lineTotal;
      if (item.obtained) {
        obtainedCount += 1;
      } else {
        remainingEx += lineTotal;
      }
    }

    const pct =
      totalEx > 0
        ? Math.round(((totalEx - remainingEx) / totalEx) * 100)
        : activePlan.items.length > 0
        ? Math.round((obtainedCount / activePlan.items.length) * 100)
        : 0;

    return {
      totalEx,
      remainingEx,
      obtainedCount,
      totalCount: activePlan.items.length,
      pct,
    };
  }, [activePlan, economyMap]);

  const dbSuggestions = useMemo(() => {
    if (!economy) return [];
    const q = dbQuery.trim().toLowerCase();
    const list = q
      ? economy.items.filter((i) => {
          const loc =
            (i.dictionaryId ? localizedNames[i.dictionaryId] : undefined) ??
            (gameLang === 'pt-BR' ? i.pt : i.en);
          return i.en.toLowerCase().includes(q) || loc.toLowerCase().includes(q);
        })
      : economy.items.filter(
          (i) => i.category === 'unique' || i.category === 'omen' || i.priceExalted >= 20
        );
    return list.slice(0, 6);
  }, [economy, dbQuery, localizedNames, gameLang]);

  const handleCreatePlan = () => {
    const trimmed = newPlanName.trim();
    if (!trimmed) return;
    onCreatePlan(trimmed);
    setNewPlanName('');
    setShowNewPlanInput(false);
  };

  const handleCustomSubmit = () => {
    if (!activePlan) return;
    const trimmed = customName.trim();
    const rawVal = Number(customPrice.replace(',', '.'));
    if (!trimmed || Number.isNaN(rawVal) || rawVal < 0) return;
    const priceExalted = customCurrency === 'div' ? rawVal * divineRate : rawVal;
    onAddCustomItem(activePlan.id, {
      name: trimmed,
      priceExalted,
      quantity: 1,
      notes: customNotes.trim() || undefined,
    });
    setCustomName('');
    setCustomPrice('');
    setCustomNotes('');
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Build Upgrade Lists Selector */}
      <section className="poe-card rounded-xl p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-1 gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {plans.map((plan) => {
              const active = plan.id === activePlan?.id;
              return (
                <button
                  key={plan.id}
                  type="button"
                  onClick={() => onSelectPlan(plan.id)}
                  className={`min-h-[36px] shrink-0 rounded-lg border px-3 text-xs font-semibold ${
                    active
                      ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                      : 'border-[#2A2622] bg-[#101014] text-[#9E9587]'
                  }`}
                >
                  {plan.name}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setShowNewPlanInput((v) => !v)}
            aria-label="Create new upgrade list"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#C8A45D]/50 bg-[#C8A45D]/15 text-[#E5C682] active:scale-95"
          >
            <FolderPlus className="h-4 w-4" />
          </button>
        </div>

        {showNewPlanInput && (
          <div className="mt-2.5 flex gap-2">
            <input
              type="text"
              value={newPlanName}
              onChange={(e) => setNewPlanName(e.target.value)}
              placeholder="e.g. Spark Archmage Endgame..."
              className="h-10 flex-1 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-3 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
            />
            <button
              type="button"
              onClick={handleCreatePlan}
              className="h-10 rounded-lg bg-[#C8A45D] px-3 text-xs font-bold text-[#0B0B0D]"
            >
              Create
            </button>
          </div>
        )}
      </section>

      {/* Financial Progress Summary (gw2efficiency style) */}
      {activePlan && (
        <section className="poe-tooltip-frame rounded-xl p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="poe-serif text-base font-bold text-[#E5C682]">{activePlan.name}</h2>
              <p className="text-[11px] text-[#9E9587]">
                {totals.obtainedCount} of {totals.totalCount} goals obtained ({totals.pct}%)
              </p>
            </div>
            {plans.length > 1 && (
              <button
                type="button"
                onClick={() => onDeletePlan(activePlan.id)}
                aria-label="Delete list"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#2A2622] text-[#8E867A] hover:text-rose-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-[#0B0B0D]">
            <div
              className="h-full bg-gradient-to-r from-[#C8A45D] to-emerald-400 transition-all duration-300"
              style={{ width: `${totals.pct}%` }}
            />
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#9E9587]">
                Remaining Cost
              </div>
              <div className="mt-0.5 text-lg font-bold text-[#E5C682]">
                {formatDivine(totals.remainingEx / divineRate)}
              </div>
              <div className="text-[11px] text-[#AA9E82]">
                {formatExalted(totals.remainingEx)}
              </div>
            </div>

            <div className="rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#9E9587]">
                Total Build Cost
              </div>
              <div className="mt-0.5 text-lg font-bold text-[#E8E2D5]">
                {formatDivine(totals.totalEx / divineRate)}
              </div>
              <div className="text-[11px] text-[#9E9587]">{formatExalted(totals.totalEx)}</div>
            </div>
          </div>
        </section>
      )}

      {/* Goals Checklist with Official PoE 2 Icons */}
      {activePlan && (
        <section className="flex flex-col gap-2">
          {activePlan.items.length === 0 ? (
            <div className="poe-card rounded-xl p-5 text-center text-xs text-[#9E9587]">
              Empty list. Add PoE 2 market items or custom rare upgrades below.
            </div>
          ) : (
            activePlan.items.map((item) => {
              const live = item.economyItemId ? economyMap.get(item.economyItemId) : undefined;
              const unitEx = getUnitPriceExalted(item);
              const lineEx = unitEx * item.quantity;
              const lineDiv = lineEx / divineRate;
              const locName =
                gameLang !== 'en' && live?.dictionaryId
                  ? localizedNames[live.dictionaryId]
                  : gameLang === 'pt-BR'
                  ? item.pt
                  : undefined;
              const showLoc = locName && locName.toLowerCase() !== item.en.toLowerCase();

              return (
                <div
                  key={item.id}
                  className={`poe-card rounded-xl p-3 transition ${
                    item.obtained ? 'opacity-65' : ''
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <button
                      type="button"
                      onClick={() => onToggleItemObtained(activePlan.id, item.id)}
                      aria-label={`Mark ${item.en} as obtained`}
                      className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#C8A45D] active:scale-95"
                    >
                      {item.obtained ? (
                        <CheckCircle2 className="h-6 w-6 text-emerald-400" />
                      ) : (
                        <Circle className="h-6 w-6 text-[#6D655A]" />
                      )}
                    </button>

                    <GameItemIcon
                      src={live?.iconUrl ?? item.iconUrl}
                      alt={item.en}
                      category={item.category}
                      size="sm"
                      className="mt-0.5"
                    />

                    <div className="min-w-0 flex-1">
                      <div
                        className={`truncate text-sm font-bold leading-snug ${
                          item.obtained
                            ? 'line-through text-[#8E867A]'
                            : item.category === 'custom'
                            ? 'text-[#FFFF77]'
                            : getRarityColorClass(undefined, item.category)
                        }`}
                      >
                        {item.en}
                      </div>
                      {showLoc && (
                        <div className="truncate text-[11px] text-[#A8A092]">{locName}</div>
                      )}
                      {item.notes && (
                        <div className="mt-0.5 text-[11px] italic text-[#8E867A]">{item.notes}</div>
                      )}
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="text-sm font-bold text-[#E5C682]">
                        {lineDiv >= 1 ? formatDivine(lineDiv) : formatExalted(lineEx)}
                      </div>
                      <div className="text-[10px] text-[#9E9587]">
                        {lineDiv >= 1 ? formatExalted(lineEx) : formatDivine(lineDiv)}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between border-t border-[#23201D] pt-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onUpdateItemQty(activePlan.id, item.id, -1)}
                        disabled={item.quantity <= 1}
                        aria-label="Decrease quantity"
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-[#2A2622] bg-[#0B0B0D] text-[#D6CFC2] disabled:opacity-40"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="min-w-[26px] text-center font-mono text-xs font-bold text-[#E8E2D5]">
                        {item.quantity}x
                      </span>
                      <button
                        type="button"
                        onClick={() => onUpdateItemQty(activePlan.id, item.id, 1)}
                        aria-label="Increase quantity"
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-[#2A2622] bg-[#0B0B0D] text-[#D6CFC2]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center gap-3">
                      <a
                        href={buildOfficialPoE2TradeUrl({
                          leagueName,
                          itemNameEn: item.en,
                          baseTypeEn: live?.baseTypeEn,
                          isUnique: item.category === 'unique',
                        })}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-[#C8A45D]/40 bg-[#C8A45D]/12 px-2 py-1 text-[11px] font-semibold text-[#E5C682] active:scale-95"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Trade
                      </a>
                      <button
                        type="button"
                        onClick={() => onRemoveItem(activePlan.id, item.id)}
                        aria-label={`Remove ${item.en}`}
                        className="inline-flex items-center gap-1 text-[11px] text-[#8E867A] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </section>
      )}

      {/* Add New Goal (PoE 2 Auto-Priced DB or Custom Item) */}
      {activePlan && (
        <section className="poe-card rounded-xl p-3.5">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setAddMode('database')}
              className={`min-h-[38px] rounded-lg border text-xs font-semibold ${
                addMode === 'database'
                  ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                  : 'border-[#2A2622] bg-[#101014] text-[#9E9587]'
              }`}
            >
              + PoE 2 DB (Auto-Price)
            </button>
            <button
              type="button"
              onClick={() => setAddMode('custom')}
              className={`min-h-[38px] rounded-lg border text-xs font-semibold ${
                addMode === 'custom'
                  ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                  : 'border-[#2A2622] bg-[#101014] text-[#9E9587]'
              }`}
            >
              + Custom Rare / Manual
            </button>
          </div>

          {addMode === 'database' ? (
            <div className="mt-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#C8A45D]" />
                <input
                  type="text"
                  inputMode="search"
                  enterKeyHint="search"
                  value={dbQuery}
                  onChange={(e) => setDbQuery(e.target.value)}
                  placeholder="Search Unique, Omen, Jeweller's Orb..."
                  className="h-11 w-full rounded-lg border border-[#2A2622] bg-[#0B0B0D] pl-9 pr-3 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
                />
              </div>

              <div className="mt-2 flex flex-col gap-1.5">
                {dbSuggestions.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onAddEconomyItem(activePlan.id, item);
                      setDbQuery('');
                    }}
                    className="flex min-h-[46px] items-center justify-between gap-2 rounded-lg border border-[#2A2622] bg-[#101014] px-2.5 py-2 text-left active:scale-[0.99]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <GameItemIcon
                        src={item.iconUrl}
                        alt={item.en}
                        category={item.category}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[#E8E2D5]">
                          {item.en}
                        </div>
                        {gameLang !== 'en' && (() => {
                          const sub =
                            (item.dictionaryId ? localizedNames[item.dictionaryId] : undefined) ??
                            (gameLang === 'pt-BR' ? item.pt : undefined);
                          if (!sub || sub.toLowerCase() === item.en.toLowerCase()) return null;
                          return <div className="truncate text-[10px] text-[#8E867A]">{sub}</div>;
                        })()}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-xs font-bold text-[#E5C682]">
                        {item.priceDivine >= 1
                          ? formatDivine(item.priceDivine)
                          : formatExalted(item.priceExalted)}
                      </span>
                      <Plus className="h-4 w-4 text-[#C8A45D]" />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mt-3 flex flex-col gap-2">
              <input
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="e.g. Wand +5 Lightning + Cast Speed"
                className="h-11 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-3 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  inputMode="decimal"
                  value={customPrice}
                  onChange={(e) => setCustomPrice(e.target.value)}
                  placeholder="Estimated price"
                  className="h-11 flex-1 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-3 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
                />
                <select
                  value={customCurrency}
                  onChange={(e) => setCustomCurrency(e.target.value as 'div' | 'ex')}
                  aria-label="Manual price currency"
                  className="h-11 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-3 text-xs font-semibold text-[#E5C682] focus:border-[#C8A45D] focus:outline-none"
                >
                  <option value="div">Divine</option>
                  <option value="ex">Exalted</option>
                </select>
              </div>
              <input
                type="text"
                value={customNotes}
                onChange={(e) => setCustomNotes(e.target.value)}
                placeholder="Optional note (e.g. ilvl 82+, 2 sockets)"
                className="h-10 rounded-lg border border-[#2A2622] bg-[#0B0B0D] px-3 text-xs text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCustomSubmit}
                className="min-h-[44px] rounded-lg bg-[#C8A45D] text-xs font-bold text-[#0B0B0D] active:scale-95"
              >
                Add to Build Plan
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
