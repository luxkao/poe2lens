import {
  BellRing,
  Calculator,
  Coins,
  ExternalLink,
  Plus,
  Search,
  Star,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { GameItemIcon } from '../../components/GameItemIcon';
import { Sparkline } from '../../components/Sparkline';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import type {
  CraftingDataset,
  EconomyCategory,
  EconomyItem,
  GameLanguageCode,
  LeagueEconomyData,
  WatchlistItem,
} from '../../types/poe2';
import {
  ECONOMY_CATEGORY_LABELS_EN,
  formatExalted,
  formatPriceSmart,
  getRarityColorClass,
} from '../../utils/formatters';
import { ProfitCraftPanel } from '../profit/ProfitCraftPanel';
import type {
  LeagueProfitPricesDataset,
  ProfitBlueprint,
} from '../profit/types';

type MarketSubTab = 'prices' | 'watchlist' | 'profit';

interface MarketTabProps {
  economy: LeagueEconomyData | null;
  crafting: CraftingDataset | null;
  leagueName: string;
  patch: string;
  gameLang: GameLanguageCode;
  localizedNames: Record<string, string>;
  watchlist: WatchlistItem[];
  highlightedItemId?: string | null;
  initialProfitBlueprintId?: string;
  initialProfitNonce?: number;
  profitBlueprints: ProfitBlueprint[];
  customProfitBlueprints: ProfitBlueprint[];
  profitPrices: LeagueProfitPricesDataset | null;
  profitPriceOverrides: Record<string, number>;
  profitBaseOverrides: Record<string, number>;
  onToggleWatchlist: (item: EconomyItem) => void;
  onRemoveWatchlistItem: (itemId: string) => void;
  onUpdateWatchlistTarget: (
    itemId: string,
    targetPriceExalted?: number,
    targetDirection?: 'below' | 'above'
  ) => void;
  onAddToPlanner: (item: EconomyItem) => void;
  onSetProfitPriceOverride: (blueprintId: string, priceExalted: number | null) => void;
  onSetProfitBaseOverride: (blueprintId: string, baseCostExalted: number | null) => void;
  onSaveCustomBlueprint: (blueprint: ProfitBlueprint) => void;
  onDeleteCustomBlueprint: (blueprintId: string) => void;
  onOpenInCrafting: (itemClassId?: string, baseId?: string, minIlvl?: number) => void;
  onOpenCurrencyCalc?: () => void;
}

const MARKET_CATEGORIES: Array<{ id: EconomyCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'currency', label: 'Currency' },
  { id: 'omen', label: 'Omens' },
  { id: 'rune', label: 'Runes' },
  { id: 'unique', label: 'Uniques' },
  { id: 'uncut_gem', label: 'Uncut Gems' },
];

const FEATURED_CURRENCY_IDS = [
  'curr-divine-orb',
  'curr-chaos-orb',
  'curr-perfect-jewellers-orb',
  'omen-whittling',
];

export function MarketTab({
  economy,
  crafting,
  leagueName,
  patch,
  gameLang,
  localizedNames,
  watchlist,
  highlightedItemId,
  initialProfitBlueprintId,
  initialProfitNonce = 0,
  profitBlueprints,
  customProfitBlueprints,
  profitPrices,
  profitPriceOverrides,
  profitBaseOverrides,
  onToggleWatchlist,
  onRemoveWatchlistItem,
  onUpdateWatchlistTarget,
  onAddToPlanner,
  onSetProfitPriceOverride,
  onSetProfitBaseOverride,
  onSaveCustomBlueprint,
  onDeleteCustomBlueprint,
  onOpenInCrafting,
  onOpenCurrencyCalc,
}: MarketTabProps) {
  const [subTab, setSubTab] = useState<MarketSubTab>('prices');
  const [profitMounted, setProfitMounted] = useState(false);
  const [category, setCategory] = useState<EconomyCategory | 'all'>('all');
  const [filterText, setFilterText] = useState('');
  const deferredFilterText = useDeferredValue(filterText);
  const [editingTargetId, setEditingTargetId] = useState<string | null>(null);
  const [targetDraft, setTargetDraft] = useState('');
  const [targetDirDraft, setTargetDirDraft] = useState<'below' | 'above'>('below');
  const lastProfitNonceRef = useRef<number>(0);

  useEffect(() => {
    if (subTab === 'profit' && !profitMounted) {
      setProfitMounted(true);
    }
  }, [subTab, profitMounted]);

  useEffect(() => {
    if (initialProfitNonce > 0 && initialProfitNonce !== lastProfitNonceRef.current) {
      lastProfitNonceRef.current = initialProfitNonce;
      setProfitMounted(true);
      setSubTab('profit');
    }
  }, [initialProfitNonce]);

  useEffect(() => {
    if (!highlightedItemId) return;
    setSubTab('prices');
    setCategory('all');
    setFilterText('');
    const raf = window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-market-item-id="${CSS.escape(highlightedItemId)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [highlightedItemId]);

  const itemsById = useMemo(() => {
    const map = new Map<string, EconomyItem>();
    for (const item of economy?.items ?? []) {
      map.set(item.id, item);
    }
    return map;
  }, [economy]);

  const featuredCards = useMemo(() => {
    return FEATURED_CURRENCY_IDS.map((id) => itemsById.get(id)).filter(
      (item): item is EconomyItem => Boolean(item)
    );
  }, [itemsById]);

  const getLocalizedSubtitle = (
    dictionaryId: string | undefined,
    ptFallback: string,
    enName: string
  ): string | null => {
    if (gameLang === 'en') return null;
    const loc =
      (dictionaryId ? localizedNames[dictionaryId] : undefined) ??
      (gameLang === 'pt-BR' ? ptFallback : undefined);
    if (!loc || loc.toLowerCase() === enName.toLowerCase()) return null;
    return loc;
  };

  const filteredItems = useMemo(() => {
    if (!economy) return [];
    const q = deferredFilterText.trim().toLowerCase();
    return economy.items.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      const loc =
        (item.dictionaryId ? localizedNames[item.dictionaryId] : undefined) ??
        (gameLang === 'pt-BR' ? item.pt : item.en);
      return item.en.toLowerCase().includes(q) || loc.toLowerCase().includes(q);
    });
  }, [economy, category, deferredFilterText, localizedNames, gameLang]);

  const watchlistIds = useMemo(() => new Set(watchlist.map((w) => w.itemId)), [watchlist]);

  if (!economy) {
    return (
      <div className="poe-card rounded-xl p-6 text-center text-sm text-[#9E9587]">
        Loading {leagueName} economy...
      </div>
    );
  }

  const divineRate = economy.rates.divineInExalted;
  const divineIcon = itemsById.get('curr-divine-orb')?.iconUrl;
  const chaosIcon = itemsById.get('curr-chaos-orb')?.iconUrl;

  const commitTarget = (itemId: string) => {
    const parsed = Number(targetDraft.replace(',', '.'));
    if (targetDraft.trim() === '' || Number.isNaN(parsed) || parsed <= 0) {
      onUpdateWatchlistTarget(itemId, undefined, targetDirDraft);
    } else {
      onUpdateWatchlistTarget(itemId, parsed, targetDirDraft);
    }
    setEditingTargetId(null);
  };

  const subTabIndex = subTab === 'prices' ? 0 : subTab === 'watchlist' ? 1 : 2;

  return (
    <div className="flex flex-col gap-3.5">
      {/* Sub-navigation inside Market with smooth sliding gold pill */}
      <nav
        aria-label="Market sections"
        className="relative grid grid-cols-3 rounded-xl border border-[#2A2622] bg-[#111115] p-1"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-lg bg-[#C8A45D] shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
          style={{ transform: `translate3d(${subTabIndex * 100}%, 0, 0)` }}
        />

        <button
          type="button"
          onClick={() => setSubTab('prices')}
          className={`relative z-10 flex min-h-[38px] items-center justify-center gap-1 rounded-lg text-xs font-bold transition-colors duration-150 active:scale-95 ${
            subTab === 'prices' ? 'text-[#0B0B0D]' : 'text-[#9E9587] hover:text-[#E8E2D5]'
          }`}
        >
          <TrendingUp className="h-3.5 w-3.5" />
          Prices
        </button>

        <button
          type="button"
          onClick={() => setSubTab('watchlist')}
          className={`relative z-10 flex min-h-[38px] items-center justify-center gap-1 rounded-lg text-xs font-bold transition-colors duration-150 active:scale-95 ${
            subTab === 'watchlist' ? 'text-[#0B0B0D]' : 'text-[#9E9587] hover:text-[#E8E2D5]'
          }`}
        >
          <Star className="h-3.5 w-3.5" />
          Watchlist
          {watchlist.length > 0 && (
            <span
              className={`rounded-full px-1.5 text-[10px] transition-colors ${
                subTab === 'watchlist'
                  ? 'bg-[#0B0B0D]/20 text-[#0B0B0D]'
                  : 'bg-[#26231F] text-[#C8A45D]'
              }`}
            >
              {watchlist.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setSubTab('profit')}
          className={`relative z-10 flex min-h-[38px] items-center justify-center gap-1 rounded-lg text-xs font-bold transition-colors duration-150 active:scale-95 ${
            subTab === 'profit' ? 'text-[#0B0B0D]' : 'text-[#9E9587] hover:text-[#E8E2D5]'
          }`}
        >
          <Coins className="h-3.5 w-3.5" />
          Profit Craft
        </button>
      </nav>

      {/* Keep ProfitCraftPanel warm after first visit so switching sub-tabs is instant and preserves filters */}
      {profitMounted && (
        <div
          className={subTab === 'profit' ? 'poe-anim-tab' : 'hidden'}
          aria-hidden={subTab !== 'profit'}
        >
          <ProfitCraftPanel
            blueprints={profitBlueprints}
            customBlueprints={customProfitBlueprints}
            profitPrices={profitPrices}
            priceOverrides={profitPriceOverrides}
            baseOverrides={profitBaseOverrides}
            economy={economy}
            crafting={crafting}
            leagueName={leagueName}
            patch={patch}
            gameLang={gameLang}
            initialBlueprintId={initialProfitBlueprintId}
            initialBlueprintNonce={initialProfitNonce}
            onSetPriceOverride={onSetProfitPriceOverride}
            onSetBaseOverride={onSetProfitBaseOverride}
            onSaveCustomBlueprint={onSaveCustomBlueprint}
            onDeleteCustomBlueprint={onDeleteCustomBlueprint}
            onOpenInCrafting={onOpenInCrafting}
          />
        </div>
      )}

      {/* Quick Currency Exchange Overview (kept mounted to avoid tearing down 100+ cards/SVGs) */}
      <section
        className={
          subTab === 'prices'
            ? 'poe-tooltip-frame poe-anim-tab rounded-xl p-3'
            : 'hidden'
        }
        aria-hidden={subTab !== 'prices'}
      >
        <div className="flex items-center justify-between gap-2 text-[11px] text-[#9E9587]">
          <span className="truncate font-semibold text-[#E5C682]">
            Exchange Rates • {economy.league}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {onOpenCurrencyCalc && (
              <button
                type="button"
                onClick={onOpenCurrencyCalc}
                className="inline-flex items-center gap-1 rounded-md border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-2 py-0.5 text-[10px] font-bold text-[#E5C682] active:scale-95"
              >
                <Calculator className="h-3 w-3" />
                Split
              </button>
            )}
            <span className="hidden sm:inline">{economy.source}</span>
          </div>
        </div>

        <div className="mt-2 grid grid-cols-3 gap-2">
          <div className="flex flex-col items-center rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 px-2 py-2 text-center">
            <div className="flex items-center gap-1 text-[10px] text-[#AA9E82]">
              <GameItemIcon src={divineIcon} alt="Divine Orb" category="currency" size="xs" />
              <span>1 Div</span>
            </div>
            <div className="mt-1 text-sm font-bold text-[#E5C682]">
              {formatExalted(economy.rates.divineInExalted)}
            </div>
          </div>
          <div className="flex flex-col items-center rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 px-2 py-2 text-center">
            <div className="flex items-center gap-1 text-[10px] text-[#AA9E82]">
              <GameItemIcon src={divineIcon} alt="Divine Orb" category="currency" size="xs" />
              <span>1 Div</span>
            </div>
            <div className="mt-1 text-sm font-bold text-[#E8E2D5]">
              {economy.rates.divineInChaos.toFixed(1)} Chaos
            </div>
          </div>
          <div className="flex flex-col items-center rounded-lg border border-[#2A2622] bg-[#0B0B0D]/80 px-2 py-2 text-center">
            <div className="flex items-center gap-1 text-[10px] text-[#AA9E82]">
              <GameItemIcon src={chaosIcon} alt="Chaos Orb" category="currency" size="xs" />
              <span>1 Chaos</span>
            </div>
            <div className="mt-1 text-sm font-bold text-[#E8E2D5]">
              {formatExalted(1 / Math.max(0.001, economy.rates.exaltedInChaos))}
            </div>
          </div>
        </div>

        {/* Featured Currencies & Omens with Official Icons + 7d Sparklines */}
        <div className="mt-2.5 grid grid-cols-2 gap-2">
          {featuredCards.map((item) => {
            const up = item.change7d >= 0;
            const smart = formatPriceSmart(item.priceExalted, divineRate);
            return (
              <div
                key={item.id}
                className="flex flex-col justify-between rounded-lg border border-[#2A2622] bg-[#141418] p-2.5"
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <GameItemIcon
                      src={item.iconUrl}
                      alt={item.en}
                      category={item.category}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[#E8E2D5]">{item.en}</div>
                      <span
                        className={`inline-flex items-center text-[10px] font-bold ${
                          up ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {up ? (
                          <TrendingUp className="mr-0.5 h-3 w-3" />
                        ) : (
                          <TrendingDown className="mr-0.5 h-3 w-3" />
                        )}
                        {up ? '+' : ''}
                        {item.change7d.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex items-end justify-between gap-1">
                  <div>
                    <div className="text-sm font-bold text-[#E5C682]">
                      {item.id === 'curr-divine-orb'
                        ? formatExalted(item.priceExalted)
                        : smart.primary}
                    </div>
                    <div className="text-[10px] text-[#9E9587]">
                      {item.id === 'curr-divine-orb' ? '1.00 Div' : smart.secondary}
                    </div>
                  </div>
                  <Sparkline data={item.sparkline7d} positive={up} width={60} height={22} />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Personal Watchlist with Target Price Alert */}
      {subTab === 'watchlist' && (
        <section key="market-watchlist" className="poe-card poe-anim-tab rounded-xl p-3.5">
        <div className="flex items-center justify-between">
          <h2 className="poe-serif flex items-center gap-1.5 text-sm font-bold text-[#E5C682]">
            <Star className="h-4 w-4 fill-[#C8A45D] text-[#C8A45D]" />
            Watchlist ({watchlist.length})
          </h2>
          <span className="text-[10px] text-[#8E867A]">Tap target to edit</span>
        </div>

        {watchlist.length === 0 ? (
          <p className="mt-2 text-xs text-[#9E9587]">
            Pin Uniques, Omens, or Currencies below to track 7-day trends and target prices.
          </p>
        ) : (
          <div className="mt-2.5 flex flex-col gap-2">
            {watchlist.map((watch) => {
              const live = itemsById.get(watch.itemId);
              const priceEx = live?.priceExalted ?? 0;
              const smart = formatPriceSmart(priceEx, divineRate);
              const dir = watch.targetDirection ?? 'below';
              const targetReached =
                typeof watch.targetPriceExalted === 'number' &&
                priceEx > 0 &&
                (dir === 'above'
                  ? priceEx >= watch.targetPriceExalted
                  : priceEx <= watch.targetPriceExalted);
              const isEditing = editingTargetId === watch.itemId;
              const subtitle = getLocalizedSubtitle(live?.dictionaryId, watch.pt, watch.en);

              return (
                <div
                  key={watch.itemId}
                  className={`rounded-lg border p-2.5 ${
                    targetReached
                      ? 'border-emerald-500/60 bg-emerald-500/10'
                      : 'border-[#2A2622] bg-[#0E0E12]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <GameItemIcon
                        src={live?.iconUrl ?? watch.iconUrl}
                        alt={watch.en}
                        category={watch.category}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`truncate text-sm font-bold ${getRarityColorClass(
                              undefined,
                              watch.category
                            )}`}
                          >
                            {watch.en}
                          </span>
                          {targetReached && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                              <BellRing className="h-3 w-3" />
                              Target Hit
                            </span>
                          )}
                        </div>
                        {subtitle && (
                          <div className="truncate text-[11px] text-[#9E9587]">{subtitle}</div>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {live && (
                        <Sparkline
                          data={live.sparkline7d}
                          positive={live.change7d >= 0}
                          width={50}
                          height={20}
                        />
                      )}
                      <div className="text-right">
                        <div className="text-xs font-bold text-[#E5C682]">{smart.primary}</div>
                        <div className="text-[10px] text-[#9E9587]">{smart.secondary}</div>
                      </div>
                    </div>
                  </div>

                  {/* Target Price Bar + Trade / Planner / Delete */}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#23201D] pt-2">
                    {isEditing ? (
                      <div className="flex flex-1 flex-wrap items-center gap-1.5">
                        <div className="flex h-8 rounded-md border border-[#2A2622] bg-[#0B0B0D] p-0.5 text-[10px] font-bold">
                          <button
                            type="button"
                            onClick={() => setTargetDirDraft('below')}
                            className={`rounded px-1.5 ${
                              targetDirDraft === 'below'
                                ? 'bg-emerald-500/25 text-emerald-200'
                                : 'text-[#8E867A]'
                            }`}
                          >
                            ≤ Buy
                          </button>
                          <button
                            type="button"
                            onClick={() => setTargetDirDraft('above')}
                            className={`rounded px-1.5 ${
                              targetDirDraft === 'above'
                                ? 'bg-amber-500/25 text-amber-200'
                                : 'text-[#8E867A]'
                            }`}
                          >
                            ≥ Sell
                          </button>
                        </div>
                        <input
                          type="number"
                          inputMode="decimal"
                          value={targetDraft}
                          onChange={(e) => setTargetDraft(e.target.value)}
                          placeholder="Exalted"
                          className="h-8 w-24 rounded-md border border-[#C8A45D] bg-[#0B0B0D] px-2 text-xs text-[#E8E2D5] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => commitTarget(watch.itemId)}
                          className="h-8 rounded-md bg-[#C8A45D] px-2.5 text-[11px] font-bold text-[#0B0B0D]"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTargetId(watch.itemId);
                          setTargetDirDraft(watch.targetDirection ?? 'below');
                          setTargetDraft(
                            watch.targetPriceExalted ? String(watch.targetPriceExalted) : ''
                          );
                        }}
                        className="text-[11px] text-[#C8A45D] underline decoration-dotted underline-offset-2"
                      >
                        {watch.targetPriceExalted
                          ? `${dir === 'above' ? 'Sell alert: ≥' : 'Buy alert: ≤'} ${formatExalted(
                              watch.targetPriceExalted
                            )}`
                          : '+ Set price alert (Ex)'}
                      </button>
                    )}

                    <div className="flex items-center gap-1.5">
                      {live && (
                        <button
                          type="button"
                          onClick={() => onAddToPlanner(live)}
                          className="inline-flex h-7 items-center gap-0.5 rounded-md border border-[#2A2622] bg-[#141418] px-2 text-[10px] font-semibold text-[#D6CFC2] active:scale-95"
                        >
                          <Plus className="h-3 w-3 text-[#C8A45D]" />
                          Plan
                        </button>
                      )}
                      <a
                        href={buildOfficialPoE2TradeUrl({
                          leagueName,
                          itemNameEn: watch.en,
                          baseTypeEn: live?.baseTypeEn,
                          isUnique: watch.category === 'unique',
                        })}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-7 items-center gap-0.5 rounded-md border border-[#C8A45D]/40 bg-[#C8A45D]/12 px-2 text-[10px] font-semibold text-[#E5C682] active:scale-95"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Trade
                      </a>
                      <button
                        type="button"
                        onClick={() => onRemoveWatchlistItem(watch.itemId)}
                        aria-label={`Remove ${watch.en} from Watchlist`}
                        className="flex h-7 w-7 items-center justify-center rounded-md text-[#8E867A] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      )}

      {/* Full Live PoE 2 Market List (kept warm across sub-tab switches) */}
      <section
        className={subTab === 'prices' ? 'flex flex-col gap-2 poe-anim-tab' : 'hidden'}
        aria-hidden={subTab !== 'prices'}
      >
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#C8A45D]" />
          <input
            type="text"
            inputMode="search"
            enterKeyHint="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter market prices..."
            className="h-11 w-full rounded-xl border border-[#2A2622] bg-[#141418] pl-9 pr-3 text-sm text-[#E8E2D5] placeholder:text-[#736B60] focus:border-[#C8A45D] focus:outline-none"
          />
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {MARKET_CATEGORIES.map((cat) => {
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`min-h-[34px] shrink-0 rounded-full border px-3 text-xs font-medium ${
                  active
                    ? 'border-[#C8A45D] bg-[#C8A45D] font-bold text-[#0B0B0D]'
                    : 'border-[#2A2622] bg-[#141418] text-[#B9B1A3]'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2">
          {filteredItems.map((item) => {
            const smart = formatPriceSmart(item.priceExalted, divineRate);
            const inWatchlist = watchlistIds.has(item.id);
            const isHighlighted = highlightedItemId === item.id;
            const up = item.change7d >= 0;
            const subtitle = getLocalizedSubtitle(item.dictionaryId, item.pt, item.en);

            return (
              <div
                key={item.id}
                data-market-item-id={item.id}
                className={`poe-card poe-list-item rounded-xl p-3 transition ${
                  isHighlighted ? 'ring-2 ring-[#C8A45D]' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <GameItemIcon
                      src={item.iconUrl}
                      alt={item.en}
                      category={item.category}
                      size="md"
                    />
                    <div className="min-w-0">
                      <span className="text-[10px] uppercase text-[#8E867A]">
                        {ECONOMY_CATEGORY_LABELS_EN[item.category]}
                      </span>
                      <div
                        className={`truncate text-sm font-bold ${getRarityColorClass(
                          undefined,
                          item.category
                        )}`}
                      >
                        {item.en}
                      </div>
                      {subtitle && (
                        <div className="truncate text-[11px] text-[#A8A092]">{subtitle}</div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <Sparkline data={item.sparkline7d} positive={up} width={54} height={22} />
                    <div className="text-right">
                      <div className="text-sm font-bold text-[#E5C682]">{smart.primary}</div>
                      <div
                        className={`text-[10px] font-semibold ${
                          up ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {up ? '+' : ''}
                        {item.change7d.toFixed(1)}% • {smart.secondary}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 flex items-center justify-end gap-1.5 border-t border-[#23201D] pt-2">
                  <button
                    type="button"
                    onClick={() => onToggleWatchlist(item)}
                    className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold active:scale-95 ${
                      inWatchlist
                        ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                        : 'border-[#2A2622] bg-[#101014] text-[#D6CFC2]'
                    }`}
                  >
                    <Star className={`h-3.5 w-3.5 ${inWatchlist ? 'fill-[#C8A45D]' : ''}`} />
                    {inWatchlist ? 'Pinned' : 'Watchlist'}
                  </button>

                  <button
                    type="button"
                    onClick={() => onAddToPlanner(item)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#2A2622] bg-[#101014] px-2.5 text-[11px] font-semibold text-[#D6CFC2] active:scale-95"
                  >
                    <Plus className="h-3.5 w-3.5 text-[#C8A45D]" />
                    Planner
                  </button>

                  <a
                    href={buildOfficialPoE2TradeUrl({
                      leagueName,
                      itemNameEn: item.en,
                      baseTypeEn: item.baseTypeEn,
                      isUnique: item.category === 'unique',
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-2.5 text-[11px] font-semibold text-[#E5C682] active:scale-95"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Trade
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
