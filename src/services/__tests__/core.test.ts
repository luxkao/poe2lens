import { describe, expect, it } from 'vitest';
import {
  calculateCraftingOdds,
  getAvailableModsForClass,
} from '../crafting/oddsCalculator';
import {
  computeFrameDiff,
  FrameStabilityTracker,
} from '../ocr/frameStability';
import {
  areBoxesStable,
  computeVisibleVideoWindow,
  smoothBox,
} from '../ocr/tooltipDetector';
import {
  BilingualFuzzyMatcher,
  normalizeForOcrMatch,
} from '../search/fuzzyMatcher';
import { buildOfficialPoE2TradeUrl } from '../trade/tradeUrl';
import type { CraftingModGroup, DictionaryEntry } from '../../types/poe2';

describe('FrameStabilityTracker (Zero-Click Scanner)', () => {
  const solidFrame = (val: number) => {
    const arr = new Uint8ClampedArray(64 * 4);
    for (let i = 0; i < arr.length; i += 4) {
      arr[i] = val;
      arr[i + 1] = val;
      arr[i + 2] = val;
      arr[i + 3] = 255;
    }
    return arr;
  };

  it('computes mean luminance diff accurately', () => {
    expect(computeFrameDiff(solidFrame(100), solidFrame(100))).toBe(0);
    expect(computeFrameDiff(solidFrame(100), solidFrame(150))).toBeCloseTo(50, 1);
  });

  it('triggers scan automatically after >= 350ms of stable frames and waits for movement', () => {
    const tracker = new FrameStabilityTracker({
      diffThreshold: 10,
      rearmMovementThreshold: 18,
      stableDurationMs: 350,
      cooldownMs: 1000,
    });

    const f1 = solidFrame(80);
    expect(tracker.pushFrame(f1, 1000).shouldScan).toBe(false);
    expect(tracker.pushFrame(solidFrame(82), 1200).state).toBe('stabilizing');
    expect(tracker.pushFrame(solidFrame(81), 1400).shouldScan).toBe(false);

    const ready = tracker.pushFrame(solidFrame(82), 1600);
    expect(ready.shouldScan).toBe(true);
    expect(ready.state).toBe('ready');

    const waiting = tracker.pushFrame(solidFrame(82), 2500);
    expect(waiting.shouldScan).toBe(false);
    expect(waiting.state).toBe('waiting_movement');

    const moved = tracker.pushFrame(solidFrame(160), 2700);
    expect(moved.state).toBe('moving');
  });
});

describe('BilingualFuzzyMatcher (Multi-Language → EN + OCR Noise)', () => {
  const sampleEntries: DictionaryEntry[] = [
    {
      id: 'curr-divine-orb',
      en: 'Divine Orb',
      pt: 'Orbe Divino',
      category: 'currency',
      descriptionEn: 'Randomises explicit modifier values.',
    },
    {
      id: 'uniq-ingenuity',
      en: 'Ingenuity',
      pt: 'Engenhosidade',
      category: 'unique',
      baseTypeEn: 'Utility Belt',
      descriptionEn: 'Amplifies equipped ring bonuses.',
    },
    {
      id: 'omen-whittling',
      en: 'Omen of Whittling',
      pt: 'Presságio do Entalhe',
      category: 'currency',
      descriptionEn: 'Next Chaos Orb removes the lowest-level modifier.',
    },
  ];

  it('normalizes OCR confusion characters (0/O, 1/i, diacritics) while preserving Unicode', () => {
    expect(normalizeForOcrMatch('0rbe D1v1no')).toBe('orbe divino');
    expect(normalizeForOcrMatch('Presságio do Entalhe')).toBe('pressagio do entalhe');
    expect(normalizeForOcrMatch('Божественная сфера')).toBe('божественная сфера');
    expect(normalizeForOcrMatch('神のオーブ')).toBe('神のオーブ');
  });

  it('matches noisy PT-BR and EN OCR tooltip lines', () => {
    const matcher = new BilingualFuzzyMatcher(sampleEntries);
    const ptHits = matcher.matchOcrOutput('Engenhos1dade\nCinto Utilitario', [
      'Engenhos1dade',
      'Cinto Utilitario',
    ]);
    expect(ptHits[0]?.entry.id).toBe('uniq-ingenuity');

    const enHits = matcher.matchOcrOutput('Omen of Wh1ttling', ['Omen of Wh1ttling']);
    expect(enHits[0]?.entry.id).toBe('omen-whittling');
  });

  it('matches non-Latin localized names (Russian / Japanese → English)', () => {
    const ruMatcher = new BilingualFuzzyMatcher(sampleEntries, {
      'curr-divine-orb': 'Божественная сфера',
    });
    expect(ruMatcher.search('Божественная')[0]?.entry.en).toBe('Divine Orb');

    const jaMatcher = new BilingualFuzzyMatcher(sampleEntries, {
      'curr-divine-orb': '神のオーブ',
    });
    expect(jaMatcher.matchOcrOutput('神のオーブ', ['神のオーブ'])[0]?.entry.en).toBe('Divine Orb');
  });
  it('matches noisy TV OCR headers with decorative border junk and Ç->G / J->I confusions', () => {
    const tvEntries: DictionaryEntry[] = [
      ...sampleEntries,
      {
        id: 'u-tangletongue',
        en: 'Tangletongue',
        pt: 'Enrolíngua',
        category: 'unique',
        baseTypeEn: 'Forked Spear',
        descriptionEn: 'Unique Forked Spear.',
      },
      {
        id: 'g-lightning-spear',
        en: 'Lightning Spear',
        pt: 'Lança Relampejante',
        category: 'skill_gem',
        descriptionEn: 'Skill gem.',
      },
    ];
    const tvMatcher = new BilingualFuzzyMatcher(tvEntries);
    const hit1 = tvMatcher.matchOcrOutput('» / ENROLÍNGUAS o ro\nLANÇA BIFURCADA', [
      '» / ENROLÍNGUAS o ro',
      'LANÇA BIFURCADA',
    ]);
    expect(hit1[0]?.entry.en).toBe('Tangletongue');

    const hit2 = tvMatcher.matchOcrOutput('VIE LANGA RELAMPEIANTE oo', [
      'VIE LANGA RELAMPEIANTE oo',
    ]);
    expect(hit2[0]?.entry.en).toBe('Lightning Spear');
  });

  it('projects portrait object-cover viewport and digital zoom accurately into video pixels', () => {
    // 1920x1080 landscape stream inside a 400x800 portrait phone screen (aspect 0.5)
    const win1x = computeVisibleVideoWindow(1920, 1080, 400, 800, 1);
    expect(win1x.sh).toBeCloseTo(1080, 1);
    expect(win1x.sw).toBeCloseTo(540, 1);
    expect(win1x.sx).toBeCloseTo(690, 1);

    const win2x = computeVisibleVideoWindow(1920, 1080, 400, 800, 2);
    expect(win2x.sw).toBeCloseTo(270, 1);
    expect(win2x.sh).toBeCloseTo(540, 1);
  });

  it('resolves Unique over Base Type via rarityHint + baseTypeEn cross-match and guards Quest items', () => {
    const entries: DictionaryEntry[] = [
      ...sampleEntries,
      {
        id: 'b-wrapped-sandals',
        en: 'Wrapped Sandals',
        pt: 'Sandálias Amarradas',
        category: 'base',
        descriptionEn: 'Base boots.',
      },
      {
        id: 'u-wanderlust',
        en: 'Wanderlust',
        pt: 'Sede de Viajar',
        category: 'unique',
        baseTypeEn: 'Wrapped Sandals',
        descriptionEn: 'Unique Wrapped Sandals.',
      },
      {
        id: 'quest-shark-fin',
        en: 'Shark Fin',
        pt: 'Barbatana de Tubarão',
        category: 'quest',
        descriptionEn: 'Quest item.',
      },
    ];
    const matcher = new BilingualFuzzyMatcher(entries);

    // Even with noisy line 1, Unique rarityHint + Base line resolves Wanderlust (NOT Wrapped Sandals)
    const uniqueHit = matcher.matchOcrOutput(
      'ASEDEIDE VIAJAR\nSANDÁLIAS AMARRADAS',
      ['ASEDEIDE VIAJAR', 'SANDÁLIAS AMARRADAS'],
      'unique'
    );
    expect(uniqueHit[0]?.entry.en).toBe('Wanderlust');
    expect(uniqueHit[0]?.entry.category).toBe('unique');

    // Known quest item resolves cleanly as quest
    const questHit = matcher.matchOcrOutput(
      'BARBATANA DE TUBARÃO\nITEM DE MISSÃO',
      ['BARBATANA DE TUBARÃO', 'ITEM DE MISSÃO'],
      'quest'
    );
    expect(questHit[0]?.entry.en).toBe('Shark Fin');
    expect(questHit[0]?.entry.category).toBe('quest');

    // Unknown quest item never hallucinates an unrelated trade item
    const unknownQuest = matcher.matchOcrOutput(
      'ORBE DE ALGO DESCONHECIDO\nITEM DE MISSÃO',
      ['ORBE DE ALGO DESCONHECIDO', 'ITEM DE MISSÃO'],
      'quest'
    );
    expect(unknownQuest).toHaveLength(0);
  });

  it('evaluates tooltip box stability for zero-click auto-lock and snaps on large jumps', () => {
    const a = { x: 0.2, y: 0.3, w: 0.5, h: 0.35 };
    const steady = { x: 0.21, y: 0.305, w: 0.51, h: 0.36 };
    const jumped = { x: 0.45, y: 0.12, w: 0.48, h: 0.32 };

    expect(areBoxesStable(a, steady)).toBe(true);
    expect(areBoxesStable(a, jumped)).toBe(false);
    expect(smoothBox(a, jumped, 0.65)).toEqual(jumped);
  });
});

describe('Crafting Odds Calculator (PoE 2)', () => {
  const modGroups: CraftingModGroup[] = [
    {
      id: 'spell-dmg',
      modGroup: 'SpellDamage',
      slot: 'prefix',
      labelEn: '#% increased Spell Damage',
      labelPt: '#% Dano Mágico',
      tags: ['Caster'],
      applicableClasses: ['wand'],
      tiers: [
        { tier: 1, nameEn: 'Runic', namePt: 'Rúnico', minIlvl: 82, weight: 200, statEn: '100%', statPt: '100%' },
        { tier: 2, nameEn: 'Glyphic', namePt: 'Glífico', minIlvl: 70, weight: 800, statEn: '80%', statPt: '80%' },
      ],
    },
    {
      id: 'plus-lightning',
      modGroup: 'GemLevelLightning',
      slot: 'suffix',
      labelEn: '+# Lightning Skills',
      labelPt: '+# Magias de Raio',
      tags: ['Lightning', 'Caster'],
      applicableClasses: ['wand'],
      tiers: [
        { tier: 1, nameEn: 'of the Tempest', namePt: 'da Tempestade', minIlvl: 81, weight: 200, statEn: '+5', statPt: '+5' },
        { tier: 2, nameEn: 'of the Storm', namePt: 'da Tormenta', minIlvl: 70, weight: 800, statEn: '+4', statPt: '+4' },
      ],
    },
  ];

  it('filters tiers by ilvl and computes pool probabilities accurately', () => {
    const mods75 = getAvailableModsForClass(modGroups, 'wand', 75);
    const odds = calculateCraftingOdds({
      allClassMods: mods75,
      selectedTargetKeys: new Set(['group:plus-lightning']),
      specialModifier: null,
    });
    expect(odds.totalPoolWeight).toBe(1600);
    expect(odds.targetWeight).toBe(800);
    expect(odds.probabilityPercent).toBe(50);
    expect(odds.averageAttempts).toBe(2);
  });

  it('restricts pool when simulating Omen of Dextral Exaltation (suffix only)', () => {
    const mods82 = getAvailableModsForClass(modGroups, 'wand', 82);
    const odds = calculateCraftingOdds({
      allClassMods: mods82,
      selectedTargetKeys: new Set(['tier:plus-lightning:1']),
      specialModifier: {
        id: 'omen-dextral',
        kind: 'omen',
        en: 'Omen of Dextral Exaltation',
        pt: 'Presságio da Exaltação Dextral',
        descriptionEn: 'Suffixes only',
        effect: { restrictSlot: 'suffix' },
      },
    });
    expect(odds.totalPoolWeight).toBe(1000);
    expect(odds.probabilityPercent).toBe(20);
    expect(odds.averageAttempts).toBe(5);
  });

  it('filters mod groups by base spawnTags when a specific base is selected', () => {
    const taggedMods: CraftingModGroup[] = [
      { ...modGroups[0], spawnTags: ['int_armour'] },
      { ...modGroups[1], spawnTags: ['str_armour'] },
    ];
    const esOnly = getAvailableModsForClass(
      taggedMods,
      'wand',
      82,
      undefined,
      ['int_armour', 'boots']
    );
    expect(esOnly.map((m) => m.group.id)).toEqual(['spell-dmg']);
  });
});

describe('Official PoE 2 Trade URL Builder', () => {
  it('always points exclusively to pathofexile.com/trade2/search/poe2/', () => {
    const url = buildOfficialPoE2TradeUrl({
      leagueName: 'Conquerors of Wraeclast',
      itemNameEn: 'Ingenuity',
      baseTypeEn: 'Utility Belt',
      isUnique: true,
    });
    expect(url).toContain(
      'https://www.pathofexile.com/trade2/search/poe2/Conquerors%20of%20Wraeclast?q='
    );
    expect(url).toContain(encodeURIComponent('"name":"Ingenuity"'));
  });
});
