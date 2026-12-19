import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Crown,
  Dices,
  ExternalLink,
  Hammer,
  Info,
  Search,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { BottomSheet } from '../../components/BottomSheet';
import { GameItemIcon } from '../../components/GameItemIcon';
import type { BilingualFuzzyMatcher } from '../../services/search/fuzzyMatcher';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import {
  GAME_LANGUAGES,
  type DictionaryCategory,
  type DictionaryDataset,
  type DictionaryEntry,
  type EconomyItem,
  type GameLanguageCode,
  type LeagueEconomyData,
} from '../../types/poe2';
import {
  CATEGORY_LABELS_EN,
  formatPriceSmart,
  getRarityBorderClass,
  getRarityColorClass,
} from '../../utils/formatters';

interface GlossaryTabProps {
  matcher: BilingualFuzzyMatcher | null;
  dictionary: DictionaryDataset | null;
  localizedNames: Record<string, string>;
  economy: LeagueEconomyData | null;
  leagueName: string;
  gameLang: GameLanguageCode;
  onOpenInCrafting: (itemClassId?: string, baseId?: string) => void;
  onJumpToMarketItem: (economyItemId: string) => void;
}

const FILTER_CHIPS: Array<{ id: DictionaryCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'unique', label: 'Uniques' },
  { id: 'currency', label: 'Currency / Omens' },
  { id: 'skill_gem', label: 'Skill Gems' },
  { id: 'support_gem', label: 'Supports' },
  { id: 'base', label: 'Bases' },
  { id: 'keystone', label: 'Keystones' },
  { id: 'notable', label: 'Notables' },
];

export function GlossaryTab({
  matcher,
  dictionary,
  localizedNames,
  economy,
  leagueName,
  gameLang,
  onOpenInCrafting,
  onJumpToMarketItem,
}: GlossaryTabProps) {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [category, setCategory] = useState<DictionaryCategory | 'all'>('all');
  // Mini navigation stack inside the Item Detail Sheet (e.g. Unique -> Base -> Another Unique)
  const [detailStack, setDetailStack] = useState<DictionaryEntry[]>([]);
  const [detailDir, setDetailDir] = useState<'none' | 'forward' | 'back'>('none');

  const economyMap = useMemo(() => {
    const map = new Map<string, EconomyItem>();
    if (!economy) return map;
    for (const item of economy.items) {
      if (item.dictionaryId) map.set(item.dictionaryId, item);
      map.set(item.en.toLowerCase(), item);
    }
    return map;
  }, [economy]);

  // Bidirectional Base <-> Unique indexes for instant Orb of Chance lookup
  const { baseEntryByEn, uniquesByBaseEn } = useMemo(() => {
    const baseMap = new Map<string, DictionaryEntry>();
    const uniqueMap = new Map<
      string,
      { chanceable: DictionaryEntry[]; dropOnly: DictionaryEntry[] }
    >();

    for (const e of dictionary?.entries ?? []) {
      if (e.category === 'base') {
        const k = e.en.toLowerCase();
        if (!baseMap.has(k)) baseMap.set(k, e);
      } else if (e.category === 'unique' && e.baseTypeEn) {
        const bk = e.baseTypeEn.toLowerCase();
        let bucket = uniqueMap.get(bk);
        if (!bucket) {
          bucket = { chanceable: [], dropOnly: [] };
          uniqueMap.set(bk, bucket);
        }
        if (e.chanceable === false) {
          bucket.dropOnly.push(e);
        } else {
          bucket.chanceable.push(e);
        }
      }
    }

    // Sort Uniques per base: highest priced in live economy first, then alphabetical
    const priceOf = (u: DictionaryEntry) =>
      economyMap.get(u.id)?.priceExalted ?? economyMap.get(u.en.toLowerCase())?.priceExalted ?? -1;
    for (const bucket of uniqueMap.values()) {
      bucket.chanceable.sort((a, b) => priceOf(b) - priceOf(a) || a.en.localeCompare(b.en));
      bucket.dropOnly.sort((a, b) => priceOf(b) - priceOf(a) || a.en.localeCompare(b.en));
    }

    return { baseEntryByEn: baseMap, uniquesByBaseEn: uniqueMap };
  }, [dictionary, economyMap]);

  const results = useMemo(() => {
    if (!matcher) return [];
    return matcher.search(deferredQuery, { category, limit: 45 });
  }, [matcher, deferredQuery, category]);

  const divineRate = economy?.rates.divineInExalted ?? 300;
  const langLabel =
    GAME_LANGUAGES.find((l) => l.code === gameLang)?.shortLabel ?? gameLang;

  const getLocalized = (entry: DictionaryEntry): string | null => {
    if (gameLang === 'en') return null;
    const loc =
      localizedNames[entry.id] ?? (gameLang === 'pt-BR' ? entry.pt : null);
    if (!loc || loc.toLowerCase() === entry.en.toLowerCase()) return null;
    return loc;
  };

  const openItemDetail = (entry: DictionaryEntry) => {
    setDetailDir('none');
    setDetailStack([entry]);
  };

  const pushItemDetail = (entry: DictionaryEntry) => {
    setDetailDir('forward');
    setDetailStack((prev) => [...prev, entry]);
  };

  const popItemDetail = () => {
    setDetailDir('back');
    setDetailStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : []));
  };

  const closeItemDetail = () => {
    setDetailStack([]);
  };

  const activeDetail = detailStack.length > 0 ? detailStack[detailStack.length - 1] : null;
  const activeDetailEcon = activeDetail
    ? economyMap.get(activeDetail.id) ?? economyMap.get(activeDetail.en.toLowerCase()) ?? null
    : null;
  const activeDetailPrice = activeDetailEcon
    ? formatPriceSmart(activeDetailEcon.priceExalted, divineRate)
    : null;
  const activeDetailLoc = activeDetail ? getLocalized(activeDetail) : null;
  const activeDetailBaseEntry =
    activeDetail?.category === 'unique' && activeDetail.baseTypeEn
      ? baseEntryByEn.get(activeDetail.baseTypeEn.toLowerCase()) ?? null
      : null;
  const activeDetailBaseUniques =
    activeDetail?.category === 'base'
      ? uniquesByBaseEn.get(activeDetail.en.toLowerCase()) ?? null
      : null;

  return (
    <div className="flex flex-col gap-3">
      {/* Global Multi-Language ↔ English Search Bar (single custom X clear button) */}
      <div className="poe-card rounded-xl p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[#C8A45D]" />
          <input
            type="text"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              gameLang === 'en'
                ? 'Search Uniques, Gems, Currencies, Bases, Keystones...'
                : `Search in ${langLabel} or English (e.g. Ingenuity, Divine, Spark)...`
            }
            aria-label="Search PoE 2 multilingual glossary"
            className="h-12 w-full rounded-xl border border-[#2A2622] bg-[#0B0B0D] pl-11 pr-11 text-sm text-[#E8E2D5] placeholder:text-[#736B60] focus:border-[#C8A45D] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[#9E9587] hover:text-[#E5C682] active:scale-90"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Category Filter Pills */}
        <div className="mt-2.5 flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {FILTER_CHIPS.map((chip) => {
            const active = category === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setCategory(chip.id)}
                className={`min-h-[34px] shrink-0 rounded-full border px-3 text-xs font-medium transition ${
                  active
                    ? 'border-[#C8A45D] bg-[#C8A45D] font-bold text-[#0B0B0D]'
                    : 'border-[#2A2622] bg-[#101014] text-[#B9B1A3]'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Results Count + Active Translation Direction */}
      <div className="flex items-center justify-between px-1 text-[11px] text-[#9E9587]">
        <span>
          {results.length} {results.length === 1 ? 'result' : 'results'}
        </span>
        <span className="inline-flex items-center gap-1 text-[#C8A45D]">
          <ArrowLeftRight className="h-3 w-3" />
          {gameLang === 'en' ? 'English Index' : `${langLabel} ↔ EN`}
        </span>
      </div>

      {/* Compact Cards with Real Descriptions, Chance Badges & Tap-for-Details */}
      <div className="flex flex-col gap-2">
        {results.length === 0 ? (
          <div className="poe-card rounded-xl p-6 text-center text-xs text-[#9E9587]">
            No PoE 2 entries found for &ldquo;{query}&rdquo;. Try another term in {langLabel} or English.
          </div>
        ) : (
          results.map(({ entry, localizedName }) => {
            const econ =
              economyMap.get(entry.id) ?? economyMap.get(entry.en.toLowerCase()) ?? null;
            const price = econ ? formatPriceSmart(econ.priceExalted, divineRate) : null;
            const tradeUrl = buildOfficialPoE2TradeUrl({
              leagueName,
              itemNameEn: entry.en,
              baseTypeEn: entry.baseTypeEn,
              isUnique: entry.category === 'unique',
            });
            const showLocalized =
              gameLang !== 'en' && localizedName.toLowerCase() !== entry.en.toLowerCase();
            const baseUniques =
              entry.category === 'base'
                ? uniquesByBaseEn.get(entry.en.toLowerCase()) ?? null
                : null;
            const chanceableCount = baseUniques?.chanceable.length ?? 0;
            const totalBaseUniques =
              (baseUniques?.chanceable.length ?? 0) + (baseUniques?.dropOnly.length ?? 0);

            return (
              <article
                key={entry.id}
                onClick={() => openItemDetail(entry)}
                className={`poe-card poe-list-item poe-press cursor-pointer rounded-xl border-l-2 p-3 hover:border-[#C8A45D]/45 ${getRarityBorderClass(
                  entry.rarity,
                  entry.category
                )}`}
              >
                <div className="flex items-start gap-2.5">
                  <GameItemIcon
                    src={econ?.iconUrl ?? entry.iconUrl}
                    alt={entry.en}
                    rarity={entry.rarity}
                    category={entry.category}
                    size="md"
                  />

                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-[#1F1D23] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#C8A45D]">
                            {CATEGORY_LABELS_EN[entry.category]}
                          </span>
                          {entry.baseTypeEn && (
                            <span className="truncate text-[10px] text-[#8E867A]">
                              {entry.baseTypeEn}
                            </span>
                          )}
                          {entry.category === 'unique' && entry.chanceable === true && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                              <Dices className="h-2.5 w-2.5" />
                              Chanceable
                            </span>
                          )}
                          {entry.category === 'unique' && entry.chanceable === false && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
                              <Crown className="h-2.5 w-2.5" />
                              Drop Only
                            </span>
                          )}
                        </div>
                        <h3
                          className={`poe-serif mt-0.5 truncate text-base font-bold leading-snug ${getRarityColorClass(
                            entry.rarity,
                            entry.category
                          )}`}
                        >
                          {entry.en}
                        </h3>
                        {showLocalized && (
                          <div className="truncate text-xs font-medium text-[#DFD8CB]">
                            ↔ {localizedName}
                          </div>
                        )}
                      </div>

                      {econ && price ? (
                        <div className="shrink-0 text-right">
                          <div className="text-sm font-bold text-[#E5C682]">{price.primary}</div>
                          <div className="text-[10px] text-[#9E9587]">{price.secondary}</div>
                        </div>
                      ) : (
                        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[#686055]" />
                      )}
                    </div>

                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#A8A092]">
                      {entry.descriptionEn}
                    </p>

                    {/* Contextual Shortcuts */}
                    <div
                      className="mt-2 flex flex-wrap gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => openItemDetail(entry)}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#2A2622] bg-[#16151B] px-2.5 text-[11px] font-semibold text-[#D6CFC2] active:scale-95"
                      >
                        <Info className="h-3.5 w-3.5 text-[#C8A45D]" />
                        Details
                      </button>

                      {entry.category === 'base' && totalBaseUniques > 0 && (
                        <button
                          type="button"
                          onClick={() => openItemDetail(entry)}
                          className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold active:scale-95 ${
                            chanceableCount > 0
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                              : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                          }`}
                        >
                          <Dices className="h-3.5 w-3.5" />
                          {chanceableCount > 0
                            ? `${chanceableCount} Chance`
                            : `${totalBaseUniques} Unique${totalBaseUniques > 1 ? 's' : ''}`}
                        </button>
                      )}

                      {econ && (
                        <button
                          type="button"
                          onClick={() => onJumpToMarketItem(econ.id)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-2.5 text-[11px] font-semibold text-[#E5C682] active:scale-95"
                        >
                          <TrendingUp className="h-3.5 w-3.5" />
                          Market
                        </button>
                      )}
                      {entry.category === 'base' && entry.itemClass && (
                        <button
                          type="button"
                          onClick={() => onOpenInCrafting(entry.itemClass, entry.id)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-2.5 text-[11px] font-semibold text-[#E5C682] active:scale-95"
                        >
                          <Hammer className="h-3.5 w-3.5" />
                          Forge
                        </button>
                      )}
                      {(entry.category === 'unique' ||
                        entry.category === 'base' ||
                        entry.category === 'currency') && (
                        <a
                          href={tradeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#2A2622] bg-[#101014] px-2.5 text-[11px] font-medium text-[#D6CFC2] active:scale-95"
                        >
                          <ExternalLink className="h-3.5 w-3.5 text-[#C8A45D]" />
                          Trade
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>

      {/* ================================================================= */}
      {/* ITEM DETAIL BOTTOM SHEET (Descriptions, Drop Sources, Orb of Chance) */}
      {/* ================================================================= */}
      <BottomSheet
        open={Boolean(activeDetail)}
        onClose={closeItemDetail}
        maxHeightClass="max-h-[86dvh]"
        header={
          activeDetail && (
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-start gap-2.5">
                {detailStack.length > 1 && (
                  <button
                    type="button"
                    onClick={popItemDetail}
                    aria-label="Back to previous item"
                    className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D] text-[#E5C682] active:scale-90"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                )}
                <GameItemIcon
                  src={activeDetailEcon?.iconUrl ?? activeDetail.iconUrl}
                  alt={activeDetail.en}
                  rarity={activeDetail.rarity}
                  category={activeDetail.category}
                  size="lg"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-[#1F1D23] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#C8A45D]">
                      {CATEGORY_LABELS_EN[activeDetail.category]}
                    </span>
                    {activeDetail.baseTypeEn && (
                      <span className="truncate text-[10px] text-[#9E9587]">
                        {activeDetail.baseTypeEn}
                      </span>
                    )}
                    {typeof activeDetail.dropLevel === 'number' && (
                      <span className="rounded bg-[#1A191F] px-1.5 py-0.5 font-mono text-[9px] text-[#B9B1A3]">
                        Lvl {activeDetail.dropLevel}
                      </span>
                    )}
                  </div>
                  <h3
                    className={`poe-serif mt-0.5 text-base font-bold leading-snug ${getRarityColorClass(
                      activeDetail.rarity,
                      activeDetail.category
                    )}`}
                  >
                    {activeDetail.en}
                  </h3>
                  {activeDetailLoc && (
                    <div className="text-xs font-medium text-[#DFD8CB]">
                      ↔ {activeDetailLoc}
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={closeItemDetail}
                aria-label="Close item details"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D] text-[#9E9587]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )
        }
      >
        {activeDetail && (
          <div
            key={`${activeDetail.id}-${detailStack.length}`}
            className={`mt-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pr-0.5 pb-1 ${
              detailDir === 'forward'
                ? 'poe-anim-forward'
                : detailDir === 'back'
                ? 'poe-anim-back'
                : ''
            }`}
          >
            {/* Live Price Strip (when tracked in economy) */}
            {activeDetailEcon && activeDetailPrice && (
              <div className="flex shrink-0 items-center justify-between rounded-xl border border-[#C8A45D]/35 bg-[#C8A45D]/10 px-3 py-2">
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-[#B9A782]">
                    Est. Market Price ({leagueName})
                  </div>
                  <div className="text-sm font-bold text-[#F3DFAF]">
                    {activeDetailPrice.primary}{' '}
                    <span className="text-xs font-normal text-[#CFC3AA]">
                      ({activeDetailPrice.secondary})
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    closeItemDetail();
                    onJumpToMarketItem(activeDetailEcon.id);
                  }}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#C8A45D]/50 bg-[#0B0B0D]/80 px-2.5 text-[11px] font-semibold text-[#E5C682] active:scale-95"
                >
                  <TrendingUp className="h-3.5 w-3.5" />
                  Market
                </button>
              </div>
            )}

            {/* Description & Explicit Modifiers */}
            <div className="shrink-0 rounded-xl border border-[#2A2622] bg-[#0B0B0D]/90 p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-[#C8A45D]">
                <Sparkles className="h-3 w-3" />
                Item Overview &amp; Effects
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#E2DCD0]">
                {activeDetail.descriptionEn}
              </p>

              {activeDetail.implicitEn && (
                <div className="mt-2 rounded-lg border border-[#5D7CE8]/35 bg-[#121936]/80 px-2.5 py-1.5 text-xs font-medium text-[#B8C7FF]">
                  Implicit: {activeDetail.implicitEn}
                </div>
              )}

              {activeDetail.statsEn && activeDetail.statsEn.length > 0 && (
                <div className="mt-2.5 flex flex-col gap-1 border-t border-[#23201C] pt-2">
                  {activeDetail.statsEn.map((line, i) => (
                    <div
                      key={`${i}-${line}`}
                      className="text-xs leading-snug text-[#9EB2FF]"
                    >
                      {line}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* UNIQUE VIEW: Acquisition / Drop Source + Orb of Chance Base Link */}
            {activeDetail.category === 'unique' && (
              <div className="shrink-0 flex flex-col gap-2">
                <div
                  className={`rounded-xl border p-3 ${
                    activeDetail.chanceable === true
                      ? 'border-emerald-500/40 bg-emerald-500/10'
                      : 'border-amber-500/40 bg-amber-500/10'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold">
                    {activeDetail.chanceable === true ? (
                      <>
                        <Dices className="h-4 w-4 text-emerald-300" />
                        <span className="text-emerald-200">
                          Obtainable via Orb of Chance
                        </span>
                      </>
                    ) : (
                      <>
                        <Crown className="h-4 w-4 text-amber-300" />
                        <span className="text-amber-200">
                          Drop-Restricted — Cannot be Chanced
                        </span>
                      </>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[#E5DFD2]">
                    {activeDetail.acquisitionEn ??
                      (activeDetail.chanceable === true && activeDetail.baseTypeEn
                        ? `World Drop • Use Orb of Chance on a Normal ${activeDetail.baseTypeEn}.`
                        : 'Check boss/league drop restrictions before spending Orbs of Chance.')}
                  </p>
                </div>

                {/* Required Base Item Card (clickable to jump to Base Item + all its Chance targets!) */}
                {activeDetail.baseTypeEn && (
                  <div className="rounded-xl border border-[#2A2622] bg-[#111116] p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-[#9E9587]">
                      {activeDetail.chanceable === true
                        ? 'Normal Base for Orb of Chance'
                        : 'Underlying Base Item'}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={!activeDetailBaseEntry}
                        onClick={() =>
                          activeDetailBaseEntry && pushItemDetail(activeDetailBaseEntry)
                        }
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
                      >
                        <GameItemIcon
                          src={activeDetailBaseEntry?.iconUrl}
                          alt={activeDetail.baseTypeEn}
                          category="base"
                          rarity="normal"
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-bold text-[#F3E5C8]">
                            {activeDetail.baseTypeEn}
                          </div>
                          {activeDetailBaseEntry && getLocalized(activeDetailBaseEntry) && (
                            <div className="truncate text-[10px] text-[#B9B1A3]">
                              ↔ {getLocalized(activeDetailBaseEntry)}
                            </div>
                          )}
                          {activeDetailBaseEntry && (
                            <div className="text-[10px] text-[#C8A45D]">
                              Tap to see all Uniques on this base →
                            </div>
                          )}
                        </div>
                      </button>

                      {activeDetail.chanceable === true && (
                        <a
                          href={buildOfficialPoE2TradeUrl({
                            leagueName,
                            itemNameEn: activeDetail.baseTypeEn,
                            baseTypeEn: activeDetail.baseTypeEn,
                            rarity: 'normal',
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 text-[11px] font-semibold text-emerald-200 active:scale-95"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Normal Base
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* BASE ITEM VIEW: Bidirectional Orb of Chance Unique Outcomes */}
            {activeDetail.category === 'base' && (
              <div className="shrink-0 flex flex-col gap-2">
                {activeDetailBaseUniques &&
                (activeDetailBaseUniques.chanceable.length > 0 ||
                  activeDetailBaseUniques.dropOnly.length > 0) ? (
                  <>
                    {activeDetailBaseUniques.chanceable.length > 0 && (
                      <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/8 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-xs font-bold text-emerald-200">
                            <Dices className="h-4 w-4 text-emerald-300" />
                            Orb of Chance Outcomes ({activeDetailBaseUniques.chanceable.length})
                          </span>
                          <span className="text-[10px] text-emerald-300/80">
                            Use on Normal base
                          </span>
                        </div>
                        <div className="mt-2 flex flex-col gap-1.5">
                          {activeDetailBaseUniques.chanceable.map((u) => {
                            const uEcon =
                              economyMap.get(u.id) ?? economyMap.get(u.en.toLowerCase()) ?? null;
                            const uPrice = uEcon
                              ? formatPriceSmart(uEcon.priceExalted, divineRate)
                              : null;
                            const uLoc = getLocalized(u);
                            return (
                              <button
                                key={u.id}
                                type="button"
                                onClick={() => pushItemDetail(u)}
                                className="flex items-center gap-2.5 rounded-xl border border-[#2A2622] bg-[#0B0B0D]/90 p-2 text-left transition hover:border-emerald-500/45 active:scale-[0.99]"
                              >
                                <GameItemIcon
                                  src={uEcon?.iconUrl ?? u.iconUrl}
                                  alt={u.en}
                                  rarity="unique"
                                  category="unique"
                                  size="sm"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-xs font-bold text-[#AF6025]">
                                    {u.en}
                                  </div>
                                  {uLoc && (
                                    <div className="truncate text-[10px] text-[#CFC7B8]">
                                      ↔ {uLoc}
                                    </div>
                                  )}
                                  <div className="truncate text-[10px] text-[#8E867A]">
                                    {u.descriptionEn}
                                  </div>
                                </div>
                                {uPrice ? (
                                  <div className="shrink-0 text-right font-mono text-[11px] font-bold text-[#E5C682]">
                                    {uPrice.primary}
                                  </div>
                                ) : (
                                  <ChevronRight className="h-4 w-4 shrink-0 text-[#6F675C]" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {activeDetailBaseUniques.dropOnly.length > 0 && (
                      <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 p-3">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-amber-200">
                          <Crown className="h-3.5 w-3.5 text-amber-300" />
                          Drop-Only Uniques on this Base ({activeDetailBaseUniques.dropOnly.length})
                        </div>
                        <p className="mt-0.5 text-[10px] text-amber-200/75">
                          Cannot be rolled with Orb of Chance — do not waste Chance Orbs hunting these.
                        </p>
                        <div className="mt-2 flex flex-col gap-1.5">
                          {activeDetailBaseUniques.dropOnly.map((u) => {
                            const uEcon =
                              economyMap.get(u.id) ?? economyMap.get(u.en.toLowerCase()) ?? null;
                            const uPrice = uEcon
                              ? formatPriceSmart(uEcon.priceExalted, divineRate)
                              : null;
                            return (
                              <button
                                key={u.id}
                                type="button"
                                onClick={() => pushItemDetail(u)}
                                className="flex items-center gap-2.5 rounded-xl border border-[#2A2622] bg-[#0B0B0D]/80 p-2 text-left transition hover:border-amber-500/40 active:scale-[0.99]"
                              >
                                <GameItemIcon
                                  src={uEcon?.iconUrl ?? u.iconUrl}
                                  alt={u.en}
                                  rarity="unique"
                                  category="unique"
                                  size="sm"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-xs font-bold text-[#AF6025]">
                                    {u.en}
                                  </div>
                                  <div className="truncate text-[10px] text-amber-200/80">
                                    {u.acquisitionEn ?? 'Boss / League Drop Only'}
                                  </div>
                                </div>
                                {uPrice ? (
                                  <div className="shrink-0 text-right font-mono text-[11px] font-bold text-[#E5C682]">
                                    {uPrice.primary}
                                  </div>
                                ) : (
                                  <ChevronRight className="h-4 w-4 shrink-0 text-[#6F675C]" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="rounded-xl border border-[#24211D] bg-[#0E0E13] px-3 py-2.5 text-[11px] text-[#8E867A]">
                    No known Uniques share the <strong className="text-[#CFC7B8]">{activeDetail.en}</strong> base type in Patch 1.0.0.
                  </div>
                )}
              </div>
            )}

            {/* Bottom Action Buttons */}
            <div className="flex shrink-0 flex-wrap gap-2 pt-1">
              {activeDetail.category === 'base' && activeDetail.itemClass && (
                <button
                  type="button"
                  onClick={() => {
                    const clsId = activeDetail.itemClass;
                    const baseId = activeDetail.id;
                    closeItemDetail();
                    onOpenInCrafting(clsId, baseId);
                  }}
                  className="flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#C8A45D]/60 bg-[#C8A45D]/20 px-3 text-xs font-semibold text-[#E5C682] active:scale-95"
                >
                  <Hammer className="h-3.5 w-3.5" />
                  Open in Forge
                </button>
              )}

              {activeDetail.category === 'unique' && activeDetailBaseEntry?.itemClass && (
                <button
                  type="button"
                  onClick={() => {
                    const clsId = activeDetailBaseEntry.itemClass;
                    const baseId = activeDetailBaseEntry.id;
                    closeItemDetail();
                    onOpenInCrafting(clsId, baseId);
                  }}
                  className="flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#C8A45D]/50 bg-[#C8A45D]/15 px-3 text-xs font-semibold text-[#E5C682] active:scale-95"
                >
                  <Hammer className="h-3.5 w-3.5" />
                  Base in Forge
                </button>
              )}

              {(activeDetail.category === 'unique' ||
                activeDetail.category === 'base' ||
                activeDetail.category === 'currency') && (
                <a
                  href={buildOfficialPoE2TradeUrl({
                    leagueName,
                    itemNameEn: activeDetail.en,
                    baseTypeEn: activeDetail.baseTypeEn,
                    isUnique: activeDetail.category === 'unique',
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#C8A45D] px-3 text-xs font-bold text-[#0B0B0D] active:scale-95"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  PoE 2 Trade
                </a>
              )}
            </div>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
