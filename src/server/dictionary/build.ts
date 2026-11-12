// Converts a Yomitan zip into the on-disk cache (entries.jsonl + index.json). Big dictionaries take a while, so the
// server runs this file as a worker thread (see Dictionary.add) to keep lookups and SSE responsive during a build.
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import type { DictBlock, DictForms } from '../../shared/api.ts';
import {
  isNode,
  kids,
  parseStructured,
  tidy,
  type ContentNode,
  type Node,
  type ParseContext,
  type StoredSense,
  type TagTable,
} from './jitendex.ts';
import { readZip } from './zip.ts';

// --- Yomitan term bank format ---
export type Gloss =
  | string
  | { type: 'text'; text: string }
  | { type: 'structured-content'; content: ContentNode }
  | { type: 'image'; [k: string]: unknown }
  | [string, string[]]; // a redirect: this term is a form of [term], e.g. ["悪どい", ["redirected from 惡どい"]]
// [term, reading, definitionTags, rules, score, glossary, sequence, termTags]
export type TermRow = [
  string,
  string,
  string | null,
  string,
  number,
  Gloss[],
  number,
  string,
];

/** term_bank_12.json -> 12: the bank a cache line's `k` names. */
export const bankNumber = (name: string): number =>
  Number(/^term_bank_(\d+)\.json$/.exec(name)?.[1] ?? NaN);
// [name, category, order, notes, score]
type TagRow = [string, string, number, string, number];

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
// 4: entries keep their word class (`p`) for deinflection; 5: misc/field/dialect tags; 6: redirects, the uk tag;
// 7: Jitendex's structure (`x`), headword tags (`b`), index.json details and the tag bank in meta.json, pictures in media/;
// 8: each line's place in the zip (`k`); 9: pitch accent banks (term_meta_bank, pitch.json); 10: drop-downs (`d`)
export const CACHE_VERSION = 10;

/** Pitch accent rows of a dictionary (pitch.json): term -> [reading, downstep positions] for each reading. */
export type PitchTable = Record<string, [string, number[]][]>;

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

/** The first link's href in structured content, e.g. "?query=悪どい&primary_reading=あくどい". */
function firstHref(node: ContentNode | undefined): string | undefined {
  if (Array.isArray(node)) {
    for (const n of node) {
      const h = firstHref(n);
      if (h) return h;
    }
    return undefined;
  }
  if (!isNode(node)) return undefined;
  const n: Node = node;
  if (n.tag === 'a' && typeof n.href === 'string') return n.href;
  return firstHref(n.content);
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
    const href = firstHref(g.content);
    if (href)
      tr = new URLSearchParams(href.replace(/^\?/, '')).get('primary_reading');
  }
  return tr ? { to: target[0], tr } : { to: target[0] };
}

/** A tag bank entry: its category (popular, archaism…) and what it means. */
export interface BadgeInfo {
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
  pitchCount?: number;
  revision?: string;
  attribution?: string;
  url?: string;
  indexUrl?: string;
  downloadUrl?: string;
  badges: Record<string, BadgeInfo>;
  tags: TagTable;
}

interface IndexJson {
  title?: string;
  revision?: string;
  attribution?: string;
  url?: string;
  isUpdatable?: boolean;
  indexUrl?: string;
  downloadUrl?: string;
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;
const httpsUrl = (v: unknown): string | undefined => {
  const s = str(v);
  return s && /^https:\/\//i.test(s) ? s : undefined;
};

/** The pitch accent rows of a zip's term_meta banks: [term, "pitch", { reading, pitches: [{ position }] }]. */
function readPitch(zip: ReturnType<typeof readZip>): {
  table: PitchTable;
  count: number;
} {
  const table = Object.create(null) as PitchTable;
  let count = 0;
  for (const name of zip.names.filter(n =>
    /^term_meta_bank_\d+\.json$/.test(n),
  )) {
    let rows: unknown;
    try {
      rows = JSON.parse(zip.read(name)?.toString('utf8') ?? '[]');
    } catch {
      continue; // a broken bank only loses its rows
    }
    if (!Array.isArray(rows)) continue;
    for (const row of rows as unknown[]) {
      if (!Array.isArray(row) || row[1] !== 'pitch') continue;
      const [term, , data] = row as [unknown, unknown, unknown];
      const d = data as { reading?: unknown; pitches?: unknown } | null;
      if (typeof term !== 'string' || !d || !Array.isArray(d.pitches)) continue;
      const positions = (d.pitches as { position?: unknown }[])
        .map(p => p.position)
        .filter((n): n is number => typeof n === 'number');
      if (!positions.length) continue;
      const reading = typeof d.reading === 'string' ? d.reading : term;
      (table[term] ??= []).push([reading, positions]);
      count++;
    }
  }
  return { table, count };
}

/** Convert a Yomitan zip into entries.jsonl + index.json. Streams one term bank at a time to bound memory. */
export function buildCache(
  zipFile: string,
  cacheDir: string,
  onProgress?: (pct: number) => void,
): BuildResult {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const zip = readZip(fs.readFileSync(zipFile));
  let info: IndexJson = {};
  try {
    info = JSON.parse(
      zip.read('index.json')?.toString('utf8') ?? '{}',
    ) as IndexJson;
  } catch {
    /* keep the file name as the title */
  }
  const result: BuildResult = {
    title: str(info.title) ?? path.basename(zipFile, '.zip'),
    count: 0,
    badges: Object.create(null) as Record<string, BadgeInfo>,
    tags: Object.create(null) as TagTable,
  };
  for (const [key, value] of [
    ['revision', str(info.revision)],
    ['attribution', str(info.attribution)],
    ['url', str(info.url)],
  ] as const) {
    if (value) result[key] = value;
  }
  if (info.isUpdatable) {
    const indexUrl = httpsUrl(info.indexUrl),
      downloadUrl = httpsUrl(info.downloadUrl);
    if (indexUrl) result.indexUrl = indexUrl;
    if (downloadUrl) result.downloadUrl = downloadUrl;
  }
  for (const name of zip.names.filter(n => /^tag_bank_\d+\.json$/.test(n))) {
    try {
      for (const [tag, cat, , notes] of JSON.parse(
        zip.read(name)?.toString('utf8') ?? '[]',
      ) as TagRow[]) {
        if (typeof tag === 'string' && tag)
          result.badges[tag] = {
            cat: String(cat ?? ''),
            ...(str(notes) ? { notes: String(notes) } : {}),
          };
      }
    } catch {
      /* a broken tag bank only loses the tag descriptions */
    }
  }

  const ctx: ParseContext = { tags: result.tags, images: new Map() };
  const fd = fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'w');
  // No prototype, so terms like "constructor" are plain keys.
  const index = Object.create(null) as Record<string, number[]>;
  let offset = 0;
  const add = (key: string, off: number, len: number): void => {
    (index[key] ??= []).push(off, len);
  };
  const banks = zip.names.filter(n => /^term_bank_\d+\.json$/.test(n));
  for (const [bi, name] of banks.entries()) {
    const rows = JSON.parse(
      zip.read(name)?.toString('utf8') ?? '[]',
    ) as TermRow[];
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
  const pitch = readPitch(zip);
  result.pitchCount = pitch.count;
  if (!result.count && !pitch.count)
    throw new Error(
      'no dictionary entries found; is this a Yomitan dictionary zip?',
    );
  fs.writeFileSync(path.join(cacheDir, 'index.json'), JSON.stringify(index));
  if (pitch.count)
    fs.writeFileSync(
      path.join(cacheDir, 'pitch.json'),
      JSON.stringify(pitch.table),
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
    port.postMessage({ error: (e as Error).message });
  }
}
