import { ArrowLeftRight, ExternalLink, Hammer, Search, TrendingUp, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { GameItemIcon } from '../../components/GameItemIcon';
import type { BilingualFuzzyMatcher } from '../../services/search/fuzzyMatcher';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import {
  GAME_LANGUAGES,
  type DictionaryCategory,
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
  economy,
  leagueName,
  gameLang,
  onOpenInCrafting,
  onJumpToMarketItem,
}: GlossaryTabProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<DictionaryCategory | 'all'>('all');

  const economyMap = useMemo(() => {
    const map = new Map<string, EconomyItem>();
    if (!economy) return map;
    for (const item of economy.items) {
      if (item.dictionaryId) map.set(item.dictionaryId, item);
      map.set(item.en.toLowerCase(), item);
    }
    return map;
  }, [economy]);

  const results = useMemo(() => {
    if (!matcher) return [];
    return matcher.search(query, { category, limit: 45 });
  }, [matcher, query, category]);

  const divineRate = economy?.rates.divineInExalted ?? 300;
  const langLabel =
    GAME_LANGUAGES.find((l) => l.code === gameLang)?.shortLabel ?? gameLang;

  return (
    <div className="flex flex-col gap-3">
      {/* Global Multi-Language ↔ English Search Bar */}
      <div className="poe-card rounded-xl p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[#C8A45D]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              gameLang === 'en'
                ? 'Search Uniques, Gems, Currencies, Bases, Keystones...'
                : `Search in ${langLabel} or English (e.g. Ingenuity, Divine, Spark)...`
            }
            aria-label="Search PoE 2 multilingual glossary"
            className="h-12 w-full rounded-xl border border-[#2A2622] bg-[#0B0B0D] pl-11 pr-10 text-sm text-[#E8E2D5] placeholder:text-[#736B60] focus:border-[#C8A45D] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[#9E9587] hover:text-[#E5C682]"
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

      {/* Compact Cards with Official PoE 2 Icons */}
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

            return (
              <article
                key={entry.id}
                className={`poe-card rounded-xl border-l-2 p-3 ${getRarityBorderClass(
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

                      {econ && price && (
                        <div className="shrink-0 text-right">
                          <div className="text-sm font-bold text-[#E5C682]">{price.primary}</div>
                          <div className="text-[10px] text-[#9E9587]">{price.secondary}</div>
                        </div>
                      )}
                    </div>

                    <p className="mt-1 text-xs leading-relaxed text-[#A8A092]">
                      {entry.descriptionEn}
                    </p>

                    {/* Contextual Shortcuts */}
                    <div className="mt-2 flex flex-wrap gap-1.5">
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
                          Crafting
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
    </div>
  );
}
