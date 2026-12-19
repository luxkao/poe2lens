import type { TradeQueryFilterSpec } from '../../features/profit/types';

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
  filterSpec?: TradeQueryFilterSpec;
}): string {
  const league = encodeURIComponent(options.leagueName || 'Standard');
  const spec = options.filterSpec;
  const effectiveRarity = spec?.rarity ?? options.rarity;
  const effectiveMinIlvl = spec?.minIlvl ?? options.minIlvl;

  const filters: Record<string, unknown> = {};
  if (effectiveRarity) {
    filters.type_filters = {
      filters: { rarity: { option: effectiveRarity } },
    };
  }
  if (typeof effectiveMinIlvl === 'number' && effectiveMinIlvl > 1) {
    filters.misc_filters = {
      filters: { ilvl: { min: effectiveMinIlvl } },
    };
  }

  const equipFilters: Record<string, { min: number }> = {};
  if (typeof spec?.minEs === 'number' && spec.minEs > 0) equipFilters.es = { min: spec.minEs };
  if (typeof spec?.minArmour === 'number' && spec.minArmour > 0)
    equipFilters.ar = { min: spec.minArmour };
  if (typeof spec?.minEvasion === 'number' && spec.minEvasion > 0)
    equipFilters.ev = { min: spec.minEvasion };
  if (typeof spec?.minPdps === 'number' && spec.minPdps > 0)
    equipFilters.pdps = { min: spec.minPdps };
  if (Object.keys(equipFilters).length > 0) {
    filters.equipment_filters = { filters: equipFilters };
  }

  const stats =
    spec?.statGroups && spec.statGroups.length > 0
      ? spec.statGroups.map((g) => ({
          type: g.type,
          ...(g.type === 'count' && typeof g.min === 'number' ? { value: { min: g.min } } : {}),
          filters: g.filters.map((f) => ({
            id: f.id,
            ...(typeof f.min === 'number' ? { value: { min: f.min } } : {}),
          })),
        }))
      : undefined;

  const queryPayload: Record<string, unknown> = {
    query: {
      status: { option: 'online' },
      ...(options.isUnique
        ? { name: options.itemNameEn, ...(options.baseTypeEn ? { type: options.baseTypeEn } : {}) }
        : { type: options.baseTypeEn ?? options.itemNameEn }),
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
      ...(stats ? { stats } : {}),
    },
    sort: { price: 'asc' },
  };

  const encodedQuery = encodeURIComponent(JSON.stringify(queryPayload));
  return `https://www.pathofexile.com/trade2/search/poe2/${league}?q=${encodedQuery}`;
}
