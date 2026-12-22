// A kanji dictionary's characters: read from a zip's kanji banks, written to the cache (kanji.jsonl, kanji.json), and found
// there again as the popups show them.
import fs from 'node:fs';
import path from 'node:path';
import type { KanjiEntry } from '../../shared/api.ts';
import { readCacheJson, readJsonLine } from './cache-files.ts';
import { bankRows, describeTag, type BadgeInfo } from './yomitan.ts';
import type { ZipArchive } from './zip.ts';

/**
 * A kanji dictionary's character (one line of kanji.jsonl): on and kun readings, tags (from its tag bank: "jouyou"), meanings,
 * and statistics by tag name ("strokes": "9", "skip": "1-3-6"), as Yomitan's kanji_bank rows give them.
 */
interface CachedKanji {
  c: string;
  o: string[];
  k: string[];
  t: string[];
  m: string[];
  s: Record<string, string>;
}

const strings = (v: unknown): string[] =>
  typeof v === 'string' ? v.split(' ').filter(Boolean) : [];

/**
 * A kanji dictionary's kanji_bank rows: [character, onyomi, kunyomi, tags, meanings, stats] (format 3; format 1 lists the
 * meanings from the fifth item on, with no stats), written to kanji.jsonl with kanji.json (character -> [offset, length]).
 */
export function writeKanji(zip: ZipArchive, cacheDir: string): number {
  const index = Object.create(null) as Record<string, [number, number]>;
  const parts: Buffer[] = [];
  let at = 0;
  for (const row of bankRows(zip, 'kanji')) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) continue;
    const [c, on, kun, tags, meanings, stats] = row as unknown[];
    const s = Object.create(null) as Record<string, string>;
    if (stats && typeof stats === 'object' && !Array.isArray(stats))
      for (const [k, v] of Object.entries(stats))
        if (typeof v === 'string' || typeof v === 'number') s[k] = String(v);
    const kanji: CachedKanji = {
      c: String(c),
      o: strings(on),
      k: strings(kun),
      t: strings(tags),
      m: (Array.isArray(meanings) ? meanings : row.slice(4)).filter(
        (m): m is string => typeof m === 'string' && m !== '',
      ),
      s,
    };
    if (Object.hasOwn(index, kanji.c)) continue; // the first row of a character wins
    const line = Buffer.from(JSON.stringify(kanji) + '\n');
    index[kanji.c] = [at, line.length - 1];
    parts.push(line);
    at += line.length;
  }
  const count = Object.keys(index).length;
  if (count) {
    fs.writeFileSync(path.join(cacheDir, 'kanji.jsonl'), Buffer.concat(parts));
    fs.writeFileSync(path.join(cacheDir, 'kanji.json'), JSON.stringify(index));
  }
  return count;
}

/** An open kanji.jsonl, and character -> [offset, length] in it. */
export interface KanjiFile {
  fd: number;
  index: Record<string, [number, number]>;
}

export function openKanji(cacheDir: string): KanjiFile | null {
  const index = readCacheJson<Record<string, [number, number]>>(
    path.join(cacheDir, 'kanji.json'),
  );
  return index
    ? { fd: fs.openSync(path.join(cacheDir, 'kanji.jsonl'), 'r'), index }
    : null;
}

/** A character of the dictionary titled `dict`, whose tag bank is `badges`; null when it doesn't have it. */
export function findKanji(
  { fd, index }: KanjiFile,
  c: string,
  dict: string,
  badges: Record<string, BadgeInfo>,
): KanjiEntry | null {
  const at = Object.hasOwn(index, c) ? index[c] : undefined;
  return at
    ? toKanji(readJsonLine<CachedKanji>(fd, ...at), dict, badges)
    : null;
}

/** Kanji statistics shown first, in this order (the rest follow in the tag bank's order). */
const FIRST_STATS = ['strokes', 'grade', 'jlpt', 'freq'];

/** Where Yomitan puts a kanji number, by its tag bank category. */
const STAT_GROUP: Record<string, keyof KanjiEntry['stats']> = {
  misc: 'statistics',
  class: 'classifications',
  code: 'codepoints',
  index: 'indices',
};

/** A kanji dictionary's line as the popups get it: tags described and numbers grouped and named from its tag bank. */
function toKanji(
  k: CachedKanji,
  dict: string,
  badges: Record<string, BadgeInfo>,
): KanjiEntry {
  const stats: KanjiEntry['stats'] = {
    statistics: [],
    classifications: [],
    codepoints: [],
    indices: [],
  };
  const order = Object.keys(badges);
  const rank = (name: string): number => {
    const first = FIRST_STATS.indexOf(name);
    if (first >= 0) return first - FIRST_STATS.length;
    const i = order.indexOf(name);
    return i < 0 ? order.length : i;
  };
  for (const name of Object.keys(k.s).sort((a, b) => rank(a) - rank(b))) {
    const { title, cat } = describeTag(badges, name);
    stats[STAT_GROUP[cat] ?? 'statistics'].push({
      label: title ?? name,
      value: k.s[name] ?? '',
    });
  }
  return {
    char: k.c,
    dict,
    onyomi: k.o,
    kunyomi: k.k,
    tags: k.t.map(label => describeTag(badges, label)),
    meanings: k.m,
    stats,
  };
}
