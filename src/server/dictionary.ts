// Yomitan-format dictionary loader + longest-match lookup.
//
// Big dictionaries (Jitendex is ~500 MB of JSON, 400k entries) are far too heavy to keep parsed in memory, so each zip
// is converted once into a compact cache in dict/.cache/<name>/ and only a key -> file-offset index is kept in RAM:
//   entries.jsonl  one cleaned entry per line  {"t":term,"r":reading,"s":score,"g":[gloss lines]}
//   index.json     { "<term or reading>": [offset, length, offset, length, …] }
// The cache is rebuilt when the zip changes.
import fs from 'node:fs';
import path from 'node:path';
import { readZip } from './zip.ts';
import type { DictEntry, LookupResponse } from '../shared/api.ts';

// --- Yomitan term bank format ---
interface Node { tag?: string; content?: ContentNode; data?: Record<string, string>; [k: string]: unknown }
type ContentNode = string | ContentNode[] | Node;
type Gloss =
  | string
  | { type: 'text'; text: string }
  | { type: 'structured-content'; content: ContentNode }
  | { type: 'image'; [k: string]: unknown };
// [term, reading, definitionTags, rules, score, glossary, sequence, termTags]
type TermRow = [string, string, string | null, string, number, Gloss[], number, string];

interface CachedEntry { t: string; r: string; s: number; g: string[] }

const BLOCK_TAGS = new Set(['div', 'p', 'li', 'ul', 'ol', 'tr', 'details', 'summary', 'table']);
const SKIP_TAGS = new Set(['img', 'rt', 'rp']);
/** Jitendex sections that are noise in a small popup (example sentences, spelling tables, credits…). */
const SKIP_CONTENT = new Set(['forms', 'attribution', 'example-sentence', 'xref-glossary', 'sense-note', 'lang-source']);
const CACHE_VERSION = 3;

const tidy = (s: string): string => s.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
const isNode = (n: ContentNode | undefined): n is Node => typeof n === 'object' && n !== null && !Array.isArray(n);
const kids = (n: Node): ContentNode[] => (n.content === undefined ? [] : Array.isArray(n.content) ? n.content : [n.content]);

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

/** Jitendex layout: sense-group > [part-of-speech-info…, sense > glossary > li…]. One output line per sense. */
function senseLines(node: ContentNode | undefined, out: string[]): void {
  if (Array.isArray(node)) { node.forEach((n) => senseLines(n, out)); return; }
  if (!isNode(node)) return;
  if (node.data?.content === 'sense-group') {
    const pos = kids(node).filter((k) => isNode(k) && k.data?.content === 'part-of-speech-info').map(flattenContent);
    const start = out.length;
    kids(node).forEach((k) => senseLines(k, out)); // senses may be nested in ol/li wrappers
    if (pos.length && out.length > start) out[start] = `[${pos.join(', ')}] ${out[start]}`;
    return;
  }
  if (node.data?.content === 'glossary') {
    const text = kids(node).map((li) => tidy(flattenContent(li))).filter(Boolean).join('; ');
    if (text) out.push(text);
    return;
  }
  kids(node).forEach((k) => senseLines(k, out));
}

function flattenGloss(g: Gloss): string[] {
  if (typeof g === 'string') return [g];
  if (g.type === 'text') return [g.text];
  if (g.type === 'structured-content') {
    const lines: string[] = [];
    senseLines(g.content, lines);
    return lines.length ? lines : [tidy(flattenContent(g.content))];
  }
  return [];
}

export class Dictionary {
  titles: string[] = [];
  entryCount = 0;
  readonly #sources: { fd: number; title: string }[] = [];
  /** term or reading -> [source, offset, length, source, offset, length, …] */
  readonly #index = new Map<string, number[]>();

  get loaded(): boolean { return this.entryCount > 0; }

  loadDir(dir: string): void {
    if (!fs.existsSync(dir)) return;
    for (const file of fs.readdirSync(dir)) {
      if (!file.toLowerCase().endsWith('.zip')) continue;
      const t0 = Date.now();
      try {
        const n = this.loadZip(path.join(dir, file));
        console.log(`[dict] loaded ${file}: ${n} entries in ${Date.now() - t0}ms`);
      } catch (e) {
        console.error(`[dict] failed to load ${file}: ${(e as Error).message}`);
      }
    }
  }

  loadZip(file: string): number {
    const cacheDir = path.join(path.dirname(file), '.cache', path.basename(file, '.zip'));
    const stamp = `${CACHE_VERSION}:${fs.statSync(file).mtimeMs}:${fs.statSync(file).size}`;
    const metaFile = path.join(cacheDir, 'meta.json');
    let meta = readJson<{ stamp: string; title: string; count: number }>(metaFile);
    if (meta?.stamp !== stamp) {
      console.log(`[dict] building cache for ${path.basename(file)} (first run only, may take a while)…`);
      meta = { stamp, ...buildCache(file, cacheDir) };
      fs.writeFileSync(metaFile, JSON.stringify(meta));
    }
    const index = readJson<Record<string, number[]>>(path.join(cacheDir, 'index.json')) ?? {};
    const source = this.#sources.length;
    this.#sources.push({ fd: fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'r'), title: meta.title });
    for (const [key, locs] of Object.entries(index)) {
      const list = this.#index.get(key) ?? [];
      for (let i = 0; i < locs.length; i += 2) list.push(source, locs[i] ?? 0, locs[i + 1] ?? 0);
      this.#index.set(key, list);
    }
    this.titles.push(meta.title);
    this.entryCount += meta.count;
    return meta.count;
  }

  /** Longest prefix of `text` (up to maxLen chars) that exists in the dictionary. */
  lookup(text: string, maxLen = 12): LookupResponse {
    text = text.trimStart();
    for (let len = Math.min(maxLen, text.length); len > 0; len--) {
      const key = text.slice(0, len);
      const locs = this.#index.get(key);
      if (!locs) continue;
      return { matched: key, length: len, entries: this.#format(locs) };
    }
    return { matched: '', length: 0, entries: [] };
  }

  #format(locs: number[]): DictEntry[] {
    const found: { e: CachedEntry; dict: string }[] = [];
    for (let i = 0; i < locs.length; i += 3) {
      const src = this.#sources[locs[i] ?? 0];
      const len = locs[i + 2] ?? 0;
      if (!src) continue;
      const buf = Buffer.alloc(len);
      fs.readSync(src.fd, buf, 0, len, locs[i + 1] ?? 0);
      found.push({ e: JSON.parse(buf.toString('utf8')) as CachedEntry, dict: src.title });
    }
    found.sort((a, b) => b.e.s - a.e.s);
    const seen = new Set<string>();
    const out: DictEntry[] = [];
    for (const { e, dict } of found) {
      const id = `${e.t}|${e.r}|${e.g.join('|')}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ term: e.t, reading: e.r, glosses: e.g, dict });
      if (out.length >= 10) break;
    }
    return out;
  }
}

function readJson<T>(file: string): T | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return null; }
}

/** Convert a Yomitan zip into entries.jsonl + index.json. Streams one term bank at a time to bound memory. */
function buildCache(zipFile: string, cacheDir: string): { title: string; count: number } {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const zip = readZip(fs.readFileSync(zipFile));
  let title = path.basename(zipFile, '.zip');
  try {
    title = (JSON.parse(zip.read('index.json')?.toString('utf8') ?? '{}') as { title?: string }).title ?? title;
  } catch { /* keep filename as title */ }

  const out = fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'w');
  const index: Record<string, number[]> = {};
  let offset = 0;
  let count = 0;
  const add = (key: string, off: number, len: number): void => {
    const list = Object.hasOwn(index, key) ? index[key] : (index[key] = []);
    list?.push(off, len);
  };
  for (const name of zip.names) {
    if (!/^term_bank_\d+\.json$/.test(name)) continue;
    const rows = JSON.parse(zip.read(name)?.toString('utf8') ?? '[]') as TermRow[];
    const lines: Buffer[] = [];
    for (const [term, reading, , , score, glossary] of rows) {
      const g = (Array.isArray(glossary) ? glossary : []).flatMap(flattenGloss).map(tidy).filter(Boolean);
      const line = Buffer.from(JSON.stringify({ t: term, r: reading, s: score || 0, g } satisfies CachedEntry) + '\n');
      add(term, offset, line.length - 1);
      if (reading && reading !== term) add(reading, offset, line.length - 1);
      offset += line.length;
      lines.push(line);
      count++;
    }
    fs.writeSync(out, Buffer.concat(lines));
  }
  fs.closeSync(out);
  fs.writeFileSync(path.join(cacheDir, 'index.json'), JSON.stringify(index));
  return { title, count };
}
