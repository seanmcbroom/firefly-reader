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
// The cache is rebuilt when the zip changes. Each dictionary keeps its own index so one can be removed (or turned off) cheaply.
// The Dictionaries panel orders them (config.json `dicts`): lookups list a dictionary's entries before those of the ones below
// it. One turned off is not loaded at all: only its meta.json is read, so it costs no memory.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  errorMessage,
  type DictBuild,
  type DictEntry,
  type DictInfo,
  type DictPitch,
  type DictPref,
  type DictsResponse,
  type LookupResponse,
} from '../../shared/api.ts';
import { distributeFurigana, hasKanji } from '../../shared/furigana.ts';
import { downloadFile } from '../download.ts';
import {
  CACHE_VERSION,
  type BuildResult,
  type CachedEntry,
  type PitchTable,
} from './build.ts';
import { VS, deinflect, ruleMask } from './deinflect.ts';
import { plainGlosses, resolveSenses } from './jitendex.ts';
import {
  makeRef,
  parseRef,
  readRows,
  type OriginalRow,
  type RowRef,
} from './original.ts';

/** Longest text tried as one word. */
const MAX_LOOKUP_LEN = 12;
/** Entries spelled exactly like the text kept from each dictionary before deinflected ones are added. */
const MAX_EXACT = 6;
/** Entries a lookup returns from each dictionary (the popups then show up to `entries` of them, config.json `dictionary`). */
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
  /** Pitch accent rows, when the dictionary has them (see PitchTable). */
  pitch: PitchTable | null;
  /** Its place among the loaded dictionaries (0 = first): lookups list its entries before those of the ones below it. */
  rank: number;
}

/** What the panel shows of a dictionary that is turned off, from its cache's meta.json. */
type OffInfo = Omit<DictInfo, 'id' | 'enabled'>;

/** One cache line found for a key, the dictionary it came from, and the redirect row that led to it, if any. */
interface Found {
  e: CachedEntry;
  src: Source;
  via?: CachedEntry;
}

/** Where a dictionary's newer revisions are announced and downloaded (index.json's indexUrl / downloadUrl). */
interface UpdateSource {
  revision: string;
  indexUrl: string;
  downloadUrl?: string;
}

export class Dictionary {
  /** Called whenever the installed list or a build's progress changes. `error` is set when an add failed. */
  onChange: ((error?: string) => void) | null = null;
  /** Called when the order or which dictionaries are on changes, with the whole list to save (config.json `dicts`). */
  onPrefs: ((prefs: DictPref[]) => void) | null = null;

  readonly #dir: string;
  /** The loaded dictionaries, in order. */
  readonly #sources: Source[] = [];
  /** Installed dictionaries that are not loaded: turned off, or being turned on. */
  readonly #off = new Map<string, OffInfo>();
  /** Every installed dictionary (and one being added), in the panel's order. */
  #order: DictPref[] = [];
  readonly #building = new Map<string, Omit<DictBuild, 'id'>>();

  constructor(dir: string) {
    this.#dir = dir;
  }

  get loaded(): boolean {
    return this.#sources.length > 0;
  }
  /** Installed, whether on or off. */
  get installedCount(): number {
    return this.#sources.length + this.#off.size;
  }
  get titles(): string[] {
    return this.#sources.map(s => s.title);
  }
  /** Why lookups find nothing: no dictionary installed, or every one turned off. Null when one is loaded. */
  whyEmpty(): string | null {
    if (this.loaded) return null;
    return this.installedCount
      ? 'Every dictionary is turned off: turn one on under Dictionaries in the Hotaru window.'
      : 'No dictionary installed: download Jitendex or add one under Dictionaries in the Hotaru window.';
  }
  get dir(): string {
    return this.#dir;
  }

  /** The installed dictionaries, on and off, in order. */
  items(): DictInfo[] {
    const on = this.#sources.map((s): DictInfo => ({
      ...infoOf(s.meta),
      id: s.id,
      enabled: true,
    }));
    const off = [...this.#off].map(([id, info]): DictInfo => ({
      ...info,
      id,
      enabled: this.#order.some(p => p.id === id && p.enabled),
    }));
    return [...on, ...off].sort(
      (a, b) => this.#rankOf(a.id) - this.#rankOf(b.id),
    );
  }
  building(): DictBuild[] {
    return [...this.#building].map(([id, b]) => ({ id, ...b }));
  }
  /** The installed dictionaries and the ones being built, as the page lists them. */
  list(): DictsResponse {
    return { items: this.items(), building: this.building() };
  }
  isBuilding(id: string): boolean {
    return this.#building.has(id);
  }
  /** The order and on/off switches, as saved in config.json `dicts`. */
  prefs(): DictPref[] {
    return this.#order.map(p => ({ ...p }));
  }

  /** Load the zips already in the dictionary folder, one after another, in the saved order; the ones turned off are only listed. */
  async loadDir(prefs: DictPref[] = []): Promise<void> {
    const zips = fs
      .readdirSync(this.#dir)
      .filter(f => f.toLowerCase().endsWith('.zip'));
    this.#order = arrangeIds(
      prefs,
      zips.map(id => ({ id, enabled: true })),
    );
    for (const { id, enabled } of this.#order) {
      if (!enabled) {
        this.#off.set(id, this.#offInfo(id));
        console.log(`[dict] ${id} is turned off: not loaded`);
        continue;
      }
      const t0 = Date.now();
      try {
        const n = await this.add(id);
        console.log(
          `[dict] loaded ${id}: ${n} entries in ${Date.now() - t0}ms`,
        );
      } catch (e) {
        console.error(`[dict] failed to load ${id}: ${errorMessage(e)}`);
      }
    }
    if (this.#off.size) this.onChange?.();
  }

  /**
   * Apply the Dictionaries panel's order and switches. A dictionary turned off is dropped (its index is freed); one turned on
   * is loaded again, with progress as for a build. Ids not installed are ignored; installed ones missing from `list` keep
   * their place after it.
   */
  arrange(list: DictPref[]): void {
    this.#order = arrangeIds(list, this.#order);
    for (const { id, enabled } of this.#order) {
      const src = this.#sources.find(s => s.id === id);
      if (!enabled && src) {
        this.#off.set(id, infoOf(src.meta));
        this.#drop(id);
        console.log(`[dict] turned off ${id}`);
      } else if (enabled && this.#off.has(id) && !this.#building.has(id)) {
        const t0 = Date.now();
        this.add(id).then(
          n =>
            console.log(
              `[dict] turned on ${id}: ${n} entries in ${Date.now() - t0}ms`,
            ),
          (e: unknown) =>
            console.error(`[dict] failed to load ${id}: ${errorMessage(e)}`),
        );
      }
    }
    this.#sortSources();
    this.onPrefs?.(this.prefs());
    this.onChange?.();
  }

  /** Install (or reload) dict/<id>, turning it on. Builds the cache in a worker first if it is missing or out of date. */
  async add(id: string): Promise<number> {
    const file = path.join(this.#dir, id);
    const cacheDir = this.#cacheDir(id);
    const st = fs.statSync(file);
    const stamp = `${CACHE_VERSION}:${st.mtimeMs}:${st.size}`;
    const metaFile = path.join(cacheDir, 'meta.json');
    this.#drop(id); // replacing: release the old cache files before they might be rebuilt
    const pref = this.#order.find(p => p.id === id);
    const wasOff = pref?.enabled === false; // added again while it was off: it is on now
    if (pref) pref.enabled = true;
    else this.#order.push({ id, enabled: true }); // new: last
    if (wasOff) this.onPrefs?.(this.prefs());
    this.#building.set(id, { stage: 'build', pct: 0 }); // also covers reading a big existing cache, so the UI never reports "nothing installed" meanwhile
    this.onChange?.();
    // Reading a big cache below blocks for a few seconds: let the caller's HTTP answer and the progress event go out first.
    await new Promise(resolve => setImmediate(resolve));
    try {
      let meta = readJsonFile<{ stamp: string } & BuildResult>(metaFile);
      if (meta?.stamp !== stamp) {
        console.log(
          `[dict] building cache for ${id} (first run only, may take a while)…`,
        );
        meta = {
          stamp,
          ...(await buildInWorker(file, cacheDir, pct => {
            if (this.#building.get(id)?.pct === pct) return;
            this.#building.set(id, { stage: 'build', pct });
            this.onChange?.();
          })),
        };
        fs.writeFileSync(metaFile, JSON.stringify(meta));
      }
      const index =
        readJsonFile<Record<string, number[]>>(
          path.join(cacheDir, 'index.json'),
        ) ?? {};
      this.#sources.push({
        id,
        title: meta.title,
        count: meta.count,
        fd: fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'r'),
        index: new Map(Object.entries(index)),
        meta: { ...meta, badges: meta.badges ?? {}, tags: meta.tags ?? {} },
        pitch: meta.pitchCount
          ? readJsonFile<PitchTable>(path.join(cacheDir, 'pitch.json'))
          : null,
        rank: 0,
      });
      this.#off.delete(id);
      this.#sortSources();
      this.#building.delete(id);
      this.onChange?.();
      return meta.count + (meta.pitchCount ?? 0);
    } catch (e) {
      fs.rmSync(cacheDir, { recursive: true, force: true }); // don't leave a half-built cache behind
      this.#building.delete(id);
      const p = this.#order.find(o => o.id === id);
      if (p && this.#off.has(id)) {
        // it was being turned on: it stays in the list, off
        p.enabled = false;
        this.onPrefs?.(this.prefs());
      } else this.#order = this.#order.filter(o => o.id !== id);
      this.onChange?.(errorMessage(e));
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
      await downloadFile(url, path.join(this.#dir, id), pct => {
        this.#building.set(id, { stage: 'download', pct });
        this.onChange?.();
      });
    } catch (e) {
      this.#building.delete(id);
      this.onChange?.(`Could not download ${id}: ${errorMessage(e)}`);
      return;
    }
    this.#building.delete(id);
    await this.install(id);
  }

  /**
   * Install dict/<id>, just put there (an upload or a download): like add, but a zip that can't be read is deleted, so it
   * doesn't fail again on every start. Failures are reported through onChange and logged; they don't reject.
   */
  async install(id: string): Promise<void> {
    try {
      const n = await this.add(id);
      console.log(`[dict] installed ${id}: ${n} entries`);
    } catch (e) {
      console.error(`[dict] could not install ${id}: ${errorMessage(e)}`);
      fs.rmSync(path.join(this.#dir, id), { force: true });
    }
  }

  /** Where to look for a newer revision of an installed dictionary, if it says (Jitendex does). */
  updateSource(id: string): UpdateSource | null {
    const meta = this.#sources.find(s => s.id === id)?.meta;
    if (!meta?.indexUrl) return null;
    return {
      revision: meta.revision ?? '',
      indexUrl: meta.indexUrl,
      ...(meta.downloadUrl ? { downloadUrl: meta.downloadUrl } : {}),
    };
  }

  /** A picture from an installed dictionary's cache (dict/.cache/<name>/media/<file>), or null. */
  mediaFile(id: string, file: string): string | null {
    if (!/^[\w.-]+$/.test(file) || !this.#sources.some(s => s.id === id))
      return null;
    const full = path.join(this.#cacheDir(id), 'media', file);
    return fs.existsSync(full) ? full : null;
  }

  /**
   * The rows an entry stands for (its `src`), read back from the zips for an Anki card. Only loaded dictionaries are read, so a
   * ref can't name another file; refs that no longer match `term` are left out.
   */
  originals(refs: unknown[], term: string): OriginalRow[] {
    const found: RowRef[] = [];
    for (const ref of refs) {
      const r = parseRef(ref);
      const src = r && this.#sources.find(s => s.id === r.id);
      if (r && src)
        found.push({
          ...r,
          title: src.title,
          file: path.join(this.#dir, src.id),
        });
    }
    return readRows(found, term);
  }

  /** Uninstall: forget the dictionary (on or off) and delete its zip and cache. */
  remove(id: string): void {
    const had = this.#drop(id) || this.#off.delete(id);
    const listed = this.#order.some(p => p.id === id);
    this.#order = this.#order.filter(p => p.id !== id);
    fs.rmSync(path.join(this.#dir, id), { force: true });
    fs.rmSync(this.#cacheDir(id), { recursive: true, force: true });
    this.#sortSources();
    if (listed) this.onPrefs?.(this.prefs());
    if (had) this.onChange?.();
  }

  /** dict/.cache/<zip name without .zip>/ */
  #cacheDir(id: string): string {
    return path.join(this.#dir, '.cache', path.basename(id, path.extname(id)));
  }

  /** What the panel shows of a dictionary that is off: its cache's meta.json, or just its file name when there is no cache yet. */
  #offInfo(id: string): OffInfo {
    const meta = readJsonFile<BuildResult>(
      path.join(this.#cacheDir(id), 'meta.json'),
    );
    return meta
      ? infoOf(meta)
      : {
          title: path.basename(id, path.extname(id)),
          entries: 0,
          updatable: false,
        };
  }

  /** The dictionary's place in the order; one not listed comes last. */
  #rankOf(id: string): number {
    const i = this.#order.findIndex(p => p.id === id);
    return i < 0 ? this.#order.length : i;
  }

  /** Put the loaded dictionaries in the panel's order and number them. */
  #sortSources(): void {
    this.#sources.sort((a, b) => this.#rankOf(a.id) - this.#rankOf(b.id));
    this.#sources.forEach((s, i) => {
      s.rank = i;
    });
  }

  /** Unload: close its entries file and let its index be collected. */
  #drop(id: string): boolean {
    const i = this.#sources.findIndex(s => s.id === id);
    const src = this.#sources[i];
    if (!src) return false;
    this.#sources.splice(i, 1);
    fs.closeSync(src.fd);
    return true;
  }

  /**
   * Longest prefix of `text` (up to MAX_LOOKUP_LEN chars) that is in the dictionary, either as written or as an inflection of an
   * entry (食べました -> 食べる). Entries spelled exactly like the text come first, then the deinflected ones, shortest
   * chain first (した gives 下 and 舌, then する); at each step in dictionary order. The limits count per dictionary, so the
   * first one can't crowd out the others.
   */
  lookup(text: string): LookupResponse {
    text = text.trimStart();
    for (let len = Math.min(MAX_LOOKUP_LEN, text.length); len > 0; len--) {
      const key = text.slice(0, len);
      const entries: DictEntry[] = [];
      const seen = new Set<string>();
      const perDict = new Map<string, number>();
      const add = (list: DictEntry[], cap: number): void => {
        for (const en of list) {
          const n = perDict.get(en.dict) ?? 0;
          if (n >= cap || seen.has(entryId(en))) continue;
          seen.add(entryId(en));
          perDict.set(en.dict, n + 1);
          entries.push(en);
        }
      };
      add(this.#rank(this.#collect(key, 0), []), MAX_EXACT);
      const cands = deinflect(key);
      if (key.endsWith('する'))
        cands.unshift({ text: key, mask: VS, reasons: [] });
      for (const cand of cands) {
        if (entries.length >= MAX_ENTRIES * this.#sources.length) break;
        add(
          this.#rank(this.#collect(cand.text, cand.mask), cand.reasons),
          MAX_ENTRIES,
        );
        add(this.#suruNoun(cand.text, cand.mask, cand.reasons), MAX_ENTRIES);
      }
      if (entries.length) return { matched: key, length: len, entries };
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
    const spelled = all.filter(e => e.term === term);
    const base = spelled.length ? spelled : all;
    const read = reading ? base.filter(e => e.reading === reading) : [];
    const perDict = new Map<string, number>();
    const entries = (read.length ? read : base).filter(e => {
      const n = perDict.get(e.dict) ?? 0;
      perDict.set(e.dict, n + 1);
      return n < MAX_ENTRIES;
    });
    return { matched: term, length: term.length, entries };
  }

  /** 勉強する is not an entry, but 勉強 is: a する-verb candidate whose noun is in the dictionary explains 勉強しました. */
  #suruNoun(candidate: string, mask: number, reasons: string[]): DictEntry[] {
    if (!(mask & VS) || !candidate.endsWith('する') || candidate.length < 4)
      return [];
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
        if (e.to === undefined) {
          found.push({ e, src });
          continue;
        }
        for (const target of this.#entries(src, e.to)) {
          if (
            target.to === undefined &&
            target.t === e.to &&
            (!e.tr || target.r === e.tr)
          )
            found.push({ e: target, src, via: e });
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

  /** Pitch accent of the entry's reading from every loaded pitch dictionary (looked up by its spelling, else by its reading). */
  #pitchOf(e: CachedEntry): DictPitch[] {
    const out: DictPitch[] = [];
    for (const src of this.#sources) {
      if (!src.pitch) continue;
      const rows = src.pitch[e.t] ?? (e.r ? src.pitch[e.r] : undefined) ?? [];
      // A dictionary that gives no reading (研究社) takes the spelling's only one.
      const positions = e.r
        ? rows.find(([r]) => r === e.r)?.[1]
        : rows.length === 1
          ? rows[0]?.[1]
          : rows.find(([r]) => r === e.t)?.[1];
      if (positions) out.push({ dict: src.title, positions });
    }
    return out;
  }

  /** In dictionary order, then by each dictionary's own score (scores of different dictionaries can't be compared). */
  #rank(found: Found[], reasons: string[]): DictEntry[] {
    found.sort((a, b) => a.src.rank - b.src.rank || b.e.s - a.e.s);
    const seen = new Set<string>();
    const out: DictEntry[] = [];
    for (const f of found) {
      const entry = toEntry(f, reasons, this.#pitchOf(f.e));
      if (seen.has(entryId(entry))) continue;
      seen.add(entryId(entry));
      out.push(entry);
    }
    return out;
  }
}

/** A cache line as the page and the helper get it: Jitendex's tags and pictures resolved, the headword's tags described. */
function toEntry(
  { e, src, via }: Found,
  reasons: string[],
  pitch: DictPitch[],
): DictEntry {
  const { meta } = src;
  const media = (file: string): string =>
    `/api/dicts/media?id=${encodeURIComponent(src.id)}&f=${encodeURIComponent(file)}`;
  const senses = e.x && resolveSenses(e.x.sn, meta.tags, media);
  const badges = (e.b ?? []).map(label => {
    const info = meta.badges[label];
    return {
      label,
      cat: info?.cat ?? '',
      ...(info?.notes ? { title: info.notes } : {}),
    };
  });
  return {
    term: e.t,
    reading: e.r,
    glosses: senses ? plainGlosses(senses) : (e.g ?? []),
    dict: src.title,
    ...(reasons.length ? { reasons } : {}),
    ...(senses ? { senses } : {}),
    ...(e.d ? { blocks: e.d } : {}),
    ...(e.x?.fm ? { forms: e.x.fm } : {}),
    ...(e.q ? { seq: e.q } : {}),
    ...(badges.length ? { badges } : {}),
    ...(e.r && hasKanji(e.t) ? { furigana: distributeFurigana(e.t, e.r) } : {}),
    ...(pitch.length ? { pitch } : {}),
    ...(via ? { via: { form: via.t, tags: via.b ?? [] } } : {}),
    ...(e.k ? { src: [makeRef(e.k[0], e.k[1], src.id)] } : {}),
  };
}

const entryId = (e: DictEntry): string =>
  `${e.term}|${e.reading}|${e.glosses.join('|')}`;

/** What the Dictionaries panel shows of a dictionary, from its build's details. */
function infoOf(meta: BuildResult): OffInfo {
  return {
    title: meta.title,
    entries: meta.count + (meta.pitchCount ?? 0),
    updatable: Boolean(meta.indexUrl),
    ...(meta.revision ? { revision: meta.revision } : {}),
    ...(meta.attribution ? { attribution: meta.attribution } : {}),
  };
}

/**
 * `wanted` (an order with switches, from config.json or the panel) applied to the installed dictionaries `current`: unknown or
 * repeated ids dropped, installed ones it doesn't list appended as they are, in their current order.
 */
function arrangeIds(wanted: unknown, current: DictPref[]): DictPref[] {
  const installed = new Set(current.map(p => p.id));
  const out: DictPref[] = [];
  const placed = new Set<string>();
  for (const p of Array.isArray(wanted) ? (wanted as unknown[]) : []) {
    const id = (p as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || !installed.has(id) || placed.has(id))
      continue;
    placed.add(id);
    out.push({ id, enabled: (p as { enabled?: unknown }).enabled !== false });
  }
  for (const p of current) if (!placed.has(p.id)) out.push({ ...p });
  return out;
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Run build.ts in a worker thread so the server keeps answering while a big dictionary converts. */
function buildInWorker(
  zipFile: string,
  cacheDir: string,
  onProgress: (pct: number) => void,
): Promise<BuildResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./build.ts', import.meta.url), {
      workerData: { zipFile, cacheDir },
      resourceLimits: { maxOldGenerationSizeMb: BUILD_HEAP_MB },
    });
    worker.on(
      'message',
      (m: { pct?: number; done?: BuildResult; error?: string }) => {
        if (m.pct !== undefined) onProgress(m.pct);
        else if (m.done) resolve(m.done);
        else if (m.error) reject(new Error(m.error));
      },
    );
    worker.on('error', reject);
    worker.on('exit', code => {
      if (code !== 0)
        reject(new Error(`dictionary build stopped (exit ${code})`));
    });
  });
}
