import Fuse from 'fuse.js';
import type { DictionaryCategory, DictionaryEntry } from '../../types/poe2';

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
  private readonly fuse: Fuse<IndexedDictionaryEntry>;

  constructor(entries: DictionaryEntry[], localizedNames?: Record<string, string>) {
    this.entries = entries.map((entry) => {
      const localizedName = localizedNames?.[entry.id] ?? entry.pt ?? entry.en;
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

  public getLocalizedName(entryId: string, fallback: string): string {
    const found = this.entries.find((e) => e.id === entryId);
    return found?.localizedName ?? fallback;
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
    const rawResults = this.fuse.search(normalized || trimmed);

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
   * Extracts clean word sliding windows (1..4 words) from the top title lines so decorative
   * border noise at the left/right edges never ruins a match (e.g. "VIE LANGA RELAMPEIANTE oo"
   * cleanly extracts "langa relampejante" -> "Lightning Spear").
   */
  public matchOcrOutput(rawText: string, lines: string[]): FuzzyMatchResult[] {
    const candidates: Array<{ text: string; lineRank: number }> = [];
    const seen = new Set<string>();

    const addCandidate = (text: string, lineRank: number) => {
      const norm = normalizeForOcrMatch(text);
      if (norm.length < 4 || norm.length > 56 || seen.has(norm)) return;
      seen.add(norm);
      candidates.push({ text: norm, lineRank });
    };

    const topLines = lines.slice(0, 5);
    topLines.forEach((line, idx) => {
      const norm = normalizeForOcrMatch(line);
      if (!norm) return;
      addCandidate(norm, idx);

      // Generate 1..4 word sliding windows to strip decorative border/icon artifacts
      const words = norm.split(' ').filter((w) => w.length >= 2);
      for (let win = Math.min(4, words.length); win >= 1; win--) {
        for (let start = 0; start <= words.length - win; start++) {
          const phrase = words.slice(start, start + win).join(' ');
          if (phrase.length >= 5) {
            addCandidate(phrase, idx);
          }
        }
      }
    });

    // Adjacent top line pairs (2-line wrapped titles)
    for (let i = 0; i < Math.min(topLines.length - 1, 2); i++) {
      addCandidate(`${topLines[i]} ${topLines[i + 1]}`, i);
    }

    if (candidates.length === 0 && rawText.trim().length >= 3) {
      addCandidate(rawText, 0);
    }

    const bestById = new Map<string, FuzzyMatchResult>();

    for (const { text: candidate, lineRank } of candidates) {
      const candSkel = toOcrSkeleton(candidate);
      const candCompact = toCompact(candSkel);
      const linePenalty = lineRank * 0.03;

      // 1) Fast skeleton & bounded-Levenshtein pass across all PoE 2 entries (handles Ç->G, J->I, O->G, missing spaces)
      for (const entry of this.entries) {
        const targets = [entry.locCompact, entry.enCompact];
        for (const target of targets) {
          if (target.length < 4) continue;
          const lenDiff = Math.abs(candCompact.length - target.length);
          const maxEdits = target.length >= 10 ? 3 : target.length >= 7 ? 2 : 1;
          if (lenDiff > maxEdits) continue;

          const dist = candCompact === target ? 0 : levenshtein(candCompact, target, maxEdits);
          if (dist <= maxEdits) {
            // Normalize edit ratio; reward longer, specific item names over short coincidental words
            const editRatio = dist / Math.max(target.length, candCompact.length);
            const shortPenalty = target.length < 7 ? 0.08 : 0;
            const score = Math.min(0.45, editRatio * 0.85 + linePenalty + shortPenalty);
            const prev = bestById.get(entry.id);
            if (!prev || score < prev.score) {
              bestById.set(entry.id, {
                entry,
                localizedName: entry.localizedName,
                score,
                confidence: Math.max(55, Math.min(99, Math.round((1 - score) * 100))),
                matchedText: candidate,
              });
            }
          }
        }
      }

      // 2) Fuse.js fallback on longer phrases if no near-exact hit was found yet
      if (candidate.length >= 6) {
        const fuseHits = this.fuse.search(candidate, { limit: 3 });
        for (const hit of fuseHits) {
          const baseScore = hit.score ?? 0.6;
          if (baseScore > 0.34) continue;
          const score = Math.min(0.48, baseScore + linePenalty + 0.04);
          const prev = bestById.get(hit.item.id);
          if (!prev || score < prev.score) {
            bestById.set(hit.item.id, {
              entry: hit.item,
              localizedName: hit.item.localizedName,
              score,
              confidence: Math.max(52, Math.min(96, Math.round((1 - score) * 100))),
              matchedText: candidate,
            });
          }
        }
      }
    }

    // Prefer Unique/Currency/Gem/Notable over generic Base when a Unique + its Base both appear in the tooltip header
    // (e.g. "Tangletongue" + "Forked Spear" -> Tangletongue wins #1!)
    const categoryPriority: Record<DictionaryCategory, number> = {
      unique: 0,
      currency: 1,
      skill_gem: 2,
      support_gem: 2,
      keystone: 2,
      notable: 2,
      base: 3,
    };

    return Array.from(bestById.values())
      .sort((a, b) => {
        // Give Uniques a strong bonus when both Unique name and its Base type matched in the same tooltip
        const aAdj = a.score - (a.entry.category === 'unique' ? 0.08 : 0);
        const bAdj = b.score - (b.entry.category === 'unique' ? 0.08 : 0);
        if (Math.abs(aAdj - bAdj) > 0.03) return aAdj - bAdj;
        return categoryPriority[a.entry.category] - categoryPriority[b.entry.category];
      })
      .slice(0, 5);
  }
}
