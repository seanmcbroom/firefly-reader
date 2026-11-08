// Yomitan-format dictionary loader + longest-match lookup.
//
// Big dictionaries (Jitendex is ~500 MB of JSON, 400k entries) are far too heavy to keep parsed in memory, so each zip
// is converted once (in a worker thread, see build.ts) into a compact cache in dict/.cache/<name>/ and only a
// key -> file-offset index is kept in RAM:
//   entries.jsonl  one cleaned entry per line  {"t":term,"r":reading,"s":score,"g":[gloss lines]} (Jitendex: "x", see build.ts)
//   index.json     { "<term or reading>": [offset, length, offset, length, …] }
//   meta.json      the build's stamp, index.json details (revision, update URLs), tag bank and tag table
//   media/         pictures the entries show
// Lookups also try deinflected forms (deinflect.ts), keeping only entries whose word class matches.
// The cache is rebuilt when the zip changes. Each dictionary keeps its own index so one can be removed cheaply.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { DictBuild, DictEntry, DictInfo, DictsResponse, LookupResponse } from '../../shared/api.ts';
import { downloadFile } from '../download.ts';
import { CACHE_VERSION, type BuildResult, type CachedEntry } from './build.ts';
import { VS, deinflect, ruleMask } from './deinflect.ts';
import { plainGlosses, resolveSenses } from './jitendex.ts';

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
  meta: BuildResult;
}

/** One cache line found for a key, the dictionary it came from, and the redirect row that led to it, if any. */
interface Found { e: CachedEntry; src: Source; via?: CachedEntry }

/** Where a dictionary's newer revisions are announced and downloaded (index.json's indexUrl / downloadUrl). */
export interface UpdateSource { revision: string; indexUrl: string; downloadUrl?: string }

export class Dictionary {
  /** Called whenever the installed list or a build's progress changes. `error` is set when an add failed. */
  onChange: ((error?: string) => void) | null = null;

  readonly #dir: string;
  readonly #sources: Source[] = [];
  readonly #building = new Map<string, Omit<DictBuild, 'id'>>();

  constructor(dir: string) {
    this.#dir = dir;
  }

  get loaded(): boolean { return this.#sources.length > 0; }
  get titles(): string[] { return this.#sources.map((s) => s.title); }
  get entryCount(): number { return this.#sources.reduce((n, s) => n + s.count, 0); }
  get dir(): string { return this.#dir; }

  items(): DictInfo[] {
    return this.#sources.map((s) => ({
      id: s.id, title: s.title, entries: s.count, updatable: Boolean(s.meta.indexUrl),
      ...(s.meta.revision ? { revision: s.meta.revision } : {}), ...(s.meta.attribution ? { attribution: s.meta.attribution } : {}),
    }));
  }
  building(): DictBuild[] { return [...this.#building].map(([id, b]) => ({ id, ...b })); }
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
    this.#building.set(id, { stage: 'build', pct: 0 }); // also covers reading a big existing cache, so the UI never reports "nothing installed" meanwhile
    this.onChange?.();
    try {
      let meta = readJsonFile<{ stamp: string } & BuildResult>(metaFile);
      if (meta?.stamp !== stamp) {
        console.log(`[dict] building cache for ${id} (first run only, may take a while)…`);
        meta = { stamp, ...(await buildInWorker(file, cacheDir, (pct) => {
          if (this.#building.get(id)?.pct === pct) return;
          this.#building.set(id, { stage: 'build', pct });
          this.onChange?.();
        })) };
        fs.writeFileSync(metaFile, JSON.stringify(meta));
      }
      const index = readJsonFile<Record<string, number[]>>(path.join(cacheDir, 'index.json')) ?? {};
      this.#sources.push({
        id, title: meta.title, count: meta.count,
        fd: fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'r'),
        index: new Map(Object.entries(index)),
        meta: { ...meta, badges: meta.badges ?? {}, tags: meta.tags ?? {} },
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

  /**
   * Download a dictionary zip from `url` into dict/<id> (replacing an older revision once the download is complete), then
   * install it. Progress and failures are reported through onChange like a build; an installed copy keeps answering until
   * the download is done and the new one starts building.
   */
  async download(id: string, url: string): Promise<void> {
    if (this.#building.has(id)) return;
    this.#building.set(id, { stage: 'download', pct: 0 });
    this.onChange?.();
    try {
      fs.mkdirSync(this.#dir, { recursive: true });
      await downloadFile(url, path.join(this.#dir, id), (pct) => {
        this.#building.set(id, { stage: 'download', pct });
        this.onChange?.();
      });
    } catch (e) {
      this.#building.delete(id);
      this.onChange?.(`Could not download ${id}: ${(e as Error).message}`);
      return;
    }
    this.#building.delete(id);
    try {
      const n = await this.add(id);
      console.log(`[dict] downloaded and installed ${id}: ${n} entries`);
    } catch (e) {
      fs.rmSync(path.join(this.#dir, id), { force: true }); // don't leave a zip that fails again on every start
      throw e;
    }
  }

  /** Where to look for a newer revision of an installed dictionary, if it says (Jitendex does). */
  updateSource(id: string): UpdateSource | null {
    const meta = this.#sources.find((s) => s.id === id)?.meta;
    if (!meta?.indexUrl) return null;
    return { revision: meta.revision ?? '', indexUrl: meta.indexUrl, ...(meta.downloadUrl ? { downloadUrl: meta.downloadUrl } : {}) };
  }

  /** A picture from an installed dictionary's cache (dict/.cache/<name>/media/<file>), or null. */
  mediaFile(id: string, file: string): string | null {
    if (!/^[\w.-]+$/.test(file) || !this.#sources.some((s) => s.id === id)) return null;
    const full = path.join(this.#cacheDir(id), 'media', file);
    return fs.existsSync(full) ? full : null;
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

  /**
   * Entries for exactly `term` (a cross-reference's target): those spelled like it if any, else those read like it, narrowed
   * to `reading` when any have it.
   */
  lookupExact(term: string, reading?: string): LookupResponse {
    term = term.trim();
    const all = this.#rank(this.#collect(term, 0), []);
    const spelled = all.filter((e) => e.term === term);
    const base = spelled.length ? spelled : all;
    const read = reading ? base.filter((e) => e.reading === reading) : [];
    return { matched: term, length: term.length, entries: (read.length ? read : base).slice(0, MAX_ENTRIES) };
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
  #collect(key: string, mask: number): Found[] {
    const found: Found[] = [];
    for (const src of this.#sources) {
      for (const e of this.#entries(src, key)) {
        if (mask && !(ruleMask(e.p) & mask)) continue;
        if (e.to === undefined) { found.push({ e, src }); continue; }
        for (const target of this.#entries(src, e.to)) {
          if (target.to === undefined && target.t === e.to && (!e.tr || target.r === e.tr)) found.push({ e: target, src, via: e });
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

  #rank(found: Found[], reasons: string[]): DictEntry[] {
    found.sort((a, b) => b.e.s - a.e.s);
    const seen = new Set<string>();
    const out: DictEntry[] = [];
    for (const f of found) {
      const entry = toEntry(f, reasons);
      if (seen.has(entryId(entry))) continue;
      seen.add(entryId(entry));
      out.push(entry);
    }
    return out;
  }
}

/** A cache line as the page and the helper get it: Jitendex's tags and pictures resolved, the headword's tags described. */
function toEntry({ e, src, via }: Found, reasons: string[]): DictEntry {
  const { meta } = src;
  const media = (file: string): string => `/api/dicts/media?id=${encodeURIComponent(src.id)}&f=${encodeURIComponent(file)}`;
  const senses = e.x && resolveSenses(e.x.sn, meta.tags, media);
  const badges = (e.b ?? []).map((label) => {
    const info = meta.badges[label];
    return { label, cat: info?.cat ?? '', ...(info?.notes ? { title: info.notes } : {}) };
  });
  return {
    term: e.t, reading: e.r, glosses: senses ? plainGlosses(senses) : (e.g ?? []), dict: src.title,
    ...(reasons.length ? { reasons } : {}),
    ...(senses ? { senses } : {}),
    ...(e.x?.fm ? { forms: e.x.fm } : {}),
    ...(e.q ? { seq: e.q } : {}),
    ...(badges.length ? { badges } : {}),
    ...(via ? { via: { form: via.t, tags: via.b ?? [] } } : {}),
  };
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
