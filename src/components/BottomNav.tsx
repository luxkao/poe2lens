import { BookOpen, Camera, ClipboardList, Hammer, TrendingUp } from 'lucide-react';
import type { ComponentType } from 'react';
import type { AppTab } from '../types/poe2';

interface BottomNavProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  watchlistCount: number;
  triggeredAlertCount?: number;
  pendingPlannerCount: number;
}

const NAV_ITEMS: Array<{
  id: AppTab;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { id: 'scanner', label: 'Scanner', icon: Camera },
  { id: 'crafting', label: 'Crafting', icon: Hammer },
  { id: 'glossary', label: 'Glossary', icon: BookOpen },
  { id: 'market', label: 'Market', icon: TrendingUp },
  { id: 'planner', label: 'Planner', icon: ClipboardList },
];

export function BottomNav({
  activeTab,
  onSelectTab,
  watchlistCount,
  triggeredAlertCount = 0,
  pendingPlannerCount,
}: BottomNavProps) {
  const activeIndex = Math.max(
    0,
    NAV_ITEMS.findIndex((item) => item.id === activeTab)
  );

  return (
    <nav
      aria-label="Primary Navigation"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[#2A2622] bg-[#0B0B0D]/95 backdrop-blur-md"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="relative mx-auto grid max-w-2xl grid-cols-5">
        {/* Smooth sliding active gold bar (GPU transform only) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 flex w-1/5 justify-center transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
          style={{ transform: `translate3d(${activeIndex * 100}%, 0, 0)` }}
        >
          <span className="h-[2.5px] w-10 rounded-full bg-[#C8A45D] shadow-[0_0_8px_rgba(200,164,93,0.55)]" />
        </div>

        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const isActive = activeTab === id;
          const badge =
            id === 'market' && watchlistCount > 0
              ? watchlistCount
              : id === 'planner' && pendingPlannerCount > 0
              ? pendingPlannerCount
              : 0;

          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex min-h-[58px] flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] font-medium transition-colors duration-150 active:scale-95 ${
                isActive ? 'text-[#E5C682]' : 'text-[#8D8578] hover:text-[#CFC7B8]'
              }`}
            >
              <span
                className={`relative transition-transform duration-150 ${
                  isActive ? 'scale-105' : 'scale-100'
                }`}
              >
                <Icon className={`h-5 w-5 ${isActive ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} />
                {badge > 0 && (
                  <span
                    className={`absolute -right-2.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[9px] font-bold text-[#0B0B0D] ${
                      id === 'market' && triggeredAlertCount > 0
                        ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                        : 'bg-[#C8A45D]'
                    }`}
                  >
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </span>
              <span className="leading-none">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
