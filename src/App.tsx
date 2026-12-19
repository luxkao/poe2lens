import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppHeader } from './components/AppHeader';
import { BottomNav } from './components/BottomNav';
import { CraftingTab } from './features/crafting/CraftingTab';
import { GlossaryTab } from './features/glossary/GlossaryTab';
import { MarketTab } from './features/market/MarketTab';
import { PlannerTab } from './features/planner/PlannerTab';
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
  EconomyItem,
  GameLanguageCode,
  LeagueEconomyData,
  MetaData,
  WatchlistItem,
} from './types/poe2';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('scanner');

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

  const [isOfflineCache, setIsOfflineCache] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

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

  // Cross-tab shortcuts
  const [craftingPrefill, setCraftingPrefill] = useState<{
    classId?: string;
    baseId?: string;
    ilvl?: number;
  }>({});
  const [highlightedMarketItemId, setHighlightedMarketItemId] = useState<string | null>(null);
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

  // Load base datasets (meta + dictionary + crafting)
  const loadStaticDatasets = useCallback(async () => {
    setIsRefreshing(true);
    setLoadError(null);
    try {
      const [metaRes, dictRes, craftRes, profitBpRes] = await Promise.all([
        loadMetaData(),
        loadDictionaryData(),
        loadCraftingData(),
        loadProfitBlueprints(),
      ]);

      setMeta(metaRes.data);
      setDictionary(dictRes.data);
      setCrafting(craftRes.data);
      setProfitBlueprints(profitBpRes.data);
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
    void loadStaticDatasets();
  }, [loadStaticDatasets]);

  // Load compact locale map on-demand whenever Console Game Language changes
  useEffect(() => {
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

  // Load economy & profit prices for selected league
  const loadSelectedLeagueEconomy = useCallback(async (slug: string) => {
    if (!slug) return;
    setIsRefreshing(true);
    try {
      const [res, profitPricesRes] = await Promise.all([
        loadEconomyData(slug),
        loadProfitPrices(slug),
      ]);
      setEconomy(res.data);
      setProfitPrices(profitPricesRes.data);
      setProfitPriceOverrides(localStore.getProfitPriceOverrides(slug));
      setProfitBaseOverrides(localStore.getProfitBaseOverrides(slug));
      if (res.fromCache) setIsOfflineCache(true);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? `Failed to load league economy: ${err.message}`
          : 'Error loading economy.'
      );
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (selectedLeagueSlug) {
      void loadSelectedLeagueEconomy(selectedLeagueSlug);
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
    void loadStaticDatasets();
    if (selectedLeagueSlug) {
      void loadSelectedLeagueEconomy(selectedLeagueSlug);
    }
    showToast('Refreshing PoE 2 data...');
  };

  const matcher = useMemo(() => {
    if (!dictionary) return null;
    return new BilingualFuzzyMatcher(dictionary.entries, localizedNames);
  }, [dictionary, localizedNames]);

  const activeLeagueName = useMemo(() => {
    const found = meta?.availableLeagues.find((l) => l.slug === selectedLeagueSlug);
    return found?.name ?? economy?.league ?? 'Standard';
  }, [meta, selectedLeagueSlug, economy]);

  // Watchlist handlers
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

  const handleUpdateWatchlistTarget = useCallback(
    (itemId: string, targetPriceExalted?: number) => {
      setWatchlist((prev) => {
        const next = prev.map((w) =>
          w.itemId === itemId ? { ...w, targetPriceExalted } : w
        );
        localStore.setWatchlist(next);
        return next;
      });
      showToast('Target price updated');
    },
    [showToast]
  );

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
    const id = `plan-${Date.now()}`;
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
                id: `pi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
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
                id: `pi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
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
      showToast(priceExalted === null ? 'Sell price reset to synced value' : 'Sell price override saved');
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
      showToast(baseCostExalted === null ? 'Base price reset to default' : 'Base price override saved');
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

  const handleOpenInCrafting = (itemClassId?: string, baseId?: string, minIlvl?: number) => {
    setCraftingPrefill({ classId: itemClassId, baseId, ilvl: minIlvl });
    setActiveTab('crafting');
  };

  const handleJumpToMarketItem = (economyItemId: string) => {
    setHighlightedMarketItemId(economyItemId);
    setActiveTab('market');
    window.setTimeout(() => setHighlightedMarketItemId(null), 3500);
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
          canInstallPwa={Boolean(installPrompt)}
          onInstallPwa={() => void handleInstallPwa()}
        />
      )}

      {activeTab === 'scanner' ? (
        <ScannerTab
          matcher={matcher}
          economy={economy}
          leagueName={activeLeagueName}
          patch={meta?.patch ?? '1.0.0'}
          gameLang={gameLang}
          onSelectGameLang={handleSelectGameLang}
          watchlist={watchlist}
          onToggleWatchlist={handleToggleWatchlist}
          onOpenInCrafting={handleOpenInCrafting}
        />
      ) : (
        <main className="mx-auto w-full max-w-2xl flex-1 px-3 pb-24 pt-3">
          {loadError && (
            <div className="mb-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {loadError}
            </div>
          )}

          {activeTab === 'crafting' && (
            <CraftingTab
              crafting={crafting}
              leagueName={activeLeagueName}
              gameLang={gameLang}
              localizedNames={localizedNames}
              preselectedClassId={craftingPrefill.classId}
              preselectedBaseId={craftingPrefill.baseId}
              preselectedIlvl={craftingPrefill.ilvl}
            />
          )}

          {activeTab === 'glossary' && (
            <GlossaryTab
              matcher={matcher}
              dictionary={dictionary}
              localizedNames={localizedNames}
              economy={economy}
              leagueName={activeLeagueName}
              gameLang={gameLang}
              onOpenInCrafting={handleOpenInCrafting}
              onJumpToMarketItem={handleJumpToMarketItem}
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
              profitBlueprints={profitBlueprints}
              customProfitBlueprints={customProfitBlueprints}
              profitPrices={profitPrices}
              profitPriceOverrides={profitPriceOverrides}
              profitBaseOverrides={profitBaseOverrides}
              onToggleWatchlist={handleToggleWatchlist}
              onUpdateWatchlistTarget={handleUpdateWatchlistTarget}
              onAddToPlanner={(item) => handleAddEconomyItemToPlan(activePlanId, item)}
              onSetProfitPriceOverride={handleSetProfitPriceOverride}
              onSetProfitBaseOverride={handleSetProfitBaseOverride}
              onSaveCustomBlueprint={handleSaveCustomBlueprint}
              onDeleteCustomBlueprint={handleDeleteCustomBlueprint}
              onOpenInCrafting={handleOpenInCrafting}
            />
          )}

          {activeTab === 'planner' && (
            <PlannerTab
              plans={plans}
              activePlanId={activePlanId}
              economy={economy}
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
        </main>
      )}

      {/* Subtle Toast above docked Bottom Tab Bar */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[#C8A45D]/60 bg-[#141418]/95 px-4 py-2 text-xs font-semibold text-[#E5C682] shadow-lg backdrop-blur-md"
        >
          {toastMessage}
        </div>
      )}

      {/* Docked Bottom Tab Bar kept intact across all tabs */}
      <BottomNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        watchlistCount={watchlist.length}
        pendingPlannerCount={pendingPlannerCount}
      />
    </div>
  );
}

export default App;
