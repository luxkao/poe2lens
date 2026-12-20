import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  calculateCraftingOdds,
  getAvailableModsForClass,
} from '../crafting/oddsCalculator';
import {
  analyzeTitleBarWindow,
  areBoxesEdgeStable,
  areBoxesStable,
  boxIoU,
  computeVisibleVideoWindow,
  detectTooltipInFrame,
  patchMeanDiff,
  sampleHeaderPatch3x3,
  smoothBox,
  smoothBoxAdaptive,
} from '../ocr/tooltipDetector';
import {
  BilingualFuzzyMatcher,
  normalizeForOcrMatch,
} from '../search/fuzzyMatcher';
import { buildOfficialPoE2TradeUrl } from '../trade/tradeUrl';
import type { CraftingDataset, CraftingModGroup, DictionaryEntry } from '../../types/poe2';

describe('Live Lens Tooltip Detector & Stability Engine', () => {
  const solidFrame = (w: number, h: number, val: number) => {
    const arr = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < arr.length; i += 4) {
      arr[i] = val;
      arr[i + 1] = val;
      arr[i + 2] = val;
      arr[i + 3] = 255;
    }
    return arr;
  };

  it('computes 3x3 box-averaged header motion patch cleanly', () => {
    const box = { x: 0.1, y: 0.1, w: 0.8, h: 0.2 };
    const p1 = sampleHeaderPatch3x3(solidFrame(80, 120, 100), 80, 120, box);
    const p2 = sampleHeaderPatch3x3(solidFrame(80, 120, 100), 80, 120, box);
    const p3 = sampleHeaderPatch3x3(solidFrame(80, 120, 145), 80, 120, box);
    expect(patchMeanDiff(p1, p2)).toBe(0);
    expect(patchMeanDiff(p1, p3)).toBeCloseTo(45, 0);
  });

  it('holds micro-jitter inside deadzone and enforces strict per-edge frozen-anchor stability', () => {
    const anchor = { x: 0.15, y: 0.22, w: 0.7, h: 0.35 };
    const microJitter = { x: 0.154, y: 0.223, w: 0.696, h: 0.352 };
    const topShifted = { x: 0.15, y: 0.26, w: 0.7, h: 0.35 };

    // Deadzone (< 0.009) prevents 1px hunting
    expect(smoothBoxAdaptive(anchor, microJitter, false)).toEqual(anchor);
    // Strict per-edge check accepts steady hold and rejects top-edge drift (prevents clipped titles!)
    expect(areBoxesEdgeStable(anchor, microJitter)).toBe(true);
    expect(areBoxesEdgeStable(anchor, topShifted)).toBe(false);
    // Temporal IoU hysteresis score
    expect(boxIoU(anchor, microJitter)).toBeGreaterThan(0.95);
    expect(boxIoU(anchor, { x: 0.5, y: 0.5, w: 0.2, h: 0.2 })).toBeLessThan(0.2);
  });

  it('detects a centered PoE 2 Unique tooltip over bright Act 2 sand without false topClipped', () => {
    const w = 144;
    const h = 200;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Bright Act 2 desert sand background (RGB 170, 150, 115)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 170;
      rgba[i + 1] = 150;
      rgba[i + 2] = 115;
      rgba[i + 3] = 255;
    }

    const setPx = (x: number, y: number, r: number, g: number, b: number) => {
      const idx = (y * w + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    };

    // Draw dark Unique tooltip body (x: 34..110, y: 42..140) with copper ornate header (y: 42..56)
    const x1 = 34;
    const x2 = 110;
    const y1 = 42;
    const headerEnd = 56;
    const y2 = 140;
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        const isBorder = x === x1 || x === x2 || y === y1 || y === y2 || y === headerEnd;
        if (isBorder) {
          setPx(x, y, 195, 118, 58); // Copper/gold border
        } else if (y < headerEnd) {
          setPx(x, y, 92, 46, 22); // Ornate Unique header fill
        } else {
          setPx(x, y, 12, 12, 16); // Dark tooltip body
        }
      }
    }
    // Draw a centered title text line inside the header (y: 47..51)
    for (let x = 48; x <= 96; x += 3) {
      for (let y = 47; y <= 51; y++) {
        setPx(x, y, 224, 128, 62);
      }
    }

    const detected = detectTooltipInFrame(rgba, w, h);
    expect(detected).not.toBeNull();
    expect(detected!.rarityHint).toBe('unique');
    expect(detected!.topClipped).toBe(false);
  });

  it('analyzeTitleBarWindow rejects blank walls/screens and detects Unique title text inside the bar', () => {
    // 1. Blank bright wall & pitch-black screen must NOT trigger auto-scan
    const blankWall = solidFrame(160, 32, 180);
    expect(analyzeTitleBarWindow(blankWall, 160, 32).hasText).toBe(false);
    const darkScreen = solidFrame(160, 32, 6);
    expect(analyzeTitleBarWindow(darkScreen, 160, 32).hasText).toBe(false);

    // 2. Synthetic copper Unique title bar with high-contrast letter strokes
    const w = 160;
    const h = 32;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) {
      rgba[p * 4] = 52;
      rgba[p * 4 + 1] = 28;
      rgba[p * 4 + 2] = 16;
      rgba[p * 4 + 3] = 255;
    }
    for (let y = 10; y <= 20; y++) {
      for (let x = 28; x <= 132; x += 4) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 232;
        rgba[idx + 1] = 132;
        rgba[idx + 2] = 54;
      }
    }
    const analysis = analyzeTitleBarWindow(rgba, w, h);
    expect(analysis.hasText).toBe(true);
    expect(analysis.rarityHint).toBe('unique');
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
    }, 'ja');
    expect(jaMatcher.matchOcrOutput('神のオーブ', ['神のオーブ'])[0]?.entry.en).toBe('Divine Orb');
    // Non-PT languages must NOT leak PT-BR fallback names for unmapped entries
    expect(jaMatcher.getLocalizedName('uniq-ingenuity', '')).toBe('Ingenuity');

    // Exact 3-character skill gems (e.g. "Arc") match accurately without substring hallucinations
    const shortMatcher = new BilingualFuzzyMatcher([
      ...sampleEntries,
      {
        id: 'g-arc',
        en: 'Arc',
        pt: 'Arco Voltaico',
        category: 'skill_gem',
        descriptionEn: 'Chaining lightning spell.',
      },
      {
        id: 'sg-rime',
        en: 'Rime',
        pt: 'Geada',
        category: 'support_gem',
        descriptionEn: 'Chill support.',
      },
      {
        id: 'sg-salvo',
        en: 'Salvo',
        pt: 'Salvo',
        category: 'support_gem',
        descriptionEn: 'Projectile support.',
      },
      {
        id: 'c-scroll-of-wisdom',
        en: 'Scroll of Wisdom',
        pt: 'Pergaminho de Sabedoria',
        category: 'currency',
        descriptionEn: 'Identifies an item.',
      },
    ]);
    expect(shortMatcher.matchOcrOutput('ARC', ['ARC'])[0]?.entry.en).toBe('Arc');
    // Body stopwords & 1-edit noisy fragments ("cada", "sala") must NEVER hallucinate short Support Gems!
    expect(
      shortMatcher.matchOcrOutput('POR CADA 20 DE FURIA TOTAL GASTOS', [
        'POR CADA 20 DE FURIA TOTAL GASTOS',
      ])
    ).toHaveLength(0);
    expect(shortMatcher.matchOcrOutput('STE SALA', ['STE SALA'])).toHaveLength(0);
    // Title appearing past line 5 (after noisy top-border lines) must STILL match cleanly!
    const deepLines = ['Ns ho NI', 'ARN ms', 'AE e', 'RCE Bi', 'SS lola', 'PERGAMINHO DE SABEDORIA'];
    expect(shortMatcher.matchOcrOutput(deepLines.join('\n'), deepLines)[0]?.entry.en).toBe(
      'Scroll of Wisdom'
    );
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

  it('honors blockedTags and merges split tier buckets for the same mod on a base', () => {
    const splitMods: CraftingModGroup[] = [
      {
        id: 'cs-t1',
        modGroup: 'IncreasedCastSpeed',
        slot: 'suffix',
        labelEn: '#% increased Cast Speed',
        labelPt: '#% Velocidade de Conjuração',
        tags: ['Caster', 'Speed'],
        applicableClasses: ['wand'],
        spawnTags: ['wand'],
        tiers: [
          { tier: 1, nameEn: 'T1', namePt: 'T1', minIlvl: 80, weight: 250, statEn: '30% Cast Speed', statPt: '30%' },
        ],
      },
      {
        id: 'cs-t2',
        modGroup: 'IncreasedCastSpeed',
        slot: 'suffix',
        labelEn: '#% increased Cast Speed',
        labelPt: '#% Velocidade de Conjuração',
        tags: ['Caster', 'Speed'],
        applicableClasses: ['wand', 'focus'],
        spawnTags: ['wand', 'focus'],
        tiers: [
          { tier: 1, nameEn: 'T2', namePt: 'T2', minIlvl: 65, weight: 500, statEn: '24% Cast Speed', statPt: '24%' },
        ],
      },
      {
        id: 'blocked-on-wand',
        modGroup: 'StaffOnly',
        slot: 'prefix',
        labelEn: '+5 to Level of all Spell Skills',
        labelPt: '+5 Magias',
        tags: ['Caster'],
        applicableClasses: ['staff'],
        spawnTags: ['weapon'],
        blockedTags: ['wand'],
        tiers: [
          { tier: 1, nameEn: 'T1', namePt: 'T1', minIlvl: 80, weight: 100, statEn: '+5', statPt: '+5' },
        ],
      },
    ];

    const wandMods = getAvailableModsForClass(splitMods, 'wand', 82, undefined, ['wand', 'weapon']);
    expect(wandMods).toHaveLength(1);
    expect(wandMods[0].group.modGroup).toBe('IncreasedCastSpeed');
    expect(wandMods[0].availableTiers).toHaveLength(2);
    expect(wandMods[0].availableTiers[0].tier).toBe(1);
    expect(wandMods[0].availableTiers[0].minIlvl).toBe(80);
    expect(wandMods[0].availableTiers[1].tier).toBe(2);
    expect(wandMods[0].totalGroupWeight).toBe(750);
  });

  it('enforces zero pre-1.0 / cross-class leakage on live Patch 1.0.0 crafting-mods.json', () => {
    const raw = fs.readFileSync(
      path.resolve(process.cwd(), 'public/data/crafting-mods.json'),
      'utf8'
    );
    const dataset = JSON.parse(raw) as CraftingDataset;

    const wandClass = dataset.itemClasses.find((c) => c.id === 'wand');
    const attunedWand = wandClass?.bases.find((b) => b.en === 'Attuned Wand');
    expect(attunedWand).toBeDefined();

    const wandMods = getAvailableModsForClass(
      dataset.modGroups,
      'wand',
      82,
      undefined,
      attunedWand?.tags
    );

    // Patch 1.0.0: NO +5 Spell Skills anywhere on Wand
    const plusFiveOnWand = wandMods.filter((m) =>
      m.availableTiers.some((t) => /\+5 to Level of all/i.test(t.statEn))
    );
    expect(plusFiveOnWand).toHaveLength(0);

    // Patch 1.0.0: +4 Lightning Spell Skills and +3 All Spell Skills are PREFIXES on Wand
    const lightningSkills = wandMods.find((m) =>
      m.group.labelEn.includes('Lightning Spell Skills')
    );
    expect(lightningSkills?.group.slot).toBe('prefix');
    expect(lightningSkills?.availableTiers[0].statEn).toContain('+4');

    const allSpellSkills = wandMods.find((m) =>
      m.group.labelEn.includes('Level of all Spell Skills')
    );
    expect(allSpellSkills?.group.slot).toBe('prefix');
    expect(allSpellSkills?.availableTiers[0].statEn).toContain('+3');

    // Focus has clean Energy Shield prefix pool
    const focusClass = dataset.itemClasses.find((c) => c.id === 'focus');
    const tasalianFocus = focusClass?.bases.find((b) => b.en === 'Tasalian Focus');
    const focusPrefixes = getAvailableModsForClass(
      dataset.modGroups,
      'focus',
      82,
      'prefix',
      tasalianFocus?.tags
    );
    expect(focusPrefixes.some((m) => m.group.modGroup === 'DefencesPercent')).toBe(true);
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

  it('encodes rarity and minIlvl filters for rare crafting bases', () => {
    const url = buildOfficialPoE2TradeUrl({
      leagueName: 'Conquerors of Wraeclast',
      itemNameEn: 'Attuned Wand',
      baseTypeEn: 'Attuned Wand',
      rarity: 'rare',
      minIlvl: 80,
    });
    const decoded = decodeURIComponent(url.split('?q=')[1] ?? '');
    const payload = JSON.parse(decoded);
    expect(payload.query.type).toBe('Attuned Wand');
    expect(payload.query.filters.type_filters.filters.rarity.option).toBe('rare');
    expect(payload.query.filters.type_filters.filters.ilvl.min).toBe(80);
    expect(payload.query.filters.misc_filters.filters.corrupted.option).toBe('false');
    expect(payload.query.filters.misc_filters.filters.mirrored.option).toBe('false');
  });
});
