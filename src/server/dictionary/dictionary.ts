// Yomitan-format dictionary loader + longest-match lookup.
//
// Big dictionaries (Jitendex is ~500 MB of JSON, 400k entries) are far too heavy to keep parsed in memory, so each zip
// is converted once (in a worker thread, see build.ts) into a compact cache in dict/.cache/<name>/ and only a
// key -> file-offset index is kept in RAM:
//   entries.jsonl  one cleaned entry per line  {"t":term,"r":reading,"s":score,"g":[gloss lines]}
//   index.json     { "<term or reading>": [offset, length, offset, length, …] }
// Lookups also try deinflected forms (deinflect.ts), keeping only entries whose word class matches.
// The cache is rebuilt when the zip changes. Each dictionary keeps its own index so one can be removed cheaply.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { DictBuild, DictEntry, DictInfo, DictsResponse, LookupResponse } from '../../shared/api.ts';
import { CACHE_VERSION, type BuildResult, type CachedEntry } from './build.ts';
import { VS, deinflect, ruleMask } from './deinflect.ts';

/** Longest text tried as one word. */
const MAX_LOOKUP_LEN = 12;
/** Entries spelled exactly like the text kept before deinflected ones are added. */
const MAX_EXACT = 6;
/** Entries returned per lookup. */
const MAX_ENTRIES = 10;
/** Heap for the cache-building worker: Jitendex's term banks are about 500 MB of JSON. */
const BUILD_HEAP_MB = 4096;

interface Source {
  /** The zip's file name, e.g. "jitendex.zip". */
  id: string;
  title: string;
  count: number;
  fd: number;
  /** term or reading -> [offset, length, offset, length, …] */
  index: Map<string, number[]>;
}

export class Dictionary {
  /** Called whenever the installed list or a build's progress changes. `error` is set when an add failed. */
  onChange: ((error?: string) => void) | null = null;

  readonly #dir: string;
  readonly #sources: Source[] = [];
  readonly #building = new Map<string, number>();

  constructor(dir: string) {
    this.#dir = dir;
  }

  get loaded(): boolean { return this.#sources.length > 0; }
  get titles(): string[] { return this.#sources.map((s) => s.title); }
  get entryCount(): number { return this.#sources.reduce((n, s) => n + s.count, 0); }
  get dir(): string { return this.#dir; }

  items(): DictInfo[] { return this.#sources.map((s) => ({ id: s.id, title: s.title, entries: s.count })); }
  building(): DictBuild[] { return [...this.#building].map(([id, pct]) => ({ id, pct })); }
  /** The installed dictionaries and the ones being built, as the page lists them. */
  list(): DictsResponse { return { items: this.items(), building: this.building() }; }
  isBuilding(id: string): boolean { return this.#building.has(id); }

  /** Load every zip already in the dictionary folder, one after another. */
  async loadDir(): Promise<void> {
    if (!fs.existsSync(this.#dir)) return;
    for (const file of fs.readdirSync(this.#dir)) {
      if (!file.toLowerCase().endsWith('.zip')) continue;
      const t0 = Date.now();
      try {
        const n = await this.add(file);
        console.log(`[dict] loaded ${file}: ${n} entries in ${Date.now() - t0}ms`);
      } catch (e) {
        console.error(`[dict] failed to load ${file}: ${(e as Error).message}`);
      }
    }
  }

  /** Install (or reload) dict/<id>. Builds the cache in a worker first if it is missing or out of date. */
  async add(id: string): Promise<number> {
    const file = path.join(this.#dir, id);
    const cacheDir = this.#cacheDir(id);
    const st = fs.statSync(file);
    const stamp = `${CACHE_VERSION}:${st.mtimeMs}:${st.size}`;
    const metaFile = path.join(cacheDir, 'meta.json');
    this.#drop(id); // replacing: release the old cache files before they might be rebuilt
    this.#building.set(id, 0); // also covers reading a big existing cache, so the UI never reports "nothing installed" meanwhile
    this.onChange?.();
    try {
      let meta = readJsonFile<{ stamp: string } & BuildResult>(metaFile);
      if (meta?.stamp !== stamp) {
        console.log(`[dict] building cache for ${id} (first run only, may take a while)…`);
        meta = { stamp, ...(await buildInWorker(file, cacheDir, (pct) => {
          if (this.#building.get(id) === pct) return;
          this.#building.set(id, pct);
          this.onChange?.();
        })) };
        fs.writeFileSync(metaFile, JSON.stringify(meta));
      }
      const index = readJsonFile<Record<string, number[]>>(path.join(cacheDir, 'index.json')) ?? {};
      this.#sources.push({
        id, title: meta.title, count: meta.count,
        fd: fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'r'),
        index: new Map(Object.entries(index)),
      });
      this.#building.delete(id);
      this.onChange?.();
      return meta.count;
    } catch (e) {
      fs.rmSync(cacheDir, { recursive: true, force: true }); // don't leave a half-built cache behind
      this.#building.delete(id);
      this.onChange?.((e as Error).message);
      throw e;
    }
  }

  /** Uninstall: forget the dictionary and delete its zip and cache. */
  remove(id: string): void {
    const had = this.#drop(id);
    fs.rmSync(path.join(this.#dir, id), { force: true });
    fs.rmSync(this.#cacheDir(id), { recursive: true, force: true });
    if (had) this.onChange?.();
  }

  /** dict/.cache/<zip name without .zip>/ */
  #cacheDir(id: string): string {
    return path.join(this.#dir, '.cache', path.basename(id, path.extname(id)));
  }

  #drop(id: string): boolean {
    const i = this.#sources.findIndex((s) => s.id === id);
    const src = this.#sources[i];
    if (!src) return false;
    this.#sources.splice(i, 1);
    fs.closeSync(src.fd);
    return true;
  }

  /**
   * Longest prefix of `text` (up to MAX_LOOKUP_LEN chars) that is in the dictionary, either as written or as an inflection of an
   * entry (食べました -> 食べる). Entries spelled exactly like the text come first, then the deinflected ones, shortest
   * chain first (した gives 下 and 舌, then する).
   */
  lookup(text: string): LookupResponse {
    text = text.trimStart();
    for (let len = Math.min(MAX_LOOKUP_LEN, text.length); len > 0; len--) {
      const key = text.slice(0, len);
      const entries = this.#rank(this.#collect(key, 0), []).slice(0, MAX_EXACT);
      const seen = new Set(entries.map(entryId));
      const add = (list: DictEntry[]): void => {
        for (const en of list) if (!seen.has(entryId(en))) { seen.add(entryId(en)); entries.push(en); }
      };
      const cands = deinflect(key);
      if (key.endsWith('する')) cands.unshift({ text: key, mask: VS, reasons: [] });
      for (const cand of cands) {
        if (entries.length >= MAX_ENTRIES) break;
        add(this.#rank(this.#collect(cand.text, cand.mask), cand.reasons));
        add(this.#suruNoun(cand.text, cand.mask, cand.reasons));
      }
      if (entries.length) return { matched: key, length: len, entries: entries.slice(0, MAX_ENTRIES) };
    }
    return { matched: '', length: 0, entries: [] };
  }

  /** 勉強する is not an entry, but 勉強 is: a する-verb candidate whose noun is in the dictionary explains 勉強しました. */
  #suruNoun(candidate: string, mask: number, reasons: string[]): DictEntry[] {
    if (!(mask & VS) || !candidate.endsWith('する') || candidate.length < 4) return [];
    const noun = candidate.slice(0, -2);
    if (/^[\u3040-\u309f]+$/.test(noun)) return []; // all hiragana: too many accidental matches
    return this.#rank(this.#collect(noun, 0), [...reasons, 'with する']);
  }

  /**
   * Entries spelled exactly `key`. With a non-zero `mask`, only those whose word class intersects it. A redirect (a
   * search-only or old spelling, see CachedEntry) is replaced by the entries it points to, so the form itself never shows.
   */
  #collect(key: string, mask: number): { e: CachedEntry; dict: string }[] {
    const found: { e: CachedEntry; dict: string }[] = [];
    for (const src of this.#sources) {
      for (const e of this.#entries(src, key)) {
        if (mask && !(ruleMask(e.p) & mask)) continue;
        if (e.to === undefined) { found.push({ e, dict: src.title }); continue; }
        for (const target of this.#entries(src, e.to)) {
          if (target.to === undefined && target.t === e.to && (!e.tr || target.r === e.tr)) found.push({ e: target, dict: src.title });
        }
      }
    }
    return found;
  }

  /** Every cache line in `src` indexed under `key` (as a term or a reading). */
  #entries(src: Source, key: string): CachedEntry[] {
    const locs = src.index.get(key) ?? [];
    const out: CachedEntry[] = [];
    for (let i = 0; i < locs.length; i += 2) {
      const len = locs[i + 1] ?? 0;
      const buf = Buffer.alloc(len);
      fs.readSync(src.fd, buf, 0, len, locs[i] ?? 0);
      out.push(JSON.parse(buf.toString('utf8')) as CachedEntry);
    }
    return out;
  }

  #rank(found: { e: CachedEntry; dict: string }[], reasons: string[]): DictEntry[] {
    found.sort((a, b) => b.e.s - a.e.s);
    const seen = new Set<string>();
    const out: DictEntry[] = [];
    for (const { e, dict } of found) {
      const entry: DictEntry = { term: e.t, reading: e.r, glosses: e.g, dict, ...(reasons.length ? { reasons } : {}) };
      if (seen.has(entryId(entry))) continue;
      seen.add(entryId(entry));
      out.push(entry);
    }
    return out;
  }
}

const entryId = (e: DictEntry): string => `${e.term}|${e.reading}|${e.glosses.join('|')}`;

function readJsonFile<T>(file: string): T | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return null; }
}

/** Run build.ts in a worker thread so the server keeps answering while a big dictionary converts. */
function buildInWorker(zipFile: string, cacheDir: string, onProgress: (pct: number) => void): Promise<BuildResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./build.ts', import.meta.url), {
      workerData: { zipFile, cacheDir },
      resourceLimits: { maxOldGenerationSizeMb: BUILD_HEAP_MB },
    });
    worker.on('message', (m: { pct?: number; done?: BuildResult; error?: string }) => {
      if (m.pct !== undefined) onProgress(m.pct);
      else if (m.done) resolve(m.done);
      else if (m.error) reject(new Error(m.error));
    });
    worker.on('error', reject);
    worker.on('exit', (code) => { if (code !== 0) reject(new Error(`dictionary build stopped (exit ${code})`)); });
  });
}
