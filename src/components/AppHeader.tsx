import { Calculator, Download, Globe, RefreshCw, ShieldCheck, WifiOff } from 'lucide-react';
import {
  GAME_LANGUAGES,
  type GameLanguageCode,
  type LeagueInfo,
  type MetaData,
} from '../types/poe2';
import { formatRelativeTimeEn } from '../utils/formatters';

interface AppHeaderProps {
  meta: MetaData | null;
  selectedLeagueSlug: string;
  onSelectLeague: (slug: string) => void;
  gameLang: GameLanguageCode;
  onSelectGameLang: (lang: GameLanguageCode) => void;
  economyUpdatedAt?: string;
  isOfflineCache: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onOpenCurrencyCalc?: () => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
}

export function AppHeader({
  meta,
  selectedLeagueSlug,
  onSelectLeague,
  gameLang,
  onSelectGameLang,
  economyUpdatedAt,
  isOfflineCache,
  isRefreshing,
  onRefresh,
  onOpenCurrencyCalc,
  canInstallPwa,
  onInstallPwa,
}: AppHeaderProps) {
  const leagues: LeagueInfo[] = meta?.availableLeagues ?? [];
  const updatedText = economyUpdatedAt
    ? formatRelativeTimeEn(economyUpdatedAt)
    : meta?.economyUpdatedAt
    ? formatRelativeTimeEn(meta.economyUpdatedAt)
    : '...';

  return (
    <header className="sticky top-0 z-30 border-b border-[#2A2622] bg-[#0B0B0D]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-2xl flex-col gap-1.5 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#C8A45D]/50 bg-[#141418] text-xs font-bold text-[#C8A45D]">
              II
            </div>
            <div className="min-w-0">
              <h1 className="poe-serif truncate text-sm font-bold text-[#E5C682]">
                PoE 2 Companion
              </h1>
              <div className="flex items-center gap-1.5 text-[11px] text-[#9E9587]">
                <span className="inline-flex items-center gap-1 text-[#C8A45D]">
                  <ShieldCheck className="h-3 w-3" />
                  Patch {meta?.patch ?? '1.0.0'}
                </span>
                <span>•</span>
                <span className="truncate">Prices {updatedText}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isOfflineCache && (
              <span
                title="Serving cached offline data"
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-1 text-[10px] font-medium text-amber-300"
              >
                <WifiOff className="h-3 w-3" />
                Offline
              </span>
            )}
            {canInstallPwa && (
              <button
                type="button"
                onClick={onInstallPwa}
                className="inline-flex items-center gap-1 rounded-md border border-[#C8A45D]/50 bg-[#C8A45D]/15 px-2 py-1 text-[11px] font-semibold text-[#E5C682] active:scale-95"
              >
                <Download className="h-3.5 w-3.5" />
                Install
              </button>
            )}
            {onOpenCurrencyCalc && (
              <button
                type="button"
                onClick={onOpenCurrencyCalc}
                aria-label="Open Currency Split Calculator"
                title="Div / Ex / Chaos Split Calculator"
                className="flex h-8 w-8 items-center justify-center rounded-md border border-[#2A2622] bg-[#141418] text-[#C8A45D] active:scale-95"
              >
                <Calculator className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              aria-label="Refresh PoE 2 data"
              className="flex h-8 w-8 items-center justify-center rounded-md border border-[#2A2622] bg-[#141418] text-[#C8A45D] active:scale-95 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* League selector + Console Game Language selector */}
        <div className="flex items-center gap-2">
          {leagues.length > 0 && (
            <select
              aria-label="Select PoE 2 League"
              value={selectedLeagueSlug}
              onChange={(e) => onSelectLeague(e.target.value)}
              className="h-8 min-w-0 flex-1 rounded-md border border-[#2A2622] bg-[#141418] px-2 text-xs font-medium text-[#E8E2D5] focus:border-[#C8A45D] focus:outline-none"
            >
              {leagues.map((league) => (
                <option key={league.slug} value={league.slug}>
                  {league.name}
                  {league.isChallenge && !league.isHardcore ? ' (Current)' : ''}
                </option>
              ))}
            </select>
          )}

          <div className="flex shrink-0 items-center gap-1 rounded-md border border-[#2A2622] bg-[#141418] px-2">
            <Globe className="h-3.5 w-3.5 text-[#C8A45D]" />
            <select
              aria-label="Console Game Language"
              value={gameLang}
              onChange={(e) => onSelectGameLang(e.target.value as GameLanguageCode)}
              className="h-8 bg-transparent text-xs font-semibold text-[#E5C682] focus:outline-none"
            >
              {GAME_LANGUAGES.map((opt) => (
                <option key={opt.code} value={opt.code} className="bg-[#141418] text-[#E8E2D5]">
                  {opt.code === 'en' ? 'EN' : `${opt.shortLabel} → EN`}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </header>
  );
}
