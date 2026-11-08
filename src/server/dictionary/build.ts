// Converts a Yomitan zip into the on-disk cache (entries.jsonl + index.json). Big dictionaries take a while, so the
// server runs this file as a worker thread (see Dictionary.add) to keep lookups and SSE responsive during a build.
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readZip } from './zip.ts';

// --- Yomitan term bank format ---
interface Node { tag?: string; content?: ContentNode; data?: Record<string, string>; [k: string]: unknown }
type ContentNode = string | ContentNode[] | Node;
type Gloss =
  | string
  | { type: 'text'; text: string }
  | { type: 'structured-content'; content: ContentNode }
  | { type: 'image'; [k: string]: unknown }
  | [string, string[]]; // a redirect: this term is a form of [term], e.g. ["悪どい", ["redirected from 惡どい"]]
// [term, reading, definitionTags, rules, score, glossary, sequence, termTags]
type TermRow = [string, string, string | null, string, number, Gloss[], number, string];

/**
 * One cache line. A redirect (`to`) stands for a form that is only there to be found: Jitendex's search-only spellings
 * (JMdict sK/sk, e.g. あかーん, あ・うんの呼吸), old kanji forms (惡どい) and irregular ones. A lookup shows the entry it
 * points to (term `to`, reading `tr` when given) instead of the form itself.
 */
export interface CachedEntry { t: string; r: string; s: number; g: string[]; p?: string; to?: string; tr?: string }

const BLOCK_TAGS = new Set(['div', 'p', 'li', 'ul', 'ol', 'tr', 'details', 'summary', 'table']);
const SKIP_TAGS = new Set(['img', 'rt', 'rp']);
/** Jitendex sections that are noise in a small popup (example sentences, spelling tables, credits…). */
const SKIP_CONTENT = new Set(['forms', 'attribution', 'example-sentence', 'xref-glossary', 'sense-note', 'lang-source']);
// 4: entries keep their word class (`p`) for deinflection; 5: misc/field/dialect tags; 6: redirects, the uk tag
export const CACHE_VERSION = 6;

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

/**
 * Jitendex's tag kinds, each drawn in its own colour. A part-of-speech tag is stored bare ("noun"); the others carry a
 * kind prefix ("m:colloquial", "f:food", "d:Kansai") that the popups and Anki strip (see src/web/text/pos.ts). The misc tag
 * "kana" (JMdict uk, usually written in kana) gets its own prefix, "u:", so it can stand out.
 */
const TAG_PREFIX: Record<string, string> = { 'part-of-speech-info': '', 'misc-info': 'm:', 'field-info': 'f:', 'dialect-info': 'd:' };

function tagPrefix(n: Node): string | undefined {
  const content = n.data?.content;
  if (content === 'misc-info' && n.data?.code === 'uk') return 'u:';
  return content === undefined ? undefined : TAG_PREFIX[content];
}

/** Jitendex layout: sense-group > [part-of-speech-info…, misc-info…, field-info…, sense > glossary > li…]. One output line per sense. */
function senseLines(node: ContentNode | undefined, out: string[]): void {
  if (Array.isArray(node)) { node.forEach((n) => senseLines(n, out)); return; }
  if (!isNode(node)) return;
  if (node.data?.content === 'sense-group') {
    const pos = kids(node).filter(isNode).flatMap((k) => {
      const prefix = tagPrefix(k);
      return prefix === undefined ? [] : [prefix + flattenContent(k)];
    });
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
  if (Array.isArray(g)) return []; // a redirect: see redirectOf
  if (g.type === 'text') return [g.text];
  if (g.type === 'structured-content') {
    const lines: string[] = [];
    senseLines(g.content, lines);
    return lines.length ? lines : [tidy(flattenContent(g.content))];
  }
  return [];
}

/** The first link's href in structured content, e.g. "?query=悪どい&primary_reading=あくどい". */
function firstHref(node: ContentNode | undefined): string | undefined {
  if (Array.isArray(node)) {
    for (const n of node) { const h = firstHref(n); if (h) return h; }
    return undefined;
  }
  if (!isNode(node)) return undefined;
  if (node.tag === 'a' && typeof node.href === 'string') return node.href;
  return firstHref(node.content);
}

/** Where a redirect row points: the term from its [term, reasons] gloss, and the reading from its "⟶ term" link, if any. */
function redirectOf(glossary: Gloss[]): { to: string; tr?: string } | null {
  const target = glossary.find((g): g is [string, string[]] => Array.isArray(g));
  if (!target || typeof target[0] !== 'string' || !target[0]) return null;
  let tr: string | null = null;
  for (const g of glossary) {
    if (typeof g !== 'object' || Array.isArray(g) || g.type !== 'structured-content') continue;
    const href = firstHref(g.content);
    if (href) tr = new URLSearchParams(href.replace(/^\?/, '')).get('primary_reading');
  }
  return tr ? { to: target[0], tr } : { to: target[0] };
}

export interface BuildResult { title: string; count: number }

/** Convert a Yomitan zip into entries.jsonl + index.json. Streams one term bank at a time to bound memory. */
export function buildCache(zipFile: string, cacheDir: string, onProgress?: (pct: number) => void): BuildResult {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const zip = readZip(fs.readFileSync(zipFile));
  let title = path.basename(zipFile, '.zip');
  try {
    title = (JSON.parse(zip.read('index.json')?.toString('utf8') ?? '{}') as { title?: string }).title ?? title;
  } catch { /* keep filename as title */ }

  const out = fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'w');
  // No prototype, so terms like "constructor" are plain keys.
  const index = Object.create(null) as Record<string, number[]>;
  let offset = 0;
  let count = 0;
  const add = (key: string, off: number, len: number): void => { (index[key] ??= []).push(off, len); };
  const banks = zip.names.filter((n) => /^term_bank_\d+\.json$/.test(n));
  for (const [bi, name] of banks.entries()) {
    const rows = JSON.parse(zip.read(name)?.toString('utf8') ?? '[]') as TermRow[];
    const lines: Buffer[] = [];
    for (const [term, reading, , rules, score, glossary] of rows) {
      const glosses = Array.isArray(glossary) ? glossary : [];
      const redirect = redirectOf(glosses);
      const g = redirect ? [] : glosses.flatMap(flattenGloss).map(tidy).filter(Boolean);
      const entry: CachedEntry = { t: term, r: reading, s: score || 0, g, ...(rules ? { p: rules } : {}), ...redirect };
      const line = Buffer.from(JSON.stringify(entry) + '\n');
      add(term, offset, line.length - 1);
      if (reading && reading !== term) add(reading, offset, line.length - 1);
      offset += line.length;
      lines.push(line);
      count++;
    }
    fs.writeSync(out, Buffer.concat(lines));
    onProgress?.(Math.round(((bi + 1) / banks.length) * 100));
  }
  fs.closeSync(out);
  if (!count) throw new Error('no dictionary entries found; is this a Yomitan dictionary zip?');
  fs.writeFileSync(path.join(cacheDir, 'index.json'), JSON.stringify(index));
  return { title, count };
}

interface BuildJob { zipFile: string; cacheDir: string }

// Worker entry point: Dictionary.add starts this file with a BuildJob.
const job = workerData as Partial<BuildJob> | null;
if (!isMainThread && parentPort && job?.zipFile && job.cacheDir) {
  const port = parentPort;
  try {
    port.postMessage({ done: buildCache(job.zipFile, job.cacheDir, (pct) => port.postMessage({ pct })) });
  } catch (e) {
    port.postMessage({ error: (e as Error).message });
  }
}
