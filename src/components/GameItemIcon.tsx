import { Coins, Compass, Gem, Shield, Sparkles, Sword } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import type { DictionaryCategory, EconomyCategory, ItemRarity } from '../types/poe2';
import { getRarityBorderClass } from '../utils/formatters';

interface GameItemIconProps {
  src?: string;
  alt: string;
  rarity?: ItemRarity;
  category?: DictionaryCategory | EconomyCategory | 'custom';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<GameItemIconProps['size']>, string> = {
  xs: 'h-6 w-6 rounded',
  sm: 'h-9 w-9 rounded-lg',
  md: 'h-11 w-11 rounded-lg',
  lg: 'h-14 w-14 rounded-xl',
};

const FALLBACK_ICON_SIZES: Record<NonNullable<GameItemIconProps['size']>, string> = {
  xs: 'h-3.5 w-3.5',
  sm: 'h-4 w-4',
  md: 'h-5 w-5',
  lg: 'h-6 w-6',
};

function getBgTint(rarity?: ItemRarity, category?: DictionaryCategory | EconomyCategory | 'custom'): string {
  if (rarity === 'unique' || category === 'unique') {
    return 'bg-gradient-to-b from-[#2A190F] to-[#120C09]';
  }
  if (
    rarity === 'gem' ||
    category === 'skill_gem' ||
    category === 'support_gem' ||
    category === 'uncut_gem'
  ) {
    return 'bg-gradient-to-b from-[#0E2626] to-[#0A1314]';
  }
  if (
    rarity === 'currency' ||
    category === 'currency' ||
    category === 'omen' ||
    category === 'rune'
  ) {
    return 'bg-gradient-to-b from-[#231F19] to-[#11100E]';
  }
  if (category === 'keystone' || category === 'notable') {
    return 'bg-gradient-to-b from-[#282012] to-[#13100B]';
  }
  return 'bg-gradient-to-b from-[#1B1A1F] to-[#0E0E12]';
}

export const GameItemIcon = memo(function GameItemIcon({
  src,
  alt,
  rarity,
  category,
  size = 'md',
  className = '',
}: GameItemIconProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);
  const borderClass =
    category === 'custom'
      ? 'border-[#FFFF77]/45'
      : getRarityBorderClass(rarity, category);

  const FallbackIcon =
    category === 'skill_gem' || category === 'support_gem' || category === 'uncut_gem'
      ? Gem
      : category === 'currency' || category === 'omen' || category === 'rune'
      ? Coins
      : category === 'keystone' || category === 'notable'
      ? Compass
      : category === 'unique'
      ? Sparkles
      : category === 'base'
      ? Shield
      : Sword;

  return (
    <div
      className={`relative flex shrink-0 items-center justify-center overflow-hidden border shadow-inner ${SIZE_CLASSES[size]} ${borderClass} ${getBgTint(
        rarity,
        category
      )} ${className}`}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-[88%] w-[88%] object-contain drop-shadow-[0_2px_4px_rgba(0,0,0,0.85)]"
        />
      ) : (
        <FallbackIcon className={`${FALLBACK_ICON_SIZES[size]} text-[#C8A45D]/80`} />
      )}
    </div>
  );
});
