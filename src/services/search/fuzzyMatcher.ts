import Fuse from 'fuse.js';
import type { DictionaryCategory, DictionaryEntry, GameLanguageCode } from '../../types/poe2';
import type { DetectedTooltipHint } from '../ocr/tooltipDetector';

const QUEST_TEXT_MARKERS = [
  'item de missao',
  'quest item',
  'objeto de mision',
  'questgegenstand',
  'objet de quete',
  'предмет задания',
  'クエストアイテム',
];

const UI_NOISE_LINES = new Set([
  'item de missao',
  'quest item',
  'objeto de mision',
  'equipado',
  'equipped',
  'desequipar',
  'unequip',
  'inspecionar',
  'inspect',
  'jogo pausado',
  'game paused',
  'equipar',
  'resgatar do bau',
  'comparar',
  'ataque',
  'attack',
  'spell',
  'magia',
]);

/**
 * Common tooltip body words / prepositions (PT-BR & EN) that must never match as standalone
 * 1-word item names when scanning noisy TV frames.
 */
const BODY_STOPWORDS = new Set([
  'cada',
  'para',
  'com',
  'por',
  'que',
  'dos',
  'das',
  'uma',
  'nao',
  'sao',
  'dano',
  'fisico',
  'qualidade',
  'nivel',
  'custo',
  'mana',
  'ataque',
  'ataques',
  'segundo',
  'chance',
  'golpe',
  'critico',
  'requer',
  'equipar',
  'resgatar',
  'comparar',
  'tamanho',
  'pilha',
  'furia',
  'total',
  'gastos',
  'presenca',
  'inteligencia',
  'habilidade',
  'habilidades',
  'aumentada',
  'inimigos',
  'item',
  'base',
  'vida',
  'energia',
  'escudo',
  'raro',
  'rara',
  'magico',
  'unico',
  'unica',
  'grande',
  'explodir',
  'sala',
  'area',
  'damage',
  'level',
  'quality',
  'requires',
  'physical',
  'critical',
  'attack',
  'attacks',
  'second',
  'cost',
  'stack',
  'size',
]);

export function hasQuestTextMarker(text: string): boolean {
  const norm = normalizeForOcrMatch(text);
  return QUEST_TEXT_MARKERS.some((marker) => norm.includes(marker));
}

interface IndexedDictionaryEntry extends DictionaryEntry {
  localizedName: string;
  locNormalized: string;
  enNormalized: string;
  locSkeleton: string;
  enSkeleton: string;
  locCompact: string;
  enCompact: string;
}

export interface FuzzyMatchResult {
  entry: DictionaryEntry;
  localizedName: string;
  score: number; // 0 = exact match, 1 = worst
  confidence: number; // 0..100
  matchedText: string;
}

/**
 * Normalizes OCR noise across Latin, Cyrillic, and Japanese scripts:
 * - Strips Latin combining diacritics while preserving Japanese dakuten/handakuten via NFC
 * - Fixes Latin OCR digit/letter confusions inside words (0 -> o, 1 -> i, 5 -> s)
 * - Preserves Unicode letters/numbers (\p{L}\p{N})
 */
export function normalizeForOcrMatch(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/(?<=[a-z])0(?=[a-z])/g, 'o')
    .replace(/^0(?=[a-z]{2,})/g, 'o')
    .replace(/(?<=[a-z])1(?=[a-z])/g, 'i')
    .replace(/(?<=[a-z])5(?=[a-z])/g, 's')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Aggressive TV-font OCR skeleton unifying frequent visual lookalikes:
 * 1/l/j -> i, 0 -> o, g -> c (TV font renders Ç as G, e.g. LANÇA -> LANGA).
 */
function toOcrSkeleton(normalized: string): string {
  return normalized
    .replace(/[1lj]/g, 'i')
    .replace(/0/g, 'o')
    .replace(/g/g, 'c');
}

function toCompact(skeleton: string): string {
  return skeleton.replace(/[\s'-]+/g, '');
}

/**
 * Fast bounded Levenshtein distance for verifying OCR substrings accurately.
 */
function levenshtein(a: string, b: string, maxDist = 4): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

export class BilingualFuzzyMatcher {
  private readonly entries: IndexedDictionaryEntry[];
  private readonly entriesById: Map<string, IndexedDictionaryEntry>;
  private fuse: Fuse<IndexedDictionaryEntry> | null = null;

  constructor(
    entries: DictionaryEntry[],
    localizedNames?: Record<string, string>,
    gameLang?: GameLanguageCode
  ) {
    const allowPtFallback = !gameLang || gameLang === 'pt-BR';
    this.entries = entries.map((entry) => {
      const localizedName =
        localizedNames?.[entry.id] ?? (allowPtFallback ? entry.pt : entry.en) ?? entry.en;
      const locNormalized = normalizeForOcrMatch(localizedName);
      const enNormalized = normalizeForOcrMatch(entry.en);
      const locSkeleton = toOcrSkeleton(locNormalized);
      const enSkeleton = toOcrSkeleton(enNormalized);
      return {
        ...entry,
        localizedName,
        locNormalized,
        enNormalized,
        locSkeleton,
        enSkeleton,
        locCompact: toCompact(locSkeleton),
        enCompact: toCompact(enSkeleton),
      };
    });

    this.entriesById = new Map(this.entries.map((e) => [e.id, e]));
  }

  /** Lazily build the Fuse.js index on first fuzzy query to keep initial app startup instant. */
  private getFuse(): Fuse<IndexedDictionaryEntry> {
    if (!this.fuse) {
      this.fuse = new Fuse(this.entries, {
        includeScore: true,
        threshold: 0.38,
        ignoreLocation: true,
        minMatchCharLength: 3,
        keys: [
          { name: 'en', weight: 0.28 },
          { name: 'localizedName', weight: 0.28 },
          { name: 'enNormalized', weight: 0.14 },
          { name: 'locNormalized', weight: 0.14 },
          { name: 'enSkeleton', weight: 0.08 },
          { name: 'locSkeleton', weight: 0.08 },
        ],
      });
    }
    return this.fuse;
  }

  public getLocalizedName(entryId: string, fallback: string): string {
    return this.entriesById.get(entryId)?.localizedName ?? fallback;
  }

  public search(
    query: string,
    options: { category?: DictionaryCategory | 'all'; limit?: number } = {}
  ): FuzzyMatchResult[] {
    const trimmed = query.trim();
    const limit = options.limit ?? 35;
    const category = options.category ?? 'all';

    if (!trimmed) {
      const filtered = (
        category === 'all'
          ? this.entries
          : this.entries.filter((e) => e.category === category)
      ).slice(0, limit);

      return filtered.map((entry) => ({
        entry,
        localizedName: entry.localizedName,
        score: 0,
        confidence: 100,
        matchedText: entry.en,
      }));
    }

    const normalized = normalizeForOcrMatch(trimmed);
    const rawResults = this.getFuse().search(normalized || trimmed);

    const filtered = rawResults.filter((r) =>
      category === 'all' ? true : r.item.category === category
    );

    return filtered.slice(0, limit).map((r) => {
      const score = r.score ?? 0.5;
      return {
        entry: r.item,
        localizedName: r.item.localizedName,
        score,
        confidence: Math.max(1, Math.min(100, Math.round((1 - score) * 100))),
        matchedText: trimmed,
      };
    });
  }

  /**
   * Matches multi-line TV OCR output against the PoE 2 multilingual dictionary.
   * - Accepts optional `rarityHint` from the visual border detector ('unique', 'quest', 'gem', etc.)
   * - Extracts clean word sliding windows (1..4 words) from the top title lines so decorative
   *   border noise at the left/right edges never ruins a match.
   * - Prevents Quest Items from ever hallucinating random trade items.
   * - Cross-matches Unique items via `baseTypeEn` when the copper Unique border is detected
   *   alongside a recognizable base item line (e.g. "Sede de Viajar" + "Sandálias Amarradas" -> Wanderlust).
   */
  public matchOcrOutput(
    rawText: string,
    lines: string[],
    rarityHint?: DetectedTooltipHint
  ): FuzzyMatchResult[] {
    const explicitQuestText = hasQuestTextMarker(rawText);
    const isQuestHint = rarityHint === 'quest' || explicitQuestText;
    const isUniqueTooltip = rarityHint === 'unique';

    const candidates: Array<{ text: string; lineRank: number }> = [];
    const seen = new Set<string>();

    const addCandidate = (text: string, lineRank: number) => {
      const norm = normalizeForOcrMatch(text);
      if (
        norm.length < 3 ||
        norm.length > 56 ||
        seen.has(norm) ||
        UI_NOISE_LINES.has(norm) ||
        BODY_STOPWORDS.has(norm)
      ) {
        return;
      }
      seen.add(norm);
      candidates.push({ text: norm, lineRank });
    };

    // Scan up to 12 OCR lines so decorative top-edge artifacts never push the real title line out!
    const topLines = lines.slice(0, 12);
    topLines.forEach((line, idx) => {
      const norm = normalizeForOcrMatch(line);
      if (!norm || UI_NOISE_LINES.has(norm)) return;
      addCandidate(norm, idx);

      // Generate 1..4 word sliding windows to strip decorative border/icon artifacts
      const words = norm.split(' ').filter((w) => w.length >= 2);
      for (let win = Math.min(4, words.length); win >= 1; win--) {
        for (let start = 0; start <= words.length - win; start++) {
          const phrase = words.slice(start, start + win).join(' ');
          if (phrase.length >= 3) {
            addCandidate(phrase, idx);
          }
        }
      }
    });

    // Adjacent line pairs (2-line wrapped titles)
    for (let i = 0; i < Math.min(topLines.length - 1, 5); i++) {
      addCandidate(`${topLines[i]} ${topLines[i + 1]}`, i);
    }

    if (candidates.length === 0 && rawText.trim().length >= 3) {
      addCandidate(rawText, 0);
    }

    const candidateEntries = explicitQuestText
      ? this.entries.filter((e) => e.category === 'quest')
      : this.entries;

    const bestById = new Map<string, FuzzyMatchResult>();

    for (const { text: candidate, lineRank } of candidates) {
      const candSkel = toOcrSkeleton(candidate);
      const candCompact = toCompact(candSkel);
      const linePenalty = Math.min(0.08, lineRank * 0.014);

      // 1) Fast skeleton & bounded-Levenshtein pass across PoE 2 entries (handles Ç->G, J->I, O->G, missing spaces)
      //    Short targets (<=6 chars, e.g. "Arc", "Pin", "Tear", "Geada", "Salvo") REQUIRE exact match (dist === 0)
      //    so noisy body fragments ("cada", "sala", "rara") can NEVER hallucinate random gems!
      for (const entry of candidateEntries) {
        const targets = [entry.locCompact, entry.enCompact];
        for (const target of targets) {
          if (target.length < 3) continue;
          const lenDiff = Math.abs(candCompact.length - target.length);
          const maxEdits =
            target.length <= 6
              ? 0
              : target.length <= 9
              ? 1
              : Math.min(3, Math.floor(target.length * 0.25));
          if (lenDiff > maxEdits) continue;

          const dist = candCompact === target ? 0 : levenshtein(candCompact, target, maxEdits);
          if (dist <= maxEdits) {
            const editRatio = dist / Math.max(target.length, candCompact.length);
            const score = Math.min(0.32, editRatio * 0.85 + linePenalty);
            if (score > 0.30) continue;
            const prev = bestById.get(entry.id);
            if (!prev || score < prev.score) {
              bestById.set(entry.id, {
                entry,
                localizedName: entry.localizedName,
                score,
                confidence: Math.max(70, Math.min(99, Math.round((1 - score) * 100))),
                matchedText: candidate,
              });
            }
          }
        }
      }

      // 2) Tight Fuse.js fallback on longer phrases (>= 7 chars, never allowed to hallucinate short or weak hits!)
      if (!explicitQuestText && candidate.length >= 7) {
        const fuseHits = this.getFuse().search(candidate, { limit: 3 });
        for (const hit of fuseHits) {
          const baseScore = hit.score ?? 0.6;
          if (baseScore > 0.21) continue;
          // Reject short-word substring hallucinations (e.g. "ataque" matching "ataque-surpresa")
          const bestLenRatio = Math.max(
            Math.min(candCompact.length, hit.item.locCompact.length) /
              Math.max(1, candCompact.length, hit.item.locCompact.length),
            Math.min(candCompact.length, hit.item.enCompact.length) /
              Math.max(1, candCompact.length, hit.item.enCompact.length)
          );
          if (bestLenRatio < 0.76) continue;
          const score = Math.min(0.30, baseScore + linePenalty + 0.04);
          if (score > 0.28) continue;
          const prev = bestById.get(hit.item.id);
          if (!prev || score < prev.score) {
            bestById.set(hit.item.id, {
              entry: hit.item,
              localizedName: hit.item.localizedName,
              score,
              confidence: Math.max(72, Math.min(96, Math.round((1 - score) * 100))),
              matchedText: candidate,
            });
          }
        }
      }
    }

    // 3) Unique + BaseType cross-match:
    // If we saw a copper Unique header AND matched a Base item (e.g. "Wrapped Sandals" on line 2),
    // check all PoE 2 Uniques built on that base against any title text in the header!
    const onMatchedBaseUniqueIds = new Set<string>();
    if (isUniqueTooltip) {
      const matchedBases = Array.from(bestById.values()).filter(
        (m) => m.entry.category === 'base'
      );
      for (const baseHit of matchedBases) {
        const baseEnLower = baseHit.entry.en.toLowerCase();
        const uniquesOnBase = this.entries.filter(
          (e) => e.category === 'unique' && e.baseTypeEn?.toLowerCase() === baseEnLower
        );
        if (uniquesOnBase.length === 0) continue;

        for (const u of uniquesOnBase) {
          onMatchedBaseUniqueIds.add(u.id);
        }

        // If only 1 unique exists on this PoE 2 base and no unique on it matched yet, promote it directly!
        if (uniquesOnBase.length === 1 && !bestById.has(uniquesOnBase[0].id)) {
          const u = uniquesOnBase[0];
          const inferredScore = Math.min(0.2, baseHit.score + 0.06);
          bestById.set(u.id, {
            entry: u,
            localizedName: u.localizedName,
            score: inferredScore,
            confidence: Math.max(80, Math.min(96, Math.round((1 - inferredScore) * 100))),
            matchedText: baseHit.matchedText,
          });
        } else {
          // Multiple uniques share this base: do a relaxed match against ALL header candidates
          for (const u of uniquesOnBase) {
            const targets = [u.locCompact, u.enCompact];
            for (const { text: cand } of candidates) {
              const candCompact = toCompact(toOcrSkeleton(cand));
              for (const target of targets) {
                if (target.length < 4) continue;
                const maxEdits = Math.min(5, Math.ceil(target.length * 0.42));
                const dist = levenshtein(candCompact, target, maxEdits);
                if (dist <= maxEdits) {
                  const ratio = dist / Math.max(target.length, candCompact.length);
                  const score = Math.min(0.22, ratio * 0.6);
                  const prev = bestById.get(u.id);
                  if (!prev || score < prev.score) {
                    bestById.set(u.id, {
                      entry: u,
                      localizedName: u.localizedName,
                      score,
                      confidence: Math.max(78, Math.min(98, Math.round((1 - score) * 100))),
                      matchedText: cand,
                    });
                  }
                }
              }
            }
          }
        }
      }
    }

    // Prefer Unique/Quest/Currency/Gem/Notable over generic Base when both appear in the tooltip header
    const categoryPriority: Record<DictionaryCategory, number> = {
      unique: 0,
      quest: 1,
      currency: 1,
      skill_gem: 2,
      support_gem: 2,
      keystone: 2,
      notable: 2,
      base: 3,
    };

    const uniqueBonus = isUniqueTooltip ? 0.16 : 0.08;
    const questBonus = isQuestHint ? 0.14 : 0;
    const gemBonus = rarityHint === 'gem' ? 0.04 : 0;

    // Hard Rarity Compatibility Guard:
    // - A copper Unique banner must NEVER return a weak fuzzy Support/Skill Gem or Notable!
    // - A green Quest banner must NEVER return a random tradeable Support Gem or Currency!
    const filteredResults = Array.from(bestById.values()).filter((m) => {
      if (isUniqueTooltip && m.entry.category !== 'unique' && m.entry.category !== 'base') {
        return m.score <= 0.05; // Only allow near-exact match if rarity color was misclassified
      }
      if (isQuestHint && m.entry.category !== 'quest') {
        return m.score <= 0.04;
      }
      return true;
    });

    return filteredResults
      .sort((a, b) => {
        const aIsGem = a.entry.category === 'skill_gem' || a.entry.category === 'support_gem';
        const bIsGem = b.entry.category === 'skill_gem' || b.entry.category === 'support_gem';
        const aAdj =
          a.score -
          (a.entry.category === 'unique' ? uniqueBonus : 0) -
          (onMatchedBaseUniqueIds.has(a.entry.id) ? 0.14 : 0) -
          (a.entry.category === 'quest' ? questBonus : 0) -
          (aIsGem ? gemBonus : 0);
        const bAdj =
          b.score -
          (b.entry.category === 'unique' ? uniqueBonus : 0) -
          (onMatchedBaseUniqueIds.has(b.entry.id) ? 0.14 : 0) -
          (b.entry.category === 'quest' ? questBonus : 0) -
          (bIsGem ? gemBonus : 0);
        if (Math.abs(aAdj - bAdj) > 0.03) return aAdj - bAdj;
        return categoryPriority[a.entry.category] - categoryPriority[b.entry.category];
      })
      .slice(0, 5);
  }
}
