import type { DictionaryCategory, EconomyCategory, ItemRarity } from '../types/poe2';

export function formatRelativeTimeEn(isoTimestamp: string, nowMs = Date.now()): string {
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) return 'unknown';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function formatExalted(amount: number): string {
  if (!Number.isFinite(amount)) return '0 Ex';
  if (amount >= 10000) return `${(amount / 1000).toFixed(1)}k Ex`;
  if (amount >= 100) return `${Math.round(amount).toLocaleString('en-US')} Ex`;
  if (amount >= 10) return `${amount.toFixed(1)} Ex`;
  return `${amount.toFixed(2)} Ex`;
}

export function formatDivine(amount: number): string {
  if (!Number.isFinite(amount)) return '0 Div';
  if (amount >= 100) return `${Math.round(amount).toLocaleString('en-US')} Div`;
  if (amount >= 10) return `${amount.toFixed(1)} Div`;
  return `${amount.toFixed(2)} Div`;
}

export function formatPriceSmart(priceExalted: number, divineRate: number): {
  primary: string;
  secondary: string;
} {
  const div = divineRate > 0 ? priceExalted / divineRate : 0;
  if (div >= 1) {
    return {
      primary: formatDivine(div),
      secondary: formatExalted(priceExalted),
    };
  }
  return {
    primary: formatExalted(priceExalted),
    secondary: formatDivine(div),
  };
}

export const CATEGORY_LABELS_EN: Record<DictionaryCategory, string> = {
  unique: 'Unique',
  base: 'Base Item',
  skill_gem: 'Skill Gem',
  support_gem: 'Support Gem',
  currency: 'Currency / Craft',
  notable: 'Notable',
  keystone: 'Keystone',
  quest: 'Quest Item',
};

export const ECONOMY_CATEGORY_LABELS_EN: Record<EconomyCategory, string> = {
  currency: 'Currency',
  omen: 'Omen',
  rune: 'Rune / Core',
  unique: 'Unique',
  uncut_gem: 'Uncut Gem',
};

export function getRarityColorClass(
  rarity?: ItemRarity,
  category?: DictionaryCategory | EconomyCategory
): string {
  if (rarity === 'unique' || category === 'unique') return 'text-[#AF6025]';
  if (
    rarity === 'gem' ||
    category === 'skill_gem' ||
    category === 'support_gem' ||
    category === 'uncut_gem'
  ) {
    return 'text-[#1BA29B]';
  }
  if (
    rarity === 'currency' ||
    category === 'currency' ||
    category === 'omen' ||
    category === 'rune'
  ) {
    return 'text-[#AA9E82]';
  }
  if (rarity === 'rare') return 'text-[#FFFF77]';
  if (rarity === 'magic') return 'text-[#8888FF]';
  if (category === 'quest') return 'text-[#4ADE80]';
  if (category === 'keystone') return 'text-[#E3BE73]';
  if (category === 'notable') return 'text-[#C8A45D]';
  return 'text-[#C8C8C8]';
}

export function getRarityBorderClass(
  rarity?: ItemRarity,
  category?: DictionaryCategory | EconomyCategory
): string {
  if (category === 'quest') return 'border-emerald-500/60';
  if (rarity === 'unique' || category === 'unique') return 'border-[#AF6025]/60';
  if (
    rarity === 'gem' ||
    category === 'skill_gem' ||
    category === 'support_gem' ||
    category === 'uncut_gem'
  ) {
    return 'border-[#1BA29B]/55';
  }
  if (
    rarity === 'currency' ||
    category === 'currency' ||
    category === 'omen' ||
    category === 'rune'
  ) {
    return 'border-[#AA9E82]/50';
  }
  if (rarity === 'rare') return 'border-[#FFFF77]/50';
  if (rarity === 'magic') return 'border-[#8888FF]/50';
  return 'border-[#2A2622]';
}
