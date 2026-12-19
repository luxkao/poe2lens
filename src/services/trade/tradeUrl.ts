/**
 * Constrói URLs diretas para o site oficial de Trade do Path of Exile 2 (trade2).
 * Nunca usa endpoints de Path of Exile 1 (/trade).
 */

export function buildOfficialPoE2TradeUrl(options: {
  leagueName: string;
  itemNameEn: string;
  baseTypeEn?: string;
  isUnique?: boolean;
  rarity?: 'rare' | 'magic' | 'normal' | 'unique';
  minIlvl?: number;
}): string {
  const league = encodeURIComponent(options.leagueName || 'Standard');
  const filters: Record<string, unknown> = {};
  if (options.rarity) {
    filters.type_filters = {
      filters: { rarity: { option: options.rarity } },
    };
  }
  if (typeof options.minIlvl === 'number' && options.minIlvl > 1) {
    filters.misc_filters = {
      filters: { ilvl: { min: options.minIlvl } },
    };
  }

  const queryPayload: Record<string, unknown> = {
    query: {
      status: { option: 'online' },
      ...(options.isUnique
        ? { name: options.itemNameEn, ...(options.baseTypeEn ? { type: options.baseTypeEn } : {}) }
        : { type: options.baseTypeEn ?? options.itemNameEn }),
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
    },
    sort: { price: 'asc' },
  };

  const encodedQuery = encodeURIComponent(JSON.stringify(queryPayload));
  return `https://www.pathofexile.com/trade2/search/poe2/${league}?q=${encodedQuery}`;
}
