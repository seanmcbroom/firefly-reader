// Converts a Yomitan zip into the on-disk cache: entries.jsonl (one cleaned entry per line, CachedEntry), index.json (term or
// reading -> offsets in entries.jsonl), pitch.json, freq.txt and freq.idx (frequency rows, sorted by term), kanji.jsonl and
// kanji.json (a kanji dictionary's characters), and media/; Dictionary.add writes meta.json from what this returns. The
// format is described in docs/dictionary.md. Big dictionaries take a while, so the server runs this file as a worker thread
// (see Dictionary.add) to keep lookups and SSE responsive during a build.
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  errorMessage,
  type DictBlock,
  type DictForms,
} from '../../shared/api.ts';
import {
  firstTag,
  isNode,
  kids,
  linkQuery,
  parseStructured,
  tidy,
  type ContentNode,
  type ParseContext,
  type StoredSense,
  type TagTable,
} from './jitendex.ts';
import { httpsUrl } from './remote.ts';
import {
  bankNames,
  bankNumber,
  readZipJson,
  tagRows,
  zipStem,
  type Gloss,
  type IndexJson,
  type TermRow,
} from './yomitan.ts';
import { readZip, type ZipArchive } from './zip.ts';

/**
 * One cache line. A redirect (`to`) stands for a form that is only there to be found: Jitendex's search-only spellings
 * (JMdict sK/sk, e.g. あかーん, あ・うんの呼吸), old kanji forms (惡どい) and irregular ones. A lookup shows the entry it
 * points to (term `to`, reading `tr` when given) instead of the form itself.
 * A structured entry (Jitendex) keeps its senses and forms in `x` instead of gloss lines in `g`, and its JMdict number in `q`.
 * `b` is the headword's tags (Yomitan definitionTags: "★", "rarely used form"), named in the dictionary's tag bank.
 * `k` is where the row is in the zip, [bank number, row in that bank], so an Anki card can show it as Yomitan would.
 */
export interface CachedEntry {
  t: string;
  r: string;
  s: number;
  /** Gloss lines; absent for a redirect or a structured entry. */
  g?: string[];
  p?: string;
  to?: string;
  tr?: string;
  x?: { sn: StoredSense[]; fm?: DictForms };
  q?: number;
  b?: string[];
  k?: [number, number];
  /** Drop-downs (`<details>`) taken out of the gloss lines, for a dictionary without Jitendex's structure (Bunpro). */
  d?: DictBlock[];
}

const BLOCK_TAGS = new Set([
  'div',
  'p',
  'li',
  'ul',
  'ol',
  'tr',
  'details',
  'summary',
  'table',
]);
const SKIP_TAGS = new Set(['img', 'rt', 'rp']);
/** Jitendex sections that are noise as plain text (example sentences, spelling tables, credits…). */
const SKIP_CONTENT = new Set([
  'forms',
  'attribution',
  'example-sentence',
  'xref-glossary',
  'sense-note',
  'lang-source',
]);
/** Bump it whenever the cache format changes: every cache is then rebuilt. Its history is in docs/dictionary.md. */
export const CACHE_VERSION = 11;

/** Pitch accent rows of a dictionary (pitch.json): term -> [reading, downstep positions] for each reading. */
export type PitchTable = Record<string, [string, number[]][]>;

/**
 * One frequency row of a term, as freq.txt keeps it: [reading ('' when the row names none: every reading), value, the
 * dictionary's own text for it when that is not just the number (Jiten's "2571㋕": the rank written in kana)].
 */
export type FreqRow = [string, number, string?];

/**
 * A kanji dictionary's character (one line of kanji.jsonl): on and kun readings, tags (from its tag bank: "jouyou"), meanings,
 * and statistics by tag name ("strokes": "9", "skip": "1-3-6"), as Yomitan's kanji_bank rows give them.
 */
export interface CachedKanji {
  c: string;
  o: string[];
  k: string[];
  t: string[];
  m: string[];
  s: Record<string, string>;
}

/** Plain text of structured content from a dictionary without Jitendex's structure. */
function flattenContent(node: ContentNode | undefined): string {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(flattenContent).join('');
  if (node.tag === 'br') return '\n';
  if (node.tag && SKIP_TAGS.has(node.tag)) return '';
  if (node.data?.content && SKIP_CONTENT.has(node.data.content)) return '';
  const inner = flattenContent(node.content);
  return node.tag && BLOCK_TAGS.has(node.tag) ? `\n${inner}\n` : inner;
}

function flattenGloss(g: Gloss): string[] {
  if (typeof g === 'string') return [g];
  if (Array.isArray(g)) return []; // a redirect: see redirectOf
  if (g.type === 'text') return [g.text];
  if (g.type === 'structured-content') return [tidy(flattenContent(g.content))];
  return [];
}

/**
 * Takes the `<details>` out of structured content into `blocks` (its `<summary>` is the title, the rest its lines) and returns
 * what is left. A `<details>` inside one is flattened into the body.
 */
function takeBlocks(
  node: ContentNode | undefined,
  blocks: DictBlock[],
): ContentNode {
  if (node == null || typeof node === 'string') return node ?? '';
  if (Array.isArray(node)) return node.map(n => takeBlocks(n, blocks));
  if (node.tag !== 'details') {
    if (node.content === undefined) return node;
    return { ...node, content: takeBlocks(node.content, blocks) };
  }
  const parts = kids(node);
  const head = parts.find(p => isNode(p) && p.tag === 'summary');
  const summary = tidy(flattenContent(head)).replace(/\s+/g, ' ').trim();
  const lines = tidy(flattenContent(parts.filter(p => p !== head)))
    .split('\n')
    .map(tidy)
    .filter(Boolean);
  if (lines.length) blocks.push({ summary: summary || 'Details', lines });
  return '';
}

/** Where a redirect row points: the term from its [term, reasons] gloss, and the reading from its "⟶ term" link, if any. */
function redirectOf(glossary: Gloss[]): { to: string; tr?: string } | null {
  const target = glossary.find((g): g is [string, string[]] =>
    Array.isArray(g),
  );
  if (!target || typeof target[0] !== 'string' || !target[0]) return null;
  let tr: string | null = null;
  for (const g of glossary) {
    if (
      typeof g !== 'object' ||
      Array.isArray(g) ||
      g.type !== 'structured-content'
    )
      continue;
    const href = firstTag(g.content, 'a')?.href; // e.g. "?query=悪どい&primary_reading=あくどい"
    if (typeof href === 'string') tr = linkQuery(href).get('primary_reading');
  }
  return tr ? { to: target[0], tr } : { to: target[0] };
}

/** A tag bank entry: its category (popular, archaism…) and what it means. */
interface BadgeInfo {
  cat: string;
  notes?: string;
}

/**
 * What a build learns about the dictionary, kept in meta.json. From index.json: the revision, attribution and, for an
 * updatable dictionary (Jitendex), where to check for and download a newer revision. `badges` is the tag bank (headword
 * tags), `tags` the sense tags Jitendex uses (see TagTable).
 */
export interface BuildResult {
  title: string;
  count: number;
  /** Pitch accent rows (a pitch dictionary has these and no entries). */
  pitchCount: number;
  /** Frequency rows (freq.txt), and whether their values are ranks or counts (index.json frequencyMode). */
  freqCount?: number;
  freqMode?: 'rank' | 'occurrence';
  /** Characters of a kanji dictionary (kanji.jsonl). */
  kanjiCount?: number;
  revision?: string;
  attribution?: string;
  indexUrl?: string;
  downloadUrl?: string;
  badges: Record<string, BadgeInfo>;
  tags: TagTable;
}

const trimmed = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

/** A frequency's value and its own text: a number, a string ("12k" counts as 12), or { value, displayValue }. */
function freqValue(f: unknown): [number, string?] | null {
  if (typeof f === 'number') return Number.isFinite(f) ? [f] : null;
  if (typeof f === 'string') {
    const n = parseFloat(f);
    return Number.isFinite(n) ? [n, f] : null;
  }
  const o = f as { value?: unknown; displayValue?: unknown } | null;
  if (!o || typeof o.value !== 'number' || !Number.isFinite(o.value))
    return null;
  return typeof o.displayValue === 'string'
    ? [o.value, o.displayValue]
    : [o.value];
}

/**
 * The rows of a zip's term_meta banks: pitch accent ([term, "pitch", { reading, pitches: [{ position }] }]) and frequency
 * ([term, "freq", value] or [term, "freq", { reading, frequency: value }]).
 */
function readMeta(zip: ZipArchive): {
  pitch: PitchTable;
  pitchCount: number;
  freq: Map<string, FreqRow[]>;
  freqCount: number;
} {
  const pitch = Object.create(null) as PitchTable;
  const freq = new Map<string, FreqRow[]>();
  let pitchCount = 0,
    freqCount = 0;
  for (const name of bankNames(zip, 'term_meta')) {
    let rows: unknown;
    try {
      rows = readZipJson(zip, name);
    } catch {
      continue; // a broken bank only loses its rows
    }
    if (!Array.isArray(rows)) continue;
    for (const row of rows as unknown[]) {
      if (!Array.isArray(row) || typeof row[0] !== 'string') continue;
      const [term, kind, data] = row as [string, unknown, unknown];
      if (kind === 'freq') {
        const d = data as { reading?: unknown; frequency?: unknown } | null;
        const withReading =
          d !== null && typeof d === 'object' && typeof d.reading === 'string';
        const v = freqValue(withReading ? d.frequency : data);
        if (!v) continue;
        const [value, text] = v;
        const out: FreqRow = [withReading ? String(d.reading) : '', value];
        if (text !== undefined && text !== String(value)) out.push(text);
        const list = freq.get(term);
        if (list) list.push(out);
        else freq.set(term, [out]);
        freqCount++;
        continue;
      }
      if (kind !== 'pitch') continue;
      const d = data as { reading?: unknown; pitches?: unknown } | null;
      if (!d || !Array.isArray(d.pitches)) continue;
      const positions = (d.pitches as { position?: unknown }[])
        .map(p => p.position)
        .filter((n): n is number => typeof n === 'number');
      if (!positions.length) continue;
      const reading = typeof d.reading === 'string' ? d.reading : term;
      (pitch[term] ??= []).push([reading, positions]);
      pitchCount++;
    }
  }
  return { pitch, pitchCount, freq, freqCount };
}

/** Terms compare as JavaScript strings do (UTF-16 code units): the order freq.txt is sorted in and searched by. */
export const compareTerms = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Write the frequency rows, one term a line ("term<TAB>[rows]") sorted by term, to freq.txt, and where each line starts (and
 * where the file ends) to freq.idx as 32-bit numbers, so a lookup can binary search the file without loading it.
 */
function writeFreq(cacheDir: string, freq: Map<string, FreqRow[]>): void {
  const terms = [...freq.keys()].sort(compareTerms);
  const offsets = new Uint32Array(terms.length + 1);
  const parts: Buffer[] = [];
  let at = 0;
  for (const [i, term] of terms.entries()) {
    offsets[i] = at;
    const line = Buffer.from(`${term}\t${JSON.stringify(freq.get(term))}\n`);
    parts.push(line);
    at += line.length;
  }
  offsets[terms.length] = at;
  fs.writeFileSync(path.join(cacheDir, 'freq.txt'), Buffer.concat(parts));
  fs.writeFileSync(path.join(cacheDir, 'freq.idx'), offsets);
}

const strings = (v: unknown): string[] =>
  typeof v === 'string' ? v.split(' ').filter(Boolean) : [];

/**
 * A kanji dictionary's kanji_bank rows: [character, onyomi, kunyomi, tags, meanings, stats] (format 3; format 1 lists the
 * meanings from the fifth item on, with no stats), written to kanji.jsonl with kanji.json (character -> [offset, length]).
 */
function writeKanji(zip: ZipArchive, cacheDir: string): number {
  const index = Object.create(null) as Record<string, [number, number]>;
  const parts: Buffer[] = [];
  let at = 0;
  for (const name of bankNames(zip, 'kanji')) {
    let rows: unknown;
    try {
      rows = readZipJson(zip, name);
    } catch {
      continue;
    }
    if (!Array.isArray(rows)) continue;
    for (const row of rows as unknown[]) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0])
        continue;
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
  }
  const count = Object.keys(index).length;
  if (count) {
    fs.writeFileSync(path.join(cacheDir, 'kanji.jsonl'), Buffer.concat(parts));
    fs.writeFileSync(path.join(cacheDir, 'kanji.json'), JSON.stringify(index));
  }
  return count;
}

/** Convert a Yomitan zip into the cache in `cacheDir`. The zip is read into memory whole; the term banks are parsed one at a time. */
function buildCache(
  zipFile: string,
  cacheDir: string,
  onProgress?: (pct: number) => void,
): BuildResult {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const zip = readZip(fs.readFileSync(zipFile));
  let info: IndexJson = {};
  try {
    info = (readZipJson(zip, 'index.json') ?? {}) as IndexJson;
  } catch {
    /* keep the file name as the title */
  }
  const result: BuildResult = {
    title: trimmed(info.title) ?? zipStem(zipFile),
    count: 0,
    pitchCount: 0,
    badges: Object.create(null) as Record<string, BadgeInfo>,
    tags: Object.create(null) as TagTable,
  };
  for (const [key, value] of [
    ['revision', trimmed(info.revision)],
    ['attribution', trimmed(info.attribution)],
  ] as const) {
    if (value) result[key] = value;
  }
  if (info.isUpdatable) {
    const indexUrl = httpsUrl(info.indexUrl),
      downloadUrl = httpsUrl(info.downloadUrl);
    if (indexUrl) result.indexUrl = indexUrl;
    if (downloadUrl) result.downloadUrl = downloadUrl;
  }
  for (const [tag, cat, , notes] of tagRows(zip)) {
    if (typeof tag === 'string' && tag)
      result.badges[tag] = {
        cat: String(cat ?? ''),
        ...(trimmed(notes) ? { notes: String(notes) } : {}),
      };
  }

  const ctx: ParseContext = { tags: result.tags, images: new Map() };
  const fd = fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'w');
  // No prototype, so terms like "constructor" are plain keys.
  const index = Object.create(null) as Record<string, number[]>;
  let offset = 0;
  const add = (key: string, off: number, len: number): void => {
    (index[key] ??= []).push(off, len);
  };
  const banks = bankNames(zip, 'term');
  for (const [bi, name] of banks.entries()) {
    const rows = (readZipJson(zip, name) ?? []) as TermRow[];
    const bank = bankNumber(name);
    const out: Buffer[] = [];
    for (const [
      ri,
      [term, reading, defTags, rules, score, glossary, seq],
    ] of rows.entries()) {
      const glosses = Array.isArray(glossary) ? glossary : [];
      const entry: CachedEntry = { t: term, r: reading, s: score || 0 };
      const redirect = redirectOf(glosses);
      if (redirect) Object.assign(entry, redirect);
      else {
        const sn: StoredSense[] = [];
        const lines: string[] = [];
        const blocks: DictBlock[] = [];
        let fm: DictForms | undefined;
        for (const g of glosses) {
          const structured =
            typeof g === 'object' &&
            !Array.isArray(g) &&
            g.type === 'structured-content';
          const parsed = structured ? parseStructured(g.content, ctx) : null;
          if (parsed) {
            sn.push(...parsed.sn);
            fm ??= parsed.fm;
          } else {
            const rest: Gloss = structured
              ? { ...g, content: takeBlocks(g.content, blocks) }
              : g;
            lines.push(...flattenGloss(rest).map(tidy).filter(Boolean));
          }
        }
        if (lines.length) entry.g = lines;
        if (blocks.length) entry.d = blocks;
        if (sn.length) {
          entry.x = fm ? { sn, fm } : { sn };
          if (seq) entry.q = seq;
        }
      }
      if (rules) entry.p = rules;
      const b = (defTags ?? '').split(' ').filter(Boolean);
      if (b.length) entry.b = b;
      if (!entry.to) entry.k = [bank, ri]; // a redirect shows its target, which has its own
      const line = Buffer.from(JSON.stringify(entry) + '\n');
      add(term, offset, line.length - 1);
      if (reading && reading !== term) add(reading, offset, line.length - 1);
      offset += line.length;
      out.push(line);
      result.count++;
    }
    fs.writeSync(fd, Buffer.concat(out));
    onProgress?.(Math.round(((bi + 1) / banks.length) * 100));
  }
  fs.closeSync(fd);
  const meta = readMeta(zip);
  result.pitchCount = meta.pitchCount;
  if (meta.freqCount) {
    writeFreq(cacheDir, meta.freq);
    result.freqCount = meta.freqCount;
    result.freqMode =
      info.frequencyMode === 'occurrence-based' ? 'occurrence' : 'rank';
  }
  meta.freq.clear();
  const kanjiCount = writeKanji(zip, cacheDir);
  if (kanjiCount) result.kanjiCount = kanjiCount;
  if (!result.count && !meta.pitchCount && !meta.freqCount && !kanjiCount)
    throw new Error(
      'no dictionary entries found; is this a Yomitan dictionary zip?',
    );
  fs.writeFileSync(path.join(cacheDir, 'index.json'), JSON.stringify(index));
  if (meta.pitchCount)
    fs.writeFileSync(
      path.join(cacheDir, 'pitch.json'),
      JSON.stringify(meta.pitch),
    );
  if (ctx.images.size) {
    // Pictures the entries show (Jitendex has a few, as AVIF), served by GET /api/dicts/media.
    const media = path.join(cacheDir, 'media');
    fs.mkdirSync(media, { recursive: true });
    for (const [file, zipPath] of ctx.images) {
      const data = zip.read(zipPath);
      if (data) fs.writeFileSync(path.join(media, file), data);
    }
  }
  return result;
}

interface BuildJob {
  zipFile: string;
  cacheDir: string;
}

// Worker entry point: Dictionary.add starts this file with a BuildJob.
const job = workerData as Partial<BuildJob> | null;
if (!isMainThread && parentPort && job?.zipFile && job.cacheDir) {
  const port = parentPort;
  try {
    port.postMessage({
      done: buildCache(job.zipFile, job.cacheDir, pct =>
        port.postMessage({ pct }),
      ),
    });
  } catch (e) {
    port.postMessage({ error: errorMessage(e) });
  }
}
