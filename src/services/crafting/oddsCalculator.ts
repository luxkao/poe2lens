import type {
  CraftingModGroup,
  CraftingSpecialModifier,
  ModSlot,
  ModTier,
} from '../../types/poe2';

export interface AvailableModGroup {
  group: CraftingModGroup;
  availableTiers: ModTier[];
  totalGroupWeight: number;
}

export interface OddsCalculationResult {
  targetWeight: number;
  totalPoolWeight: number;
  singleRollProbability: number; // 0..1
  effectiveProbability: number; // 0..1 (accounts for Omen of Greater Exaltation double roll)
  probabilityPercent: number; // 0..100
  averageAttempts: number | null;
  selectedCount: number;
  poolModCount: number;
  appliedModifier: CraftingSpecialModifier | null;
}

/**
 * Returns all mod groups applicable to the chosen item class (and specific base tags when available),
 * with only tiers unlocked at `ilvl`.
 */
export function getAvailableModsForClass(
  modGroups: CraftingModGroup[],
  itemClassId: string,
  ilvl: number,
  slotFilter?: ModSlot,
  baseTags?: string[]
): AvailableModGroup[] {
  const result: AvailableModGroup[] = [];
  const baseTagSet = baseTags && baseTags.length > 0 ? new Set(baseTags) : null;

  for (const group of modGroups) {
    if (group.spawnTags && group.spawnTags.length > 0 && baseTagSet) {
      const matchesBase = group.spawnTags.some((t) => baseTagSet.has(t));
      if (!matchesBase) continue;
    } else if (
      !group.applicableClasses.includes(itemClassId) &&
      !(group.spawnTags && group.spawnTags.includes(itemClassId))
    ) {
      continue;
    }

    if (slotFilter && group.slot !== slotFilter) continue;

    const availableTiers = group.tiers.filter((t) => t.minIlvl <= ilvl);
    if (availableTiers.length === 0) continue;

    const totalGroupWeight = availableTiers.reduce((acc, t) => acc + t.weight, 0);
    result.push({ group, availableTiers, totalGroupWeight });
  }

  return result;
}

/**
 * Computes real-time crafting odds for one or more selected target mod groups (or specific tiers).
 * Key format in `selectedTargetKeys`:
 *  - `group:<groupId>` (any tier of that mod group)
 *  - `tier:<groupId>:<tierNumber>` (a specific tier)
 */
export function calculateCraftingOdds(params: {
  allClassMods: AvailableModGroup[];
  selectedTargetKeys: Set<string>;
  specialModifier: CraftingSpecialModifier | null;
}): OddsCalculationResult {
  const { allClassMods, selectedTargetKeys, specialModifier } = params;

  // Apply Omen / Essence pool restrictions
  const restrictedPool = allClassMods.filter(({ group }) => {
    if (!specialModifier) return true;
    const { restrictSlot, forceTag } = specialModifier.effect;
    if (restrictSlot && group.slot !== restrictSlot) return false;
    if (forceTag && !group.tags.includes(forceTag)) return false;
    return true;
  });

  let totalPoolWeight = 0;
  let targetWeight = 0;

  for (const item of restrictedPool) {
    totalPoolWeight += item.totalGroupWeight;

    const wholeGroupSelected = selectedTargetKeys.has(`group:${item.group.id}`);
    if (wholeGroupSelected) {
      targetWeight += item.totalGroupWeight;
    } else {
      for (const tier of item.availableTiers) {
        if (selectedTargetKeys.has(`tier:${item.group.id}:${tier.tier}`)) {
          targetWeight += tier.weight;
        }
      }
    }
  }

  if (totalPoolWeight <= 0 || targetWeight <= 0) {
    return {
      targetWeight,
      totalPoolWeight,
      singleRollProbability: 0,
      effectiveProbability: 0,
      probabilityPercent: 0,
      averageAttempts: null,
      selectedCount: selectedTargetKeys.size,
      poolModCount: restrictedPool.length,
      appliedModifier: specialModifier,
    };
  }

  const singleRollProbability = Math.min(1, targetWeight / totalPoolWeight);
  const effectiveProbability = specialModifier?.effect.doubleRoll
    ? 1 - Math.pow(1 - singleRollProbability, 2)
    : singleRollProbability;

  const probabilityPercent = Number((effectiveProbability * 100).toFixed(2));
  const averageAttempts =
    effectiveProbability > 0 ? Number((1 / effectiveProbability).toFixed(1)) : null;

  return {
    targetWeight,
    totalPoolWeight,
    singleRollProbability,
    effectiveProbability,
    probabilityPercent,
    averageAttempts,
    selectedCount: selectedTargetKeys.size,
    poolModCount: restrictedPool.length,
    appliedModifier: specialModifier,
  };
}
