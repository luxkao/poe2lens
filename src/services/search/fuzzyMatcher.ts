import Fuse from 'fuse.js';
import type { DictionaryCategory, DictionaryEntry } from '../../types/poe2';

interface IndexedDictionaryEntry extends DictionaryEntry {
  localizedName: string;
  locNormalized: string;
  enNormalized: string;
  locSkeleton: string;
  enSkeleton: string;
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
 * - Strips combining diacritics (á -> a, ç -> c, ü -> u, ñ -> n)
 * - Fixes Latin OCR digit/letter confusions inside words (0 -> o, 1 -> i, 5 -> s)
 * - Preserves Unicode letters/numbers (\p{L}\p{N}) so RU/JA/DE/FR/ES/PT all match cleanly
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

function toOcrSkeleton(normalized: string): string {
  return normalized.replace(/[1l]/g, 'i').replace(/0/g, 'o');
}

export class BilingualFuzzyMatcher {
  private readonly entries: IndexedDictionaryEntry[];
  private readonly fuse: Fuse<IndexedDictionaryEntry>;

  constructor(entries: DictionaryEntry[], localizedNames?: Record<string, string>) {
    this.entries = entries.map((entry) => {
      const localizedName = localizedNames?.[entry.id] ?? entry.pt ?? entry.en;
      const locNormalized = normalizeForOcrMatch(localizedName);
      const enNormalized = normalizeForOcrMatch(entry.en);
      return {
        ...entry,
        localizedName,
        locNormalized,
        enNormalized,
        locSkeleton: toOcrSkeleton(locNormalized),
        enSkeleton: toOcrSkeleton(enNormalized),
      };
    });

    this.fuse = new Fuse(this.entries, {
      includeScore: true,
      threshold: 0.42,
      ignoreLocation: true,
      minMatchCharLength: 2,
      keys: [
        { name: 'en', weight: 0.3 },
        { name: 'localizedName', weight: 0.3 },
        { name: 'enNormalized', weight: 0.12 },
        { name: 'locNormalized', weight: 0.12 },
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
      // Prioritize items with icons & curated entries first when browsing without query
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
   * Matches multi-line OCR output from a PoE 2 tooltip (any supported console language or English)
   * against the multilingual dictionary.
   */
  public matchOcrOutput(rawText: string, lines: string[]): FuzzyMatchResult[] {
    const candidates = new Set<string>();

    for (const line of lines.slice(0, 8)) {
      const norm = normalizeForOcrMatch(line);
      if (norm.length >= 2) candidates.add(norm);
    }

    for (let i = 0; i < Math.min(lines.length - 1, 5); i++) {
      const pair = normalizeForOcrMatch(`${lines[i]} ${lines[i + 1]}`);
      if (pair.length >= 4 && pair.length <= 64) {
        candidates.add(pair);
      }
    }

    const fullNorm = normalizeForOcrMatch(rawText);
    if (fullNorm.length >= 2 && fullNorm.length <= 80) {
      candidates.add(fullNorm);
    }

    const bestById = new Map<string, FuzzyMatchResult>();

    for (const candidate of candidates) {
      const candidateSkeleton = toOcrSkeleton(candidate);
      for (const entry of this.entries) {
        const exactHit =
          entry.enNormalized === candidate ||
          entry.locNormalized === candidate ||
          entry.enSkeleton === candidateSkeleton ||
          entry.locSkeleton === candidateSkeleton;
        const containsHit =
          candidate.length >= 5 &&
          ((entry.enNormalized.length >= 4 && candidate.includes(entry.enNormalized)) ||
            (entry.locNormalized.length >= 4 && candidate.includes(entry.locNormalized)) ||
            (entry.enSkeleton.length >= 4 && candidateSkeleton.includes(entry.enSkeleton)) ||
            (entry.locSkeleton.length >= 4 && candidateSkeleton.includes(entry.locSkeleton)));

        if (exactHit || containsHit) {
          const score = exactHit ? 0.01 : 0.08;
          const prev = bestById.get(entry.id);
          if (!prev || score < prev.score) {
            bestById.set(entry.id, {
              entry,
              localizedName: entry.localizedName,
              score,
              confidence: Math.round((1 - score) * 100),
              matchedText: candidate,
            });
          }
        }
      }

      const fuseHits = this.fuse.search(candidate, { limit: 4 });
      for (const hit of fuseHits) {
        const score = hit.score ?? 0.6;
        if (score > 0.42) continue;
        const prev = bestById.get(hit.item.id);
        if (!prev || score < prev.score) {
          bestById.set(hit.item.id, {
            entry: hit.item,
            localizedName: hit.item.localizedName,
            score,
            confidence: Math.max(1, Math.min(99, Math.round((1 - score) * 100))),
            matchedText: candidate,
          });
        }
      }
    }

    return Array.from(bestById.values())
      .sort((a, b) => a.score - b.score)
      .slice(0, 5);
  }
}
