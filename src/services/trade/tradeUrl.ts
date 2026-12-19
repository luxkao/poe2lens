import type { TradeQueryFilterSpec } from '../../features/profit/types';
import { normalizePoE2TradeLeagueName } from '../crafting/essenceRules';

/**
 * Constrói payloads e URLs diretas para o site oficial de Trade do Path of Exile 2 (trade2).
 * Nunca usa endpoints de Path of Exile 1 (/trade).
 */

export type Trade2StatusOption = 'available' | 'securable' | 'online' | 'onlineleague' | 'any';

export function buildPoE2Trade2QueryPayload(options: {
  itemNameEn?: string;
  baseTypeEn?: string;
  isUnique?: boolean;
  rarity?: 'rare' | 'magic' | 'normal' | 'unique';
  minIlvl?: number;
  filterSpec?: TradeQueryFilterSpec;
  statusOption?: Trade2StatusOption;
  collapseByAccount?: boolean;
  excludeCorruptedAndMirrored?: boolean;
}): Record<string, unknown> {
  const spec = options.filterSpec;
  const effectiveRarity = spec?.rarity ?? options.rarity;
  const effectiveMinIlvl = spec?.minIlvl ?? options.minIlvl;
  const statusOption = options.statusOption ?? 'available';
  const excludeCorrupted = options.excludeCorruptedAndMirrored ?? !options.isUnique;

  const filters: Record<string, unknown> = {};

  // In PoE 2 Trade 2, BOTH rarity AND ilvl live under type_filters.filters (NOT misc_filters!)
  const typeFilterEntries: Record<string, unknown> = {};
  if (effectiveRarity) {
    typeFilterEntries.rarity = { option: effectiveRarity };
  }
  if (typeof effectiveMinIlvl === 'number' && effectiveMinIlvl > 1) {
    typeFilterEntries.ilvl = { min: Math.min(100, Math.floor(effectiveMinIlvl)) };
  }
  if (Object.keys(typeFilterEntries).length > 0) {
    filters.type_filters = { filters: typeFilterEntries };
  }

  // Exclude corrupted / mirrored bases & comps so price-asc doesn't pull uncraftable bricks
  if (excludeCorrupted) {
    filters.misc_filters = {
      filters: {
        corrupted: { option: 'false' },
        mirrored: { option: 'false' },
      },
    };
  }

  if (options.collapseByAccount !== false) {
    filters.trade_filters = {
      filters: {
        collapse: { option: 'true' },
      },
    };
  }

  const equipFilters: Record<string, { min: number }> = {};
  if (typeof spec?.minEs === 'number' && spec.minEs > 0) equipFilters.es = { min: spec.minEs };
  if (typeof spec?.minArmour === 'number' && spec.minArmour > 0) {
    equipFilters.ar = { min: spec.minArmour };
  }
  if (typeof spec?.minEvasion === 'number' && spec.minEvasion > 0) {
    equipFilters.ev = { min: spec.minEvasion };
  }
  if (typeof spec?.minPdps === 'number' && spec.minPdps > 0) {
    equipFilters.pdps = { min: spec.minPdps };
  }
  if (Object.keys(equipFilters).length > 0) {
    filters.equipment_filters = { filters: equipFilters };
  }

  const stats =
    spec?.statGroups && spec.statGroups.length > 0
      ? spec.statGroups.slice(0, 4).map((g) => ({
          type: g.type === 'count' ? 'count' : 'and',
          ...(g.type === 'count' && typeof g.min === 'number'
            ? { value: { min: Math.max(1, Math.floor(g.min)) } }
            : {}),
          filters: g.filters.slice(0, 8).map((f) => ({
            id: f.id,
            ...(typeof f.min === 'number' ? { value: { min: f.min } } : {}),
          })),
        }))
      : undefined;

  return {
    query: {
      status: { option: statusOption },
      ...(options.isUnique
        ? {
            name: options.itemNameEn,
            ...(options.baseTypeEn ? { type: options.baseTypeEn } : {}),
          }
        : { type: options.baseTypeEn ?? options.itemNameEn }),
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
      ...(stats ? { stats } : {}),
    },
    sort: { price: 'asc' },
  };
}

export function buildOfficialPoE2TradeUrl(options: {
  leagueName: string;
  itemNameEn: string;
  baseTypeEn?: string;
  isUnique?: boolean;
  rarity?: 'rare' | 'magic' | 'normal' | 'unique';
  minIlvl?: number;
  filterSpec?: TradeQueryFilterSpec;
}): string {
  const league = encodeURIComponent(normalizePoE2TradeLeagueName(options.leagueName));
  const queryPayload = buildPoE2Trade2QueryPayload({
    ...options,
    statusOption: 'available',
    collapseByAccount: true,
    excludeCorruptedAndMirrored: !options.isUnique,
  });

  const encodedQuery = encodeURIComponent(JSON.stringify(queryPayload));
  return `https://www.pathofexile.com/trade2/search/poe2/${league}?q=${encodedQuery}`;
}
