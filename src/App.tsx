import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppHeader } from './components/AppHeader';
import { BottomNav } from './components/BottomNav';
import { CurrencySplitSheet } from './components/CurrencySplitSheet';
import { ScannerTab } from './features/scanner/ScannerTab';
import {
  loadCraftingData,
  loadDictionaryData,
  loadEconomyData,
  loadLocaleMap,
  loadMetaData,
  loadProfitBlueprints,
  loadProfitPrices,
} from './services/data/dataLoader';
import type {
  LeagueProfitPricesDataset,
  ProfitBlueprint,
} from './features/profit/types';
import { BilingualFuzzyMatcher } from './services/search/fuzzyMatcher';
import { localStore } from './services/storage/localStore';
import type {
  AppTab,
  BuildPlan,
  CraftingDataset,
  DictionaryDataset,
  EconomyCategory,
  EconomyItem,
  GameLanguageCode,
  LeagueEconomyData,
  MetaData,
  WatchlistItem,
} from './types/poe2';

// Code-split non-initial tabs to shrink cold-boot JS bundle; prefetched during idle time below.
const loadCraftingTab = () =>
  import('./features/crafting/CraftingTab').then((m) => ({ default: m.CraftingTab }));
const loadGlossaryTab = () =>
  import('./features/glossary/GlossaryTab').then((m) => ({ default: m.GlossaryTab }));
const loadMarketTab = () =>
  import('./features/market/MarketTab').then((m) => ({ default: m.MarketTab }));
const loadPlannerTab = () =>
  import('./features/planner/PlannerTab').then((m) => ({ default: m.PlannerTab }));

const CraftingTab = lazy(loadCraftingTab);
const GlossaryTab = lazy(loadGlossaryTab);
const MarketTab = lazy(loadMarketTab);
const PlannerTab = lazy(loadPlannerTab);

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function makeUniqueId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function blueprintListSignature(list: ProfitBlueprint[]): string {
  return list
    .map((b) => `${b.id}:${b.patch}:${b.baseItemEn}:${b.routes?.length ?? 0}:${b.steps.length}`)
    .join('|');
}

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('scanner');
  // Keep CraftingTab mounted warm after first visit so slotted mods & Forged item never reset on tab switch!
  const [craftingVisited, setCraftingVisited] = useState(false);

  // Static PoE 2 datasets (zero CORS + IndexedDB offline fallback)
  const [meta, setMeta] = useState<MetaData | null>(null);
  const [dictionary, setDictionary] = useState<DictionaryDataset | null>(null);
  const [crafting, setCrafting] = useState<CraftingDataset | null>(null);
  const [economy, setEconomy] = useState<LeagueEconomyData | null>(null);
  const [localizedNames, setLocalizedNames] = useState<Record<string, string>>({});
  const [profitBlueprints, setProfitBlueprints] = useState<ProfitBlueprint[]>([]);
  const [profitPrices, setProfitPrices] = useState<LeagueProfitPricesDataset | null>(null);

  const [selectedLeagueSlug, setSelectedLeagueSlug] = useState<string>(
    () => localStore.getSelectedLeague() ?? ''
  );
  const [gameLang, setGameLang] = useState<GameLanguageCode>(() =>
    localStore.getGameLanguage()
  );
  const gameLangRef = useRef<GameLanguageCode>(gameLang);
  gameLangRef.current = gameLang;

  const [isOfflineCache, setIsOfflineCache] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [currencyCalcOpen, setCurrencyCalcOpen] = useState(false);

  // User data persisted in localStorage
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>(() => localStore.getWatchlist());
  const [plans, setPlans] = useState<BuildPlan[]>(() => localStore.getBuildPlans());
  const [activePlanId, setActivePlanId] = useState<string>(
    () => localStore.getActivePlanId() ?? localStore.getBuildPlans()[0]?.id ?? ''
  );
  const [customProfitBlueprints, setCustomProfitBlueprints] = useState<ProfitBlueprint[]>(() =>
    localStore.getCustomProfitBlueprints()
  );
  const [profitPriceOverrides, setProfitPriceOverrides] = useState<Record<string, number>>(() =>
    localStore.getProfitPriceOverrides(localStore.getSelectedLeague() ?? '')
  );
  const [profitBaseOverrides, setProfitBaseOverrides] = useState<Record<string, number>>(() =>
    localStore.getProfitBaseOverrides(localStore.getSelectedLeague() ?? '')
  );

  // Cross-tab deep-links (monotonic nonces so one-shot prefills never re-fire or overwrite user edits!)
  const [craftingPrefill, setCraftingPrefill] = useState<{
    classId?: string;
    baseId?: string;
    ilvl?: number;
    nonce: number;
  }>({ nonce: 0 });
  const [glossaryTarget, setGlossaryTarget] = useState<{ entryId: string; nonce: number } | null>(
    null
  );
  const [profitTarget, setProfitTarget] = useState<{ blueprintId: string; nonce: number } | null>(
    null
  );
  const [highlightedMarketItemId, setHighlightedMarketItemId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const leagueReqIdRef = useRef<number>(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // PWA install prompt
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToastMessage(null), 2400);
    return () => window.clearTimeout(t);
  }, [toastMessage]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'crafting' && !craftingVisited) {
      setCraftingVisited(true);
    }
  }, [activeTab, craftingVisited]);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome === 'accepted') {
      setInstallPrompt(null);
      showToast('PoE 2 Companion installed!');
    }
  };

  const initialLangLoadedRef = useRef(false);

  // Prefetch lazy tab chunks during browser idle time so tab switching is instant
  useEffect(() => {
    const prefetchAll = () => {
      void loadCraftingTab();
      void loadGlossaryTab();
      void loadMarketTab();
      void loadPlannerTab();
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(prefetchAll, { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(prefetchAll, 500);
    return () => window.clearTimeout(timer);
  }, []);

  // Load base datasets (meta + dictionary + crafting + blueprints + current locale)
  const loadStaticDatasets = useCallback(async (forceRefresh = false) => {
    const activeLang = gameLangRef.current;
    setIsRefreshing(true);
    setLoadError(null);
    const markOffline = () => setIsOfflineCache(true);
    try {
      const [metaRes, dictRes, craftRes, profitBpRes, localeRes] = await Promise.all([
        loadMetaData({
          forceRefresh,
          onBackgroundUpdate: (fresh) => {
            setIsOfflineCache(false);
            setMeta((prev) =>
              prev?.economyUpdatedAt === fresh.economyUpdatedAt &&
              prev?.gamedataUpdatedAt === fresh.gamedataUpdatedAt
                ? prev
                : fresh
            );
          },
          onBackgroundError: markOffline,
        }),
        loadDictionaryData({
          forceRefresh,
          onBackgroundUpdate: (fresh) =>
            setDictionary((prev) => (prev?.updatedAt === fresh.updatedAt ? prev : fresh)),
          onBackgroundError: markOffline,
        }),
        loadCraftingData({
          forceRefresh,
          onBackgroundUpdate: (fresh) =>
            setCrafting((prev) => (prev?.updatedAt === fresh.updatedAt ? prev : fresh)),
          onBackgroundError: markOffline,
        }),
        loadProfitBlueprints({
          forceRefresh,
          onBackgroundUpdate: (fresh) =>
            setProfitBlueprints((prev) =>
              blueprintListSignature(prev) === blueprintListSignature(fresh) ? prev : fresh
            ),
          onBackgroundError: markOffline,
        }),
        loadLocaleMap(activeLang, { forceRefresh, onBackgroundError: markOffline }),
      ]);

      setMeta(metaRes.data);
      setDictionary(dictRes.data);
      setCrafting(craftRes.data);
      setProfitBlueprints(profitBpRes.data);
      if (gameLangRef.current === activeLang) {
        if (activeLang === 'en') {
          setLocalizedNames({});
        } else if (localeRes.data?.names) {
          setLocalizedNames(localeRes.data.names);
        }
      }
      initialLangLoadedRef.current = true;
      setIsOfflineCache(metaRes.fromCache || dictRes.fromCache || craftRes.fromCache);

      const savedLeague = localStore.getSelectedLeague();
      const validSaved = metaRes.data.availableLeagues.some((l) => l.slug === savedLeague);
      const targetLeague = validSaved && savedLeague ? savedLeague : metaRes.data.activeLeague;

      setSelectedLeagueSlug(targetLeague);
      localStore.setSelectedLeague(targetLeague);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? `Failed to load PoE 2 data: ${err.message}`
          : 'Unexpected error loading game data.'
      );
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadStaticDatasets(false);
  }, [loadStaticDatasets]);

  // Load compact locale map on-demand whenever Console Game Language changes after boot
  useEffect(() => {
    if (!initialLangLoadedRef.current) return;
    let cancelled = false;
    void (async () => {
      if (gameLang === 'en') {
        setLocalizedNames({});
        return;
      }
      const res = await loadLocaleMap(gameLang);
      if (!cancelled) {
        setLocalizedNames(res.data?.names ?? {});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [gameLang]);

  // Load economy & profit prices for selected league (with request-id race guard!)
  const loadSelectedLeagueEconomy = useCallback(async (slug: string, forceRefresh = false) => {
    if (!slug) return;
    const reqId = ++leagueReqIdRef.current;
    setIsRefreshing(true);
    try {
      const [res, profitPricesRes] = await Promise.all([
        loadEconomyData(slug, {
          forceRefresh,
          onBackgroundUpdate: (fresh) => {
            if (leagueReqIdRef.current !== reqId) return;
            setIsOfflineCache(false);
            setEconomy((prev) => (prev?.updatedAt === fresh.updatedAt ? prev : fresh));
          },
          onBackgroundError: () => {
            if (leagueReqIdRef.current === reqId) setIsOfflineCache(true);
          },
        }),
        loadProfitPrices(slug, {
          forceRefresh,
          onBackgroundUpdate: (fresh) => {
            if (leagueReqIdRef.current !== reqId) return;
            setProfitPrices((prev) => (prev?.updatedAt === fresh.updatedAt ? prev : fresh));
          },
        }),
      ]);
      if (leagueReqIdRef.current !== reqId) return;
      setEconomy(res.data);
      setProfitPrices(profitPricesRes.data);
      setProfitPriceOverrides(localStore.getProfitPriceOverrides(slug));
      setProfitBaseOverrides(localStore.getProfitBaseOverrides(slug));
      if (res.fromCache) setIsOfflineCache(true);
    } catch (err) {
      if (leagueReqIdRef.current !== reqId) return;
      setLoadError(
        err instanceof Error
          ? `Failed to load league economy: ${err.message}`
          : 'Error loading economy.'
      );
    } finally {
      if (leagueReqIdRef.current === reqId) {
        setIsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (selectedLeagueSlug) {
      void loadSelectedLeagueEconomy(selectedLeagueSlug, false);
    }
  }, [selectedLeagueSlug, loadSelectedLeagueEconomy]);

  const handleSelectLeague = (slug: string) => {
    setSelectedLeagueSlug(slug);
    localStore.setSelectedLeague(slug);
  };

  const handleSelectGameLang = (lang: GameLanguageCode) => {
    setGameLang(lang);
    localStore.setGameLanguage(lang);
    showToast(lang === 'en' ? 'Game language: English' : `Game language: ${lang} → EN`);
  };

  const handleRefreshAll = () => {
    void loadStaticDatasets(true);
    if (selectedLeagueSlug) {
      void loadSelectedLeagueEconomy(selectedLeagueSlug, true);
    }
    showToast('Refreshing PoE 2 data...');
  };

  const matcher = useMemo(() => {
    if (!dictionary) return null;
    return new BilingualFuzzyMatcher(dictionary.entries, localizedNames, gameLang);
  }, [dictionary, localizedNames, gameLang]);

  const activeLeagueName = useMemo(() => {
    const found = meta?.availableLeagues.find((l) => l.slug === selectedLeagueSlug);
    return found?.name ?? economy?.league ?? 'Standard';
  }, [meta, selectedLeagueSlug, economy]);

  // Watchlist handlers (including ID-based removal even if item left live economy snapshot!)
  const handleToggleWatchlist = useCallback(
    (item: EconomyItem) => {
      setWatchlist((prev) => {
        const exists = prev.some((w) => w.itemId === item.id);
        const next = exists
          ? prev.filter((w) => w.itemId !== item.id)
          : [
              {
                itemId: item.id,
                en: item.en,
                pt: item.pt,
                category: item.category,
                iconUrl: item.iconUrl,
                targetDirection: 'below' as const,
                addedAt: new Date().toISOString(),
              },
              ...prev,
            ];
        localStore.setWatchlist(next);
        showToast(exists ? `${item.en} removed from Watchlist` : `${item.en} pinned to Watchlist`);
        return next;
      });
    },
    [showToast]
  );

  const handleRemoveWatchlistItem = useCallback(
    (itemId: string) => {
      setWatchlist((prev) => {
        const removed = prev.find((w) => w.itemId === itemId);
        const next = prev.filter((w) => w.itemId !== itemId);
        localStore.setWatchlist(next);
        if (removed) showToast(`${removed.en} removed from Watchlist`);
        return next;
      });
    },
    [showToast]
  );

  const handleUpdateWatchlistTarget = useCallback(
    (itemId: string, targetPriceExalted?: number, targetDirection?: 'below' | 'above') => {
      setWatchlist((prev) => {
        const next = prev.map((w) =>
          w.itemId === itemId
            ? {
                ...w,
                targetPriceExalted,
                targetDirection: targetDirection ?? w.targetDirection ?? 'below',
              }
            : w
        );
        localStore.setWatchlist(next);
        return next;
      });
      showToast('Target alert updated');
    },
    [showToast]
  );

  // Triggered watchlist alerts count for BottomNav emerald badge indicator
  const triggeredAlertCount = useMemo(() => {
    if (!economy || watchlist.length === 0) return 0;
    const byId = new Map(economy.items.map((i) => [i.id, i.priceExalted]));
    let count = 0;
    for (const w of watchlist) {
      if (typeof w.targetPriceExalted !== 'number') continue;
      const livePrice = byId.get(w.itemId) ?? 0;
      if (livePrice <= 0) continue;
      const hit =
        w.targetDirection === 'above'
          ? livePrice >= w.targetPriceExalted
          : livePrice <= w.targetPriceExalted;
      if (hit) count++;
    }
    return count;
  }, [economy, watchlist]);

  // Planner handlers
  const persistPlans = (next: BuildPlan[]) => {
    setPlans(next);
    localStore.setBuildPlans(next);
  };

  const handleSelectPlan = (planId: string) => {
    setActivePlanId(planId);
    localStore.setActivePlanId(planId);
  };

  const handleCreatePlan = (name: string) => {
    const id = makeUniqueId('plan');
    const newPlan: BuildPlan = {
      id,
      name,
      createdAt: new Date().toISOString(),
      items: [],
    };
    const next = [...plans, newPlan];
    persistPlans(next);
    handleSelectPlan(id);
    showToast(`List "${name}" created`);
  };

  const handleDeletePlan = (planId: string) => {
    if (plans.length <= 1) return;
    const next = plans.filter((p) => p.id !== planId);
    persistPlans(next);
    if (activePlanId === planId && next[0]) {
      handleSelectPlan(next[0].id);
    }
    showToast('List deleted');
  };

  const handleToggleItemObtained = (planId: string, itemId: string) => {
    const next = plans.map((plan) =>
      plan.id !== planId
        ? plan
        : {
            ...plan,
            items: plan.items.map((item) =>
              item.id === itemId ? { ...item, obtained: !item.obtained } : item
            ),
          }
    );
    persistPlans(next);
  };

  const handleUpdateItemQty = (planId: string, itemId: string, delta: number) => {
    const next = plans.map((plan) =>
      plan.id !== planId
        ? plan
        : {
            ...plan,
            items: plan.items.map((item) =>
              item.id === itemId
                ? { ...item, quantity: Math.max(1, item.quantity + delta) }
                : item
            ),
          }
    );
    persistPlans(next);
  };

  const handleRemovePlannerItem = (planId: string, itemId: string) => {
    const next = plans.map((plan) =>
      plan.id !== planId
        ? plan
        : { ...plan, items: plan.items.filter((i) => i.id !== itemId) }
    );
    persistPlans(next);
  };

  const handleAddEconomyItemToPlan = useCallback(
    (planId: string, item: EconomyItem) => {
      setPlans((prev) => {
        const targetPlanId = planId || prev[0]?.id;
        const next = prev.map((plan) => {
          if (plan.id !== targetPlanId) return plan;
          const existing = plan.items.find((i) => i.economyItemId === item.id);
          if (existing) {
            return {
              ...plan,
              items: plan.items.map((i) =>
                i.id === existing.id ? { ...i, quantity: i.quantity + 1 } : i
              ),
            };
          }
          return {
            ...plan,
            items: [
              ...plan.items,
              {
                id: makeUniqueId('pi'),
                economyItemId: item.id,
                en: item.en,
                pt: item.pt,
                category: item.category,
                iconUrl: item.iconUrl,
                quantity: 1,
                obtained: false,
              },
            ],
          };
        });
        localStore.setBuildPlans(next);
        return next;
      });
      showToast(`${item.en} added to Planner`);
    },
    [showToast]
  );

  // Generic helper so Scanner, Glossary, and Crafting Forge can push any item or material batch to Planner
  const handleAddAnyItemToActivePlan = useCallback(
    (payload: {
      economyItemId?: string;
      en: string;
      pt: string;
      category: EconomyCategory | 'custom';
      iconUrl?: string;
      quantity?: number;
      manualPriceExalted?: number;
      notes?: string;
    }) => {
      const qtyToAdd = Math.max(1, Math.round(payload.quantity ?? 1));
      setPlans((prev) => {
        const targetPlanId = activePlanId || prev[0]?.id;
        const next = prev.map((plan) => {
          if (plan.id !== targetPlanId) return plan;
          const existing = plan.items.find(
            (i) =>
              (payload.economyItemId && i.economyItemId === payload.economyItemId) ||
              (!payload.economyItemId && i.en.toLowerCase() === payload.en.toLowerCase())
          );
          if (existing) {
            return {
              ...plan,
              items: plan.items.map((i) =>
                i.id === existing.id ? { ...i, quantity: i.quantity + qtyToAdd } : i
              ),
            };
          }
          return {
            ...plan,
            items: [
              ...plan.items,
              {
                id: makeUniqueId('pi'),
                economyItemId: payload.economyItemId,
                en: payload.en,
                pt: payload.pt,
                category: payload.category,
                iconUrl: payload.iconUrl,
                quantity: qtyToAdd,
                manualPriceExalted: payload.manualPriceExalted,
                obtained: false,
                notes: payload.notes,
              },
            ],
          };
        });
        localStore.setBuildPlans(next);
        return next;
      });
      showToast(`${payload.en} added to Planner`);
    },
    [activePlanId, showToast]
  );

  const handleAddCustomItemToPlan = (
    planId: string,
    payload: { name: string; priceExalted: number; quantity: number; notes?: string }
  ) => {
    const next = plans.map((plan) =>
      plan.id !== planId
        ? plan
        : {
            ...plan,
            items: [
              ...plan.items,
              {
                id: makeUniqueId('pi'),
                en: payload.name,
                pt: payload.name,
                category: 'custom' as const,
                quantity: payload.quantity,
                manualPriceExalted: payload.priceExalted,
                obtained: false,
                notes: payload.notes,
              },
            ],
          }
    );
    persistPlans(next);
    showToast(`"${payload.name}" added to Planner`);
  };

  const pendingPlannerCount = useMemo(() => {
    const active = plans.find((p) => p.id === activePlanId) ?? plans[0];
    return active ? active.items.filter((i) => !i.obtained).length : 0;
  }, [plans, activePlanId]);

  const handleSetProfitPriceOverride = useCallback(
    (blueprintId: string, priceExalted: number | null) => {
      if (!selectedLeagueSlug) return;
      const updated = localStore.setProfitPriceOverride(
        selectedLeagueSlug,
        blueprintId,
        priceExalted
      );
      setProfitPriceOverrides(updated);
      showToast(
        priceExalted === null ? 'Sell price reset to synced value' : 'Sell price override saved'
      );
    },
    [selectedLeagueSlug, showToast]
  );

  const handleSetProfitBaseOverride = useCallback(
    (blueprintId: string, baseCostExalted: number | null) => {
      if (!selectedLeagueSlug) return;
      const updated = localStore.setProfitBaseOverride(
        selectedLeagueSlug,
        blueprintId,
        baseCostExalted
      );
      setProfitBaseOverrides(updated);
      showToast(
        baseCostExalted === null ? 'Base price reset to default' : 'Base price override saved'
      );
    },
    [selectedLeagueSlug, showToast]
  );

  const handleSaveCustomBlueprint = useCallback(
    (blueprint: ProfitBlueprint) => {
      setCustomProfitBlueprints((prev) => {
        const next = [blueprint, ...prev.filter((b) => b.id !== blueprint.id)];
        localStore.setCustomProfitBlueprints(next);
        return next;
      });
      showToast(`"${blueprint.titleEn}" saved to Profit Craft`);
    },
    [showToast]
  );

  const handleDeleteCustomBlueprint = useCallback(
    (blueprintId: string) => {
      setCustomProfitBlueprints((prev) => {
        const next = prev.filter((b) => b.id !== blueprintId);
        localStore.setCustomProfitBlueprints(next);
        return next;
      });
      showToast('Custom blueprint deleted');
    },
    [showToast]
  );

  const handleSelectTab = useCallback((tab: AppTab) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const handleOpenInCrafting = (itemClassId?: string, baseId?: string, minIlvl?: number) => {
    setCraftingPrefill((prev) => ({
      classId: itemClassId,
      baseId,
      ilvl: minIlvl,
      nonce: prev.nonce + 1,
    }));
    handleSelectTab('crafting');
  };

  const handleOpenInGlossary = (entryId: string) => {
    setGlossaryTarget((prev) => ({ entryId, nonce: (prev?.nonce ?? 0) + 1 }));
    handleSelectTab('glossary');
  };

  const handleOpenInProfit = (blueprintId: string) => {
    setProfitTarget((prev) => ({ blueprintId, nonce: (prev?.nonce ?? 0) + 1 }));
    handleSelectTab('market');
  };

  const handleJumpToMarketItem = (economyItemId: string) => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    setHighlightedMarketItemId(economyItemId);
    handleSelectTab('market');
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMarketItemId(null);
      highlightTimerRef.current = null;
    }, 3500);
  };

  return (
    <div
      className={`flex min-h-dvh flex-col bg-[#0B0B0D] text-[#E8E2D5] ${
        activeTab === 'scanner' ? 'h-dvh overflow-hidden' : ''
      }`}
    >
      {/* Hide top header on Scanner so camera fills edge-to-edge above docked BottomNav */}
      {activeTab !== 'scanner' && (
        <AppHeader
          meta={meta}
          selectedLeagueSlug={selectedLeagueSlug}
          onSelectLeague={handleSelectLeague}
          gameLang={gameLang}
          onSelectGameLang={handleSelectGameLang}
          economyUpdatedAt={economy?.updatedAt}
          isOfflineCache={isOfflineCache}
          isRefreshing={isRefreshing}
          onRefresh={handleRefreshAll}
          onOpenCurrencyCalc={() => setCurrencyCalcOpen(true)}
          canInstallPwa={Boolean(installPrompt)}
          onInstallPwa={() => void handleInstallPwa()}
        />
      )}

      {activeTab === 'scanner' && (
        <ScannerTab
          matcher={matcher}
          economy={economy}
          profitBlueprints={[...customProfitBlueprints, ...profitBlueprints]}
          leagueName={activeLeagueName}
          patch={meta?.patch ?? '1.0.0'}
          gameLang={gameLang}
          onSelectGameLang={handleSelectGameLang}
          watchlist={watchlist}
          onToggleWatchlist={handleToggleWatchlist}
          onOpenInCrafting={handleOpenInCrafting}
          onOpenInGlossary={handleOpenInGlossary}
          onOpenInMarket={handleJumpToMarketItem}
          onOpenInProfit={handleOpenInProfit}
          onAddToPlanner={handleAddAnyItemToActivePlan}
        />
      )}

      {/* Keep <main> mounted (hidden on Scanner) so warm CraftingTab preserves slotted mods across Scanner switches! */}
      <main
        className={
          activeTab === 'scanner'
            ? 'hidden'
            : 'mx-auto w-full max-w-2xl flex-1 px-3 pb-24 pt-3'
        }
        aria-hidden={activeTab === 'scanner'}
      >
        {loadError && (
          <div className="mb-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
            {loadError}
          </div>
        )}

        <Suspense
          fallback={
            <div className="poe-card poe-anim-tab rounded-xl p-6 text-center text-xs text-[#9E9587]">
              Loading...
            </div>
          }
        >
          {/* Keep CraftingTab mounted warm after first visit so slotted mods survive tab switches! */}
          {craftingVisited && (
            <div
              className={activeTab === 'crafting' ? 'poe-anim-tab' : 'hidden'}
              aria-hidden={activeTab !== 'crafting'}
            >
              <CraftingTab
                crafting={crafting}
                economy={economy}
                leagueName={activeLeagueName}
                gameLang={gameLang}
                localizedNames={localizedNames}
                preselectedClassId={craftingPrefill.classId}
                preselectedBaseId={craftingPrefill.baseId}
                preselectedIlvl={craftingPrefill.ilvl}
                prefillNonce={craftingPrefill.nonce}
                onAddMatsToPlanner={handleAddAnyItemToActivePlan}
              />
            </div>
          )}

          {activeTab !== 'crafting' && activeTab !== 'scanner' && (
            <div key={activeTab} className="poe-anim-tab">
              {activeTab === 'glossary' && (
                <GlossaryTab
                  matcher={matcher}
                  dictionary={dictionary}
                  localizedNames={localizedNames}
                  economy={economy}
                  leagueName={activeLeagueName}
                  gameLang={gameLang}
                  watchlist={watchlist}
                  initialEntryId={glossaryTarget?.entryId}
                  initialEntryNonce={glossaryTarget?.nonce}
                  onOpenInCrafting={handleOpenInCrafting}
                  onJumpToMarketItem={handleJumpToMarketItem}
                  onToggleWatchlist={handleToggleWatchlist}
                  onAddToPlanner={handleAddAnyItemToActivePlan}
                />
              )}

              {activeTab === 'market' && (
                <MarketTab
                  economy={economy}
                  crafting={crafting}
                  leagueName={activeLeagueName}
                  patch={meta?.patch ?? '1.0.0'}
                  gameLang={gameLang}
                  localizedNames={localizedNames}
                  watchlist={watchlist}
                  highlightedItemId={highlightedMarketItemId}
                  initialProfitBlueprintId={profitTarget?.blueprintId}
                  initialProfitNonce={profitTarget?.nonce}
                  profitBlueprints={profitBlueprints}
                  customProfitBlueprints={customProfitBlueprints}
                  profitPrices={profitPrices}
                  profitPriceOverrides={profitPriceOverrides}
                  profitBaseOverrides={profitBaseOverrides}
                  onToggleWatchlist={handleToggleWatchlist}
                  onRemoveWatchlistItem={handleRemoveWatchlistItem}
                  onUpdateWatchlistTarget={handleUpdateWatchlistTarget}
                  onAddToPlanner={(item) => handleAddEconomyItemToPlan(activePlanId, item)}
                  onSetProfitPriceOverride={handleSetProfitPriceOverride}
                  onSetProfitBaseOverride={handleSetProfitBaseOverride}
                  onSaveCustomBlueprint={handleSaveCustomBlueprint}
                  onDeleteCustomBlueprint={handleDeleteCustomBlueprint}
                  onOpenInCrafting={handleOpenInCrafting}
                  onOpenCurrencyCalc={() => setCurrencyCalcOpen(true)}
                />
              )}

              {activeTab === 'planner' && (
                <PlannerTab
                  plans={plans}
                  activePlanId={activePlanId}
                  economy={economy}
                  leagueName={activeLeagueName}
                  gameLang={gameLang}
                  localizedNames={localizedNames}
                  onSelectPlan={handleSelectPlan}
                  onCreatePlan={handleCreatePlan}
                  onDeletePlan={handleDeletePlan}
                  onToggleItemObtained={handleToggleItemObtained}
                  onUpdateItemQty={handleUpdateItemQty}
                  onRemoveItem={handleRemovePlannerItem}
                  onAddEconomyItem={handleAddEconomyItemToPlan}
                  onAddCustomItem={handleAddCustomItemToPlan}
                />
              )}
            </div>
          )}
        </Suspense>
      </main>

      {/* Global Currency Split Calculator Bottom Sheet */}
      <CurrencySplitSheet
        open={currencyCalcOpen}
        onClose={() => setCurrencyCalcOpen(false)}
        economy={economy}
      />

      {/* Subtle animated Toast above docked Bottom Tab Bar */}
      {toastMessage && (
        <div
          key={toastMessage}
          role="status"
          aria-live="polite"
          className="poe-anim-toast fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[#C8A45D]/60 bg-[#141418]/95 px-4 py-2 text-xs font-semibold text-[#E5C682] shadow-lg backdrop-blur-md"
        >
          {toastMessage}
        </div>
      )}

      {/* Docked Bottom Tab Bar kept intact across all tabs */}
      <BottomNav
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        watchlistCount={watchlist.length}
        triggeredAlertCount={triggeredAlertCount}
        pendingPlannerCount={pendingPlannerCount}
      />
    </div>
  );
}

export default App;
