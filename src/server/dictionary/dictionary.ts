// The installed Yomitan dictionaries and the lookup over them.
//
// Big dictionaries (Jitendex is ~500 MB of JSON, 400k entries) are far too heavy to keep parsed in memory, so each zip is
// converted once (in a worker thread, build.ts) into a cache in dict/.cache/<zip name>/ (entries.jsonl, index.json,
// pitch.json, media/, meta.json; see docs/dictionary.md), and only its key -> file-offset index is kept in RAM. The cache is
// rebuilt when the zip changes or CACHE_VERSION is bumped.
//
// The Dictionaries panel orders them (config.json `dicts`): lookups list a dictionary's entries before those of the ones below
// it. One turned off is not loaded at all (only its meta.json is read, for the panel), so it costs no memory.
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import {
  errorMessage,
  type DictBuild,
  type DictEntry,
  type DictFreq,
  type DictInfo,
  type DictPitch,
  type DictPref,
  type DictsResponse,
  type KanjiEntry,
  type KanjiStat,
  type LookupResponse,
} from '../../shared/api.ts';
import { distributeFurigana, hasKanji } from '../../shared/furigana.ts';
import { downloadFile } from '../download.ts';
import {
  CACHE_VERSION,
  compareTerms,
  type BuildResult,
  type CachedEntry,
  type CachedKanji,
  type FreqRow,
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
import { zipStem } from './yomitan.ts';

/** Longest text tried as one word. */
const MAX_LOOKUP_LEN = 12;
/** Entries spelled exactly like the text kept from each dictionary before deinflected ones are added. */
const MAX_EXACT = 6;
/** Entries a lookup returns from each dictionary (the popups then show up to `entries` of them, config.json `dictionary`). */
const MAX_ENTRIES = 10;
/** Heap for the cache-building worker: Jitendex's term banks are about 500 MB of JSON. */
const BUILD_HEAP_MB = 4096;

/** A loaded dictionary: its open entries file and index. */
interface Source {
  /** The zip's file name, e.g. "jitendex.zip". */
  id: string;
  title: string;
  fd: number;
  /** term or reading -> [offset, length, offset, length, …], as parsed from index.json (read with Object.hasOwn) */
  index: Record<string, number[]>;
  meta: BuildResult;
  /** Pitch accent rows, when the dictionary has them (see PitchTable). */
  pitch: PitchTable | null;
  /** Frequency rows, when it has them: freq.txt, searched through freq.idx (see build.ts writeFreq). */
  freq: { fd: number; offsets: Uint32Array; count: number } | null;
  /** A kanji dictionary's characters: kanji.jsonl and character -> [offset, length]. */
  kanji: { fd: number; index: Record<string, [number, number]> } | null;
  /** Its place among the loaded dictionaries (0 = first): lookups list its entries before those of the ones below it. */
  rank: number;
}

/** What the panel shows of a dictionary, from its cache's meta.json. */
type Info = Omit<DictInfo, 'id' | 'enabled'>;

/** An installed dictionary (or one being added), in the panel's order. */
interface Installed {
  id: string;
  enabled: boolean;
  /**
   * What the panel lists it as. Null while it is added for the first time, replaced, or loaded at startup: it is then only
   * in the panel's `building` list.
   */
  info: Info | null;
  /** Its cache, while it is loaded (on). */
  source: Source | null;
}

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
  #installed: Installed[] = [];
  /** The loaded dictionaries, in order: what lookups search (kept in step with #installed by #refresh). */
  #loaded: Source[] = [];
  /** Downloads and cache builds in progress, by id. */
  readonly #building = new Map<string, Omit<DictBuild, 'id'>>();

  constructor(dir: string) {
    this.#dir = dir;
  }

  get dir(): string {
    return this.#dir;
  }
  get loaded(): boolean {
    return this.#loaded.length > 0;
  }
  get titles(): string[] {
    return this.#loaded.map(s => s.title);
  }
  /** Why lookups find nothing: no dictionary installed, or every one turned off. Null when one is loaded. */
  whyEmpty(): string | null {
    if (this.loaded) return null;
    return this.#installed.some(d => d.info)
      ? 'Every dictionary is turned off: turn one on under Dictionaries in the Firefly window.'
      : 'No dictionary installed: download Jitendex or add one under Dictionaries in the Firefly window.';
  }

  /** The installed dictionaries, on and off, in order. */
  items(): DictInfo[] {
    return this.#installed.flatMap(d =>
      d.info ? [{ ...d.info, id: d.id, enabled: d.enabled }] : [],
    );
  }
  /** The installed dictionaries and the ones being built, as the page lists them. */
  list(): DictsResponse {
    return {
      items: this.items(),
      building: [...this.#building].map(([id, b]) => ({ id, ...b })),
    };
  }
  isBuilding(id: string): boolean {
    return this.#building.has(id);
  }

  /** Load the zips already in the dictionary folder, one after another, in the saved order; the ones turned off are only listed. */
  async loadDir(prefs: DictPref[] = []): Promise<void> {
    const zips = fs
      .readdirSync(this.#dir)
      .filter(f => f.toLowerCase().endsWith('.zip'))
      .map((id): Installed => ({
        id,
        enabled: true,
        info: null,
        source: null,
      }));
    this.#installed = arrange(prefs, zips);
    for (const d of this.#installed) {
      if (d.enabled) continue;
      d.info = this.#cachedInfo(d.id);
      console.log(`[dict] ${d.id} is turned off: not loaded`);
    }
    if (this.#installed.some(d => !d.enabled)) this.onChange?.();
    for (const d of this.#installed.filter(x => x.enabled)) {
      const t0 = Date.now();
      try {
        const n = await this.add(d.id);
        console.log(
          `[dict] loaded ${d.id}: ${n} entries in ${Date.now() - t0}ms`,
        );
      } catch (e) {
        console.error(`[dict] failed to load ${d.id}: ${errorMessage(e)}`);
      }
    }
  }

  /**
   * Apply the Dictionaries panel's order and switches. A dictionary turned off is unloaded (its index is freed); one turned on
   * is loaded again, with progress as for a build. Ids not installed are ignored; installed ones missing from `list` keep
   * their place after it.
   */
  arrange(list: DictPref[]): void {
    this.#installed = arrange(list, this.#installed);
    for (const d of this.#installed) {
      if (!d.enabled && d.source) {
        this.#unload(d);
        console.log(`[dict] turned off ${d.id}`);
      } else if (d.enabled && !d.source && !this.#building.has(d.id)) {
        const t0 = Date.now();
        this.add(d.id).then(
          n =>
            console.log(
              `[dict] turned on ${d.id}: ${n} entries in ${Date.now() - t0}ms`,
            ),
          (e: unknown) =>
            console.error(`[dict] failed to load ${d.id}: ${errorMessage(e)}`),
        );
      }
    }
    this.#refresh();
    this.onPrefs?.(this.#prefs());
    this.onChange?.();
  }

  /**
   * Load dict/<id>, building its cache in a worker first if it is missing or out of date, and turn it on. Used for a new zip,
   * a replaced one, one turned on, and at startup. On failure a dictionary that was listed stays listed, turned off; one that
   * wasn't is dropped.
   */
  async add(id: string): Promise<number> {
    const file = path.join(this.#dir, id);
    const cacheDir = this.#cacheDir(id);
    const st = fs.statSync(file);
    const stamp = `${CACHE_VERSION}:${st.mtimeMs}:${st.size}`;
    let d = this.#installed.find(x => x.id === id);
    if (!d) {
      d = { id, enabled: true, info: null, source: null }; // new: last
      this.#installed.push(d);
    } else if (!d.enabled) {
      d.enabled = true; // added again while it was off: it is on now
      this.onPrefs?.(this.#prefs());
    }
    if (d.source) {
      this.#unload(d); // replacing: release the old cache files before they might be rebuilt
      d.info = null;
    }
    // Also covers reading a big existing cache, so the page never reports "nothing installed" meanwhile.
    this.#building.set(id, { stage: 'build', pct: 0 });
    this.onChange?.();
    // Reading a big cache below blocks for a few seconds: let the caller's HTTP answer and the progress event go out first.
    await setImmediate();
    try {
      let meta = readCacheJson<{ stamp: string } & BuildResult>(
        path.join(cacheDir, 'meta.json'),
      );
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
        fs.writeFileSync(
          path.join(cacheDir, 'meta.json'),
          JSON.stringify(meta),
        );
      }
      d.source = {
        id,
        title: meta.title,
        fd: fs.openSync(path.join(cacheDir, 'entries.jsonl'), 'r'),
        index:
          readCacheJson<Record<string, number[]>>(
            path.join(cacheDir, 'index.json'),
          ) ?? {},
        meta,
        pitch: meta.pitchCount
          ? readCacheJson<PitchTable>(path.join(cacheDir, 'pitch.json'))
          : null,
        freq: meta.freqCount ? openFreq(cacheDir) : null,
        kanji: meta.kanjiCount ? openKanji(cacheDir) : null,
        rank: 0,
      };
      d.info = infoOf(meta);
      this.#building.delete(id);
      this.#refresh();
      this.onChange?.();
      return d.info.entries;
    } catch (e) {
      fs.rmSync(cacheDir, { recursive: true, force: true }); // don't leave a half-built cache behind
      this.#building.delete(id);
      if (d.info) {
        d.enabled = false; // it was being turned on: it stays in the list, off
        this.onPrefs?.(this.#prefs());
      } else this.#installed = this.#installed.filter(x => x !== d);
      this.#refresh();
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
    const meta = this.#source(id)?.meta;
    if (!meta?.indexUrl) return null;
    return {
      revision: meta.revision ?? '',
      indexUrl: meta.indexUrl,
      ...(meta.downloadUrl ? { downloadUrl: meta.downloadUrl } : {}),
    };
  }

  /** A picture from an installed dictionary's cache (dict/.cache/<name>/media/<file>), or null. */
  mediaFile(id: string, file: string): string | null {
    if (!/^[\w.-]+$/.test(file) || !this.#source(id)) return null;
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
      const src = r && this.#source(r.id);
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
    const d = this.#installed.find(x => x.id === id);
    if (d?.source) this.#unload(d);
    this.#installed = this.#installed.filter(x => x !== d);
    fs.rmSync(path.join(this.#dir, id), { force: true });
    fs.rmSync(this.#cacheDir(id), { recursive: true, force: true });
    this.#refresh();
    if (d) this.onPrefs?.(this.#prefs());
    if (d?.info) this.onChange?.();
  }

  /** The order and on/off switches, as saved in config.json `dicts`. */
  #prefs(): DictPref[] {
    return this.#installed.map(({ id, enabled }) => ({ id, enabled }));
  }

  #source(id: string): Source | null {
    return this.#installed.find(d => d.id === id)?.source ?? null;
  }

  /** dict/.cache/<zip name without .zip>/ */
  #cacheDir(id: string): string {
    return path.join(this.#dir, '.cache', zipStem(id));
  }

  /** The panel's line for a dictionary that is off: from its cache's meta.json, or just its file name when there is none yet. */
  #cachedInfo(id: string): Info {
    const meta = readCacheJson<BuildResult>(
      path.join(this.#cacheDir(id), 'meta.json'),
    );
    return meta
      ? infoOf(meta)
      : { title: zipStem(id), entries: 0, updatable: false };
  }

  /** Close its entries file and let its index be collected; its panel line stays. */
  #unload(d: Installed): void {
    if (d.source) fs.closeSync(d.source.fd);
    if (d.source?.freq) fs.closeSync(d.source.freq.fd);
    if (d.source?.kanji) fs.closeSync(d.source.kanji.fd);
    d.source = null;
  }

  /** The loaded dictionaries in the panel's order, numbered. */
  #refresh(): void {
    this.#loaded = this.#installed.flatMap(d => (d.source ? [d.source] : []));
    this.#loaded.forEach((s, i) => {
      s.rank = i;
    });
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
        const fresh = list.filter(en => !seen.has(entryId(en)));
        for (const en of capPerDict(fresh, cap, perDict)) {
          seen.add(entryId(en));
          entries.push(en);
        }
      };
      add(this.#rank(this.#collect(key, 0), []), MAX_EXACT);
      const cands = deinflect(key);
      if (key.endsWith('する'))
        cands.unshift({ text: key, mask: VS, reasons: [] });
      for (const cand of cands) {
        if (entries.length >= MAX_ENTRIES * this.#loaded.length) break;
        add(
          this.#rank(this.#collect(cand.text, cand.mask), cand.reasons),
          MAX_ENTRIES,
        );
        add(this.#suruNoun(cand.text, cand.mask, cand.reasons), MAX_ENTRIES);
      }
      if (entries.length)
        return {
          matched: key,
          length: len,
          entries: this.#byFrequency(entries),
        };
    }
    const first = [...text][0] ?? '';
    const kanji = first ? this.kanji(first) : [];
    if (kanji.length) return { matched: first, length: 1, entries: [], kanji };
    return { matched: '', length: 0, entries: [] };
  }

  /** Whether a kanji dictionary is loaded (the popups then let a headword's kanji be clicked). */
  get hasKanji(): boolean {
    return this.#loaded.some(s => s.kanji);
  }

  /** The character in every loaded kanji dictionary, in dictionary order. */
  kanji(c: string): KanjiEntry[] {
    const out: KanjiEntry[] = [];
    for (const src of this.#loaded) {
      const k = src.kanji;
      if (!k || !Object.hasOwn(k.index, c)) continue;
      const [at, len] = k.index[c] ?? [0, 0];
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(k.fd, buf, 0, len, at);
      out.push(toKanji(JSON.parse(buf.toString('utf8')) as CachedKanji, src));
    }
    return out;
  }

  /**
   * Yomitan's order once the match is chosen: fewer inflections undone first, then the more frequent word (by the first
   * frequency dictionary in your order), then as found (dictionary order, then the dictionary's score). Words the frequency
   * dictionary doesn't have come after those it has.
   */
  #byFrequency(entries: DictEntry[]): DictEntry[] {
    const primary = this.#loaded.find(s => s.freq);
    const key = (e: DictEntry): number => {
      const f = primary && e.freq?.find(x => x.dict === primary.title);
      if (!f?.values.length) return Infinity;
      const values = f.values.map(v => v.value);
      return f.occurrence ? -Math.max(...values) : Math.min(...values);
    };
    return entries
      .map((e, i) => ({ e, i, r: e.reasons?.length ?? 0, k: key(e) }))
      .sort((a, b) => a.r - b.r || a.k - b.k || a.i - b.i)
      .map(x => x.e);
  }

  /** How frequent a word is, from every loaded frequency dictionary (Anki's {frequency-harmonic-rank} and {frequencies}). */
  frequencies(term: string, reading: string): DictFreq[] {
    return this.#freqOf({ t: term, r: reading, s: 0 });
  }

  /**
   * The frequency rows of an entry's spelling that fit its reading: those for that reading and those that name none. An entry
   * without a reading (研究社) takes the rows when they all have one reading, else only those that name none.
   */
  #freqOf(e: CachedEntry): DictFreq[] {
    const out: DictFreq[] = [];
    for (const src of this.#loaded) {
      if (!src.freq) continue;
      const rows = freqRows(src.freq, e.t);
      if (!rows.length) continue;
      const readings = new Set(rows.map(([r]) => r).filter(Boolean));
      const fit = rows.filter(([r]) =>
        e.r ? !r || r === e.r : !r || readings.size === 1,
      );
      if (!fit.length) continue;
      out.push({
        dict: src.title,
        values: fit.map(([, value, text]) => ({
          value,
          text: text ?? String(value),
        })),
        ...(src.meta.freqMode === 'occurrence'
          ? { occurrence: true as const }
          : {}),
      });
    }
    return out;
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
    const entries = capPerDict(read.length ? read : base, MAX_ENTRIES);
    return {
      matched: term,
      length: term.length,
      entries: this.#byFrequency(entries),
    };
  }

  /** 勉強する is not an entry, but 勉強 is: a する-verb candidate whose noun is in the dictionary explains 勉強しました. */
  #suruNoun(candidate: string, mask: number, reasons: string[]): DictEntry[] {
    if (!(mask & VS) || !candidate.endsWith('する') || candidate.length < 4)
      return [];
    const noun = candidate.slice(0, -2);
    if (/^[぀-ゟ]+$/.test(noun)) return []; // all hiragana: too many accidental matches
    return this.#rank(this.#collect(noun, 0), [...reasons, 'with する']);
  }

  /**
   * Entries spelled exactly `key`. With a non-zero `mask`, only those whose word class intersects it. A redirect (a
   * search-only or old spelling, see CachedEntry) is replaced by the entries it points to, so the form itself never shows.
   */
  #collect(key: string, mask: number): Found[] {
    const found: Found[] = [];
    for (const src of this.#loaded) {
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
    const locs = Object.hasOwn(src.index, key) ? (src.index[key] ?? []) : [];
    const out: CachedEntry[] = [];
    for (let i = 0; i < locs.length; i += 2) {
      const len = locs[i + 1] ?? 0;
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(src.fd, buf, 0, len, locs[i] ?? 0);
      out.push(JSON.parse(buf.toString('utf8')) as CachedEntry);
    }
    return out;
  }

  /** Pitch accent of the entry's reading from every loaded pitch dictionary (looked up by its spelling, else by its reading). */
  #pitchOf(e: CachedEntry): DictPitch[] {
    const out: DictPitch[] = [];
    for (const src of this.#loaded) {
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
      const entry = toEntry(f, reasons, this.#pitchOf(f.e), this.#freqOf(f.e));
      const id = entryId(entry);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(entry);
    }
    return dropReadinglessCopies(out);
  }
}

/** A cache line as the page and the helper get it: Jitendex's tags and pictures resolved, the headword's tags described. */
function toEntry(
  { e, src, via }: Found,
  reasons: string[],
  pitch: DictPitch[],
  freq: DictFreq[],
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
    ...(freq.length ? { freq } : {}),
    ...(via ? { via: { form: via.t, tags: via.b ?? [] } } : {}),
    ...(e.k ? { src: [makeRef(e.k[0], e.k[1], src.id)] } : {}),
  };
}

const entryId = (e: DictEntry): string =>
  `${e.term}|${e.reading}|${e.glosses.join('|')}`;

/**
 * Drops an entry without a reading that repeats, word for word, one of the same dictionary and spelling with a reading:
 * 研究社 (GG5) lists most words twice like that (食べる and 食べる【たべる】), which showed the word twice in the page's popup
 * and its examples twice in the merged native one, and put the row on a card twice.
 */
function dropReadinglessCopies(entries: DictEntry[]): DictEntry[] {
  const word = (e: DictEntry): string => `${e.dict}\u0000${e.term}`;
  const bare = new Set(entries.filter(e => !e.reading).map(word));
  if (!bare.size) return entries;
  const content = (e: DictEntry): string =>
    JSON.stringify([word(e), e.glosses, e.blocks, e.senses, e.forms]);
  const withReading = new Set(
    entries.filter(e => e.reading && bare.has(word(e))).map(content),
  );
  return withReading.size
    ? entries.filter(e => e.reading || !withReading.has(content(e)))
    : entries;
}

/** At most `cap` entries of each dictionary, counting in `counts` (shared between calls to cap several lists together). */
function capPerDict(
  list: DictEntry[],
  cap: number,
  counts = new Map<string, number>(),
): DictEntry[] {
  return list.filter(e => {
    const n = counts.get(e.dict) ?? 0;
    if (n >= cap) return false;
    counts.set(e.dict, n + 1);
    return true;
  });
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
function toKanji(k: CachedKanji, src: Source): KanjiEntry {
  const { badges } = src.meta;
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
    const info = Object.hasOwn(badges, name) ? badges[name] : undefined;
    const stat: KanjiStat = {
      label: info?.notes ?? name,
      value: k.s[name] ?? '',
    };
    stats[STAT_GROUP[info?.cat ?? ''] ?? 'statistics'].push(stat);
  }
  return {
    char: k.c,
    dict: src.title,
    onyomi: k.o,
    kunyomi: k.k,
    tags: k.t.map(label => {
      const info = Object.hasOwn(badges, label) ? badges[label] : undefined;
      return {
        label,
        cat: info?.cat ?? '',
        ...(info?.notes ? { title: info.notes } : {}),
      };
    }),
    meanings: k.m,
    stats,
  };
}

/** freq.txt and freq.idx of a cache (see build.ts writeFreq). */
function openFreq(cacheDir: string): Source['freq'] {
  const idx = fs.readFileSync(path.join(cacheDir, 'freq.idx'));
  // A copy, so the numbers are aligned whatever Buffer pool the file landed in.
  const offsets = new Uint32Array(
    idx.buffer.slice(idx.byteOffset, idx.byteOffset + idx.length),
  );
  return {
    fd: fs.openSync(path.join(cacheDir, 'freq.txt'), 'r'),
    offsets,
    count: offsets.length - 1,
  };
}

function openKanji(cacheDir: string): Source['kanji'] {
  const index = readCacheJson<Record<string, [number, number]>>(
    path.join(cacheDir, 'kanji.json'),
  );
  return index
    ? { fd: fs.openSync(path.join(cacheDir, 'kanji.jsonl'), 'r'), index }
    : null;
}

/** A term's frequency rows: a binary search of freq.txt, reading one line per step. */
function freqRows(f: NonNullable<Source['freq']>, term: string): FreqRow[] {
  let lo = 0,
    hi = f.count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const at = f.offsets[mid] ?? 0;
    const len = (f.offsets[mid + 1] ?? at) - at - 1;
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(f.fd, buf, 0, len, at);
    const line = buf.toString('utf8');
    const tab = line.indexOf('\t');
    const c = compareTerms(line.slice(0, tab), term);
    if (c === 0) return JSON.parse(line.slice(tab + 1)) as FreqRow[];
    if (c < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return [];
}

/** What the Dictionaries panel shows of a dictionary, from its build's details. */
function infoOf(meta: BuildResult): Info {
  return {
    title: meta.title,
    entries:
      meta.count +
      meta.pitchCount +
      (meta.freqCount ?? 0) +
      (meta.kanjiCount ?? 0),
    updatable: Boolean(meta.indexUrl),
    ...(meta.revision ? { revision: meta.revision } : {}),
    ...(meta.attribution ? { attribution: meta.attribution } : {}),
  };
}

/**
 * `wanted` (an order with switches, from config.json or the panel) applied to the installed dictionaries `current`: unknown or
 * repeated ids dropped, installed ones it doesn't list kept after it, in their current order.
 */
function arrange(wanted: DictPref[], current: Installed[]): Installed[] {
  const byId = new Map(current.map(d => [d.id, d]));
  const out: Installed[] = [];
  for (const p of wanted) {
    const d = byId.get(p.id);
    if (!d || out.includes(d)) continue;
    d.enabled = p.enabled;
    out.push(d);
  }
  for (const d of current) if (!out.includes(d)) out.push(d);
  return out;
}

/** A cache file, or null when it is missing or unreadable (the cache is then rebuilt). */
function readCacheJson<T>(file: string): T | null {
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
