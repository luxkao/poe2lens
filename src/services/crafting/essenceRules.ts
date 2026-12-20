/**
 * Canonical Path of Exile 2 (Patch 1.0.0+) Essence crafting rules and Trade 2 league normalization.
 * Shared by app runtime, sync pipelines, and universal invariant tests.
 */

export interface PoE2EssenceRule {
  /** RePoE modGroup(s) guaranteed by this Essence (used to prevent Magic-base collision). */
  modGroups: string[];
  /** Item classes (`crafting-mods.json` itemClasses[].id) that this Essence can legally be applied to. */
  allowedClasses: string[];
}

const MARTIAL_WEAPONS = [
  'bow',
  'crossbow',
  'spear',
  'quarterstaff',
  'one_hand_mace',
  'two_hand_mace',
  'one_hand_sword',
  'two_hand_sword',
  'one_hand_axe',
  'two_hand_axe',
  'flail',
  'claw',
  'talisman',
];

const ARMOUR_AND_OFFHAND = [
  'body_armour',
  'helmet',
  'gloves',
  'boots',
  'focus',
  'buckler',
  'tower_shield',
  'crest_shield',
  'targe',
];

const ALL_EQUIP_WITH_LIFE = [...ARMOUR_AND_OFFHAND, 'ring', 'amulet', 'belt'];

export const POE2_ESSENCE_RULES: Record<string, PoE2EssenceRule> = {
  'essence-greater-enhancement': {
    modGroups: ['DefencesPercent'],
    allowedClasses: ARMOUR_AND_OFFHAND,
  },
  'essence-perfect-enhancement': {
    modGroups: ['DefencesPercent'],
    allowedClasses: ARMOUR_AND_OFFHAND,
  },
  'essence-greater-body': {
    modGroups: ['IncreasedLife'],
    allowedClasses: ALL_EQUIP_WITH_LIFE,
  },
  'essence-greater-abrasion': {
    modGroups: ['PhysicalDamage'],
    allowedClasses: [...MARTIAL_WEAPONS, 'quiver', 'gloves', 'ring'],
  },
  'essence-perfect-abrasion': {
    modGroups: ['PhysicalDamage'],
    allowedClasses: [...MARTIAL_WEAPONS, 'quiver', 'gloves', 'ring'],
  },
  'essence-greater-haste': {
    // In PoE 2, Greater Essence of Haste grants Attack Speed on Martial Weapons (never Sceptres/Wands).
    modGroups: ['IncreasedAttackSpeed', 'MovementVelocity'],
    allowedClasses: [...MARTIAL_WEAPONS, 'boots', 'gloves', 'quiver'],
  },
  'essence-perfect-haste': {
    modGroups: ['IncreasedAttackSpeed', 'MovementVelocity'],
    allowedClasses: [...MARTIAL_WEAPONS, 'boots', 'gloves', 'quiver'],
  },
  'essence-greater-sorcery': {
    modGroups: ['WeaponCasterDamagePrefix', 'IncreasedMana', 'IncreasedCastSpeed'],
    allowedClasses: ['wand', 'staff', 'focus', 'ring', 'amulet'],
  },
  'essence-perfect-sorcery': {
    modGroups: ['WeaponCasterDamagePrefix', 'IncreasedMana', 'IncreasedCastSpeed'],
    allowedClasses: ['wand', 'staff', 'focus', 'ring', 'amulet'],
  },
  'essence-greater-command': {
    // Guarantees "Allies in your Presence deal #% increased Damage" prefix on Sceptres (exact RePoE group: AllDamage).
    modGroups: ['AllDamage'],
    allowedClasses: ['sceptre'],
  },
  'essence-greater-electricity': {
    modGroups: ['LightningDamage', 'LightningDamagePercentage', 'LightningResistance'],
    allowedClasses: [...MARTIAL_WEAPONS, ...ARMOUR_AND_OFFHAND, 'wand', 'staff', 'ring', 'amulet', 'quiver'],
  },
  'essence-greater-flames': {
    modGroups: ['FireDamage', 'FireDamagePercentage', 'FireResistance'],
    allowedClasses: [...MARTIAL_WEAPONS, ...ARMOUR_AND_OFFHAND, 'wand', 'staff', 'ring', 'amulet', 'quiver'],
  },
  'essence-greater-ice': {
    modGroups: ['ColdDamage', 'ColdDamagePercentage', 'ColdResistance'],
    allowedClasses: [...MARTIAL_WEAPONS, ...ARMOUR_AND_OFFHAND, 'wand', 'staff', 'ring', 'amulet', 'quiver'],
  },
  'essence-greater-ruin': {
    modGroups: ['ChaosResistance', 'IncreasedChaosDamage'],
    allowedClasses: [...ARMOUR_AND_OFFHAND, 'wand', 'staff', 'ring', 'amulet', 'belt'],
  },
  'essence-greater-battle': {
    modGroups: ['CriticalStrikeChanceIncrease', 'CriticalStrikeMultiplier'],
    allowedClasses: [...MARTIAL_WEAPONS, 'gloves', 'helmet', 'quiver', 'amulet'],
  },
  'essence-perfect-battle': {
    modGroups: ['CriticalStrikeChanceIncrease', 'CriticalStrikeMultiplier'],
    allowedClasses: [...MARTIAL_WEAPONS, 'gloves', 'helmet', 'quiver', 'amulet'],
  },
};

/**
 * Normalizes poe2scout / UI league names to the exact GGG Trade 2 API league slug/name.
 * Example: "HC Conquerors of Wraeclast" -> "Hardcore Conquerors of Wraeclast".
 */
export function normalizePoE2TradeLeagueName(leagueName: string): string {
  const trimmed = (leagueName || 'Standard').trim();
  if (/^HC\s+/i.test(trimmed)) {
    return trimmed.replace(/^HC\s+/i, 'Hardcore ');
  }
  if (/^HC$/i.test(trimmed)) {
    return 'Hardcore';
  }
  return trimmed;
}
