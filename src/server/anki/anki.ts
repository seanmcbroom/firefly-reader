// AnkiConnect client (https://foosoft.net/projects/anki-connect/): adds a looked-up word to Anki, Yomitan style.
// Uses Node's built-in fetch to the AnkiConnect add-on on localhost; nothing runs unless the user clicks an add button (or
// opens a card in Anki's browser).
// Field templates use Yomitan's names where there is one ({furigana}, {glossary-brief}…). {glossary} is the entry as the
// popup draws it (src/shared/entry.ts, static/card.css), following the popup's settings; {glossary-yomitan} is the dictionary's
// own formatting read back from its zip (glossary.ts), as Yomitan writes it.
import fs from 'node:fs';
import path from 'node:path';
import {
  errorMessage,
  type AnkiBackfillPreview,
  type AnkiBackfillProgress,
  type AnkiCardRequest,
  type AnkiConfig,
  type AnkiOpenRequest,
  type AnkiStatusResponse,
  type AnkiWord,
  type DictEntry,
  type DictFreq,
  type DictSection,
  type DictSettings,
} from '../../shared/api.ts';
import { entryBody } from '../../shared/entry.ts';
import {
  furiganaHtml,
  furiganaPlain,
  hasKanji,
} from '../../shared/furigana.ts';
import { escapeHtml } from '../../shared/html.ts';
import { parseTag, splitTags } from '../../shared/tags.ts';
import type { Config } from '../config.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import { trimForDisplay } from '../dictionary/jitendex.ts';
import { mergeByHeadword } from '../dictionary/merge.ts';
import type { OriginalRow } from '../dictionary/original.ts';
import {
  wrapGlossary,
  yomitanGlossary,
  type GlossaryMedia,
} from './glossary.ts';

const API_VERSION = 6;
/** The popup's look for a card's glossary: static/card.css (app/static in the release, beside app/src). */
const CARD_CSS = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'static',
  'card.css',
);
/** How long to wait for AnkiConnect before giving up (Anki may be busy syncing). */
const ANKI_TIMEOUT_MS = 8000;

/** The plain numbered glosses ("[noun, m:colloquial] pistol" -> <i>(noun, colloquial)</i> pistol): {glossary-yomitan} when the
 * dictionary's own rows can't be read back. */
function plainList(glosses: string[]): string {
  const items = glosses.map(g => {
    const { tags, text } = splitTags(g);
    const labels = tags.map(t => parseTag(t).label).join(', ');
    return `${labels ? `<i>(${escapeHtml(labels)})</i> ` : ''}${escapeHtml(text)}`;
  });
  return `<ol>${items.map(i => `<li>${i}</li>`).join('')}</ol>`;
}

let cardCss: string | null = null;
/** static/card.css, the popup's look for a card's glossary, read once. */
function cardStyle(): string {
  cardCss ??= fs
    .readFileSync(CARD_CSS, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
  return cardCss;
}

/**
 * {glossary}, {glossary-brief} and {glossary-first}: the entry drawn as the popup draws it, following Settings > Dictionary
 * popup (examples, forms). Each dictionary's part (a merged entry has several) under its name, except for `brief`;
 * `first` keeps only the first. Empty when there is nothing to show.
 */
export function popupGlossary(
  entry: DictEntry,
  display: DictSettings,
  which: 'all' | 'first' | 'brief',
): string {
  const [shown] = trimForDisplay([entry], display);
  if (!shown) return '';
  const parts: (DictEntry | DictSection)[] = shown.sections?.length
    ? which === 'first'
      ? shown.sections.slice(0, 1)
      : shown.sections
    : [shown];
  const html = parts
    .filter(p => p.glosses.length || p.senses?.length || p.blocks?.length)
    .map(
      p =>
        `${which === 'brief' ? '' : `<div class="dict">${escapeHtml(p.dict)}</div>`}` +
        entryBody(p, { card: true }),
    )
    .join('');
  return html
    ? `<div class="firefly-entry">${html}</div><style>${cardStyle()}</style>`
    : '';
}

/** The headword's kanji spelling: the headword itself when it has kanji, else the first kanji spelling of its forms. */
function kanjiOf(entry: DictEntry): string {
  if (hasKanji(entry.term)) return entry.term;
  const spellings = [
    ...(entry.forms?.kanji ?? []),
    ...(entry.sections ?? []).flatMap(s => s.forms?.kanji ?? []),
  ];
  return spellings.find(k => k !== '∅' && hasKanji(k)) ?? '';
}

/**
 * {frequency-harmonic-rank}: Yomitan's one number for a word, to sort cards by. Each rank-based dictionary's best (lowest)
 * rank, then their harmonic mean, rounded down. Empty when no frequency dictionary ranks the word.
 */
export function harmonicRank(freq: DictFreq[]): string {
  const ranks = freq
    .filter(f => !f.occurrence && f.values.length)
    .map(f => Math.min(...f.values.map(v => v.value)))
    .filter(r => r > 0);
  if (!ranks.length) return '';
  return String(
    Math.floor(ranks.length / ranks.reduce((sum, r) => sum + 1 / r, 0)),
  );
}

/** {frequencies}: every value of every frequency dictionary, as "Jiten: 189, Jiten: 13884㋕". */
export function frequencyList(freq: DictFreq[]): string {
  return freq
    .flatMap(f => f.values.map(v => `${f.dict}: ${v.text}`))
    .join(', ');
}

/** The tokens a field template can use; each is only worked out if a template uses it. */
type Tokens = Record<string, () => string>;

/**
 * Values for the {tokens}. `shot` is the screenshot's name in Anki's media; `originals` reads the entry's rows back from the
 * dictionary zips (only called for {glossary-yomitan}); pictures those rows show are collected in `media`. `display`: the
 * popups' settings, which the glossary follows.
 */
function tokens(
  card: AnkiCardRequest,
  shot: string | null,
  originals: () => OriginalRow[],
  media: GlossaryMedia,
  display: DictSettings,
  freq: () => DictFreq[],
): Tokens {
  const { entry } = card;
  let ranks: DictFreq[] | undefined;
  const frequencies = (): DictFreq[] => (ranks ??= freq());
  const s = card.sentence ?? '';
  const start = Math.max(0, Math.min(card.start ?? 0, s.length));
  const end = Math.max(start, Math.min(start + (card.len ?? 0), s.length));
  // As Yomitan writes it: the dictionary's own rows, else the plain glosses (a merged entry's under each dictionary's name).
  const yomitan = (): string => {
    const rows = originals();
    if (rows.length) return yomitanGlossary(rows, {}, media);
    const list =
      entry.sections && entry.sections.length > 1
        ? entry.sections
            .map(
              x =>
                `<div><b>${escapeHtml(x.dict)}</b>${plainList(x.glosses)}</div>`,
            )
            .join('')
        : entry.glosses.length
          ? plainList(entry.glosses)
          : '';
    return list ? wrapGlossary(list) : '';
  };
  return {
    expression: () => escapeHtml(entry.term),
    reading: () => escapeHtml(entry.reading),
    furigana: () => furiganaHtml(entry.term, entry.reading),
    'furigana-plain': () =>
      escapeHtml(furiganaPlain(entry.term, entry.reading)),
    kanji: () => escapeHtml(kanjiOf(entry)),
    glossary: () => popupGlossary(entry, display, 'all'),
    'glossary-brief': () => popupGlossary(entry, display, 'brief'),
    'glossary-first': () => popupGlossary(entry, display, 'first'),
    'glossary-yomitan': yomitan,
    sentence: () =>
      s
        ? `${escapeHtml(s.slice(0, start))}${end > start ? `<b>${escapeHtml(s.slice(start, end))}</b>` : ''}${escapeHtml(s.slice(end))}`
        : '',
    'sentence-plain': () => escapeHtml(s),
    screenshot: () => (shot ? `<img src="${escapeHtml(shot)}">` : ''),
    dictionary: () => escapeHtml(entry.dict),
    'frequency-harmonic-rank': () => harmonicRank(frequencies()),
    frequencies: () => escapeHtml(frequencyList(frequencies())),
  };
}

/** Fill a field template: "{expression}" etc. Unknown tokens are left as typed so a typo is visible on the card. */
function renderTemplate(
  template: string,
  t: Tokens,
  done: Map<string, string>,
): string {
  return template.replace(/\{([a-z-]+)\}/g, (whole, name: string) => {
    const get = Object.hasOwn(t, name) ? t[name] : undefined;
    if (!get) return whole;
    let value = done.get(name);
    if (value === undefined) {
      value = get();
      done.set(name, value);
    }
    return value;
  });
}

/** The text of a note field: tags dropped, entities undone (a field made from {expression} is HTML-escaped). */
function fieldText(html: string | undefined): string {
  return (html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/** Escapes what Anki's search treats specially inside a quoted value. */
const searchValue = (s: string): string => s.replace(/[\\"*_]/g, '\\$&');

const GLOSSARY_TOKEN = /\{glossary(-brief|-first|-yomitan)?\}/;

interface NoteInfo {
  noteId: number;
  tags: string[];
  fields: Record<string, { value: string }>;
}

/**
 * The note fields a backfill reads (expression, reading, and kanji if a field has it) and rewrites (glossary), from the card
 * field templates.
 */
function backfillFields(c: AnkiConfig): {
  expression?: string;
  reading?: string;
  kanji?: string;
  glossary: string[];
} {
  const named = (token: string): string | undefined =>
    Object.entries(c.fields).find(([, t]) => t.trim() === token)?.[0];
  return {
    expression: named('{expression}'),
    reading: named('{reading}'),
    kanji: named('{kanji}'),
    glossary: Object.entries(c.fields)
      .filter(([, t]) => GLOSSARY_TOKEN.test(t))
      .map(([name]) => name),
  };
}

/** Why a backfill can't run with these card settings, or null. */
function backfillProblem(
  c: AnkiConfig,
  f: ReturnType<typeof backfillFields>,
): string | null {
  if (!c.model) return 'Choose a note type first.';
  if (!c.tags.length) return 'Set a tag first: only notes with it are changed.';
  if (!f.glossary.length) return 'No field uses {glossary}.';
  if (!f.expression || !f.reading)
    return 'Notes are matched by two fields: one set to {expression} and one set to {reading}.';
  return null;
}

/** One note a backfill will rewrite, with the entry that gives it a glossary. */
interface BackfillJob {
  noteId: number;
  entry: DictEntry;
}

interface Note {
  deckName: string;
  modelName: string;
  fields: Record<string, string>;
  tags: string[];
  options: { allowDuplicate: boolean; duplicateScope: string };
}

export class Anki {
  readonly #app: Config;
  readonly #dict: Dictionary;
  #backfilling = false;

  /** `app` is the running config: its `anki` part is read at each call, so a change in Settings applies at once. */
  constructor(app: Config, dict: Dictionary) {
    this.#app = app;
    this.#dict = dict;
  }

  async #invoke<T>(
    action: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.#app.anki.url, {
        method: 'POST',
        body: JSON.stringify({ action, version: API_VERSION, params }),
        signal: AbortSignal.timeout(ANKI_TIMEOUT_MS),
      });
    } catch {
      throw new Error(
        "Can't reach Anki. Open Anki with the AnkiConnect add-on installed.",
      );
    }
    // Something else on that address (another program, a wrong port) answers, but not like AnkiConnect.
    const notAnki = `${this.#app.anki.url} is not AnkiConnect`;
    if (!res.ok) throw new Error(`${notAnki} (HTTP ${res.status})`);
    let out: { result: T; error: string | null };
    try {
      out = (await res.json()) as { result: T; error: string | null };
    } catch {
      throw new Error(notAnki);
    }
    if (out.error) throw new Error(out.error);
    return out.result;
  }

  async status(): Promise<AnkiStatusResponse> {
    try {
      const version = await this.#invoke<number>('version');
      const [decks, models] = await Promise.all([
        this.#invoke<string[]>('deckNames'),
        this.#invoke<string[]>('modelNames'),
      ]);
      return {
        connected: true,
        version,
        decks: decks.sort(),
        models: models.sort(),
      };
    } catch (e) {
      return {
        connected: false,
        decks: [],
        models: [],
        error: errorMessage(e),
      };
    }
  }

  fields(model: string): Promise<string[]> {
    return this.#invoke<string[]>('modelFieldNames', { modelName: model });
  }

  /** The note for `card`, and which tokens its templates used. */
  #note(
    card: AnkiCardRequest,
    shot: string | null,
    media: GlossaryMedia,
  ): { note: Note; used: Set<string> } {
    const c = this.#app.anki;
    let rows: OriginalRow[] | undefined;
    const { entry } = card;
    const originals = (): OriginalRow[] =>
      (rows ??= this.#dict.originals(
        Array.isArray(entry.src) ? entry.src : [],
        entry.term,
      ));
    // From the dictionaries, not the entry: the popup may hide its frequency tags (Settings), and the backfill has no popup.
    const t = tokens(card, shot, originals, media, this.#app.dictionary, () =>
      this.#dict.frequencies(entry.term, entry.reading),
    );
    const done = new Map<string, string>();
    const fields: Record<string, string> = {};
    for (const [name, template] of Object.entries(c.fields))
      fields[name] = renderTemplate(template, t, done);
    const note = {
      deckName: c.deck,
      modelName: c.model,
      fields,
      tags: c.tags,
      options: { allowDuplicate: c.allowDuplicates, duplicateScope: 'deck' },
    };
    return { note, used: new Set(done.keys()) };
  }

  /** For each word: can a card be added (true), or is it already in the deck (false)? Reads no dictionary zips. */
  async canAdd(words: { term: string; reading: string }[]): Promise<boolean[]> {
    const notes = words.map(
      w =>
        this.#note(
          {
            entry: { term: w.term, reading: w.reading, glosses: [], dict: '' },
          },
          null,
          new Map(),
        ).note,
    );
    return this.#invoke<boolean[]>('canAddNotes', { notes });
  }

  async add(card: AnkiCardRequest): Promise<number> {
    const shot = card.image
      ? `firefly_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.jpg`
      : null;
    const media: GlossaryMedia = new Map();
    const { note, used } = this.#note(card, shot, media);
    // Pictures go in first, so the card never shows a missing one: the screenshot only when a field shows it.
    const uploads = [...media].map(([filename, data]) =>
      this.#invoke('storeMediaFile', {
        filename,
        data: data.toString('base64'),
      }),
    );
    if (shot && card.image && used.has('screenshot'))
      uploads.push(
        this.#invoke('storeMediaFile', { filename: shot, data: card.image }),
      );
    await Promise.all(uploads);
    return this.#invoke<number>('addNote', { note });
  }

  /**
   * Shows the word's card in Anki's browser (AnkiConnect `guiBrowse`): the note `noteId` while it exists, else the deck's
   * notes Anki counts as the word's duplicates. Resolves with how many notes it shows; throws when there are none.
   */
  async open(target: AnkiOpenRequest): Promise<number> {
    let ids = target.noteId
      ? await this.#invoke<number[]>('findNotes', {
          query: `nid:${target.noteId}`,
        })
      : [];
    if (!ids.length) ids = await this.#notesOf(target);
    if (!ids.length)
      throw new Error(`No card for ${target.term} in ${this.#app.anki.deck}.`);
    await this.#invoke('guiBrowse', { query: `nid:${ids.join(',')}` });
    return ids.length;
  }

  /**
   * The deck's notes of the card note type whose first field is the word's, as Anki's duplicate check (and `canAdd`) sees
   * it: Anki's own `dupe:` search, which compares the first field without its HTML.
   */
  async #notesOf(word: AnkiWord): Promise<number[]> {
    const c = this.#app.anki;
    const [names, models] = await Promise.all([
      this.#invoke<string[]>('modelFieldNames', { modelName: c.model }),
      this.#invoke<Record<string, number>>('modelNamesAndIds'),
    ]);
    const first = names[0];
    const model = models[c.model];
    if (first === undefined || model === undefined) return [];
    const entry = { ...word, glosses: [], dict: '' };
    const value = this.#note({ entry }, null, new Map()).note.fields[first];
    if (!value?.trim()) return [];
    const dupe = `dupe:${model},${value}`.replace(/[\\"]/g, '\\$&');
    return this.#invoke<number[]>('findNotes', {
      query: `"${dupe}" deck:"${searchValue(c.deck)}"`,
    });
  }

  get backfilling(): boolean {
    return this.#backfilling;
  }

  /**
   * The notes a backfill may touch: those with every card tag and the card note type, matched by expression and reading to a
   * loaded dictionary entry. Nothing else in the collection is looked at.
   */
  async #scan(): Promise<{
    preview: AnkiBackfillPreview;
    jobs: BackfillJob[];
  }> {
    const c = this.#app.anki;
    const preview: AnkiBackfillPreview = {
      notes: 0,
      matched: 0,
      notFound: 0,
      readingMismatch: 0,
      ambiguous: 0,
      unreadable: 0,
      tags: c.tags,
      model: c.model,
    };
    const f = backfillFields(c);
    const problem = backfillProblem(c, f);
    if (problem || !f.expression || !f.reading)
      return { preview: { ...preview, problem: problem ?? '' }, jobs: [] };
    const query = [
      `note:"${searchValue(c.model)}"`,
      ...c.tags.map(t => `tag:"${searchValue(t)}"`),
    ].join(' ');
    const ids = await this.#invoke<number[]>('findNotes', { query });
    preview.notes = ids.length;
    const jobs: BackfillJob[] = [];
    const wanted = c.tags.map(t => t.toLowerCase());
    for (let i = 0; i < ids.length; i += 200) {
      const infos = await this.#invoke<NoteInfo[]>('notesInfo', {
        notes: ids.slice(i, i + 200),
      });
      for (const n of infos) {
        const have = n.tags.map(t => t.toLowerCase());
        if (!wanted.every(t => have.includes(t))) continue; // the search said so; checked again before writing
        const term = fieldText(n.fields[f.expression]?.value);
        const reading = fieldText(n.fields[f.reading]?.value);
        if (!term) {
          preview.unreadable++;
          continue;
        }
        const kanji = f.kanji ? fieldText(n.fields[f.kanji]?.value) : '';
        const head = this.#headword(term, reading, kanji);
        if (head === null) {
          preview.ambiguous++;
          continue;
        }
        const spelled = this.#spelled(head, reading);
        if (!spelled.length) {
          preview.notFound++;
          continue;
        }
        // The word as the native popup shows it: one entry with a section per dictionary, a reading-less dictionary's folded
        // in. A reading-less entry (or note) stands for the headword itself.
        const entry = mergeByHeadword(spelled).find(
          e => (e.reading || e.term) === (reading || term),
        );
        if (!entry) {
          preview.readingMismatch++;
          continue;
        }
        jobs.push({ noteId: n.noteId, entry });
        preview.matched++;
      }
    }
    return { preview, jobs };
  }

  /**
   * The dictionary entries spelled `term`, read `reading` when any are, and those of dictionaries that give no reading (研究社),
   * which lookupExact leaves out once some are read that way (asked without the reading, it could cut the one read that way
   * off: it keeps 10 per dictionary).
   */
  #spelled(term: string, reading: string): DictEntry[] {
    const spelled = (r?: string): DictEntry[] =>
      this.#dict.lookupExact(term, r).entries.filter(e => e.term === term);
    const own = spelled(reading || undefined);
    const bare = own.some(e => !e.reading)
      ? []
      : spelled().filter(e => !e.reading);
    return [...own, ...bare];
  }

  /**
   * The headword a note is about. Usually its expression. An expression in kana only (かける, たくさん) that no entry is
   * spelled as is matched reading to reading, in the first dictionary (in your order) with an entry read that way: its word
   * (沢山). Spellings of one word (相変わらず, 相変らず) share the dictionary's sequence number and count once; when several
   * words are read alike, the note's {kanji} field chooses (掛ける, not 欠ける). Null when it can't: the backfill won't guess.
   */
  #headword(term: string, reading: string, kanji: string): string | null {
    if (hasKanji(term) || this.#spelled(term, reading).length) return term;
    const want = reading || term;
    const keys = reading && reading !== term ? [term, reading] : [term];
    const read = keys
      .flatMap(k => this.#dict.lookupExact(k).entries)
      .filter(e => e.reading === want);
    const dict = read[0]?.dict;
    if (dict === undefined) return term; // nothing read that way: counted as not found
    const words = new Map<string, DictEntry[]>(); // one word's spellings, best first
    for (const e of read) {
      if (e.dict !== dict) continue;
      const id = e.seq === undefined ? `t:${e.term}` : `q:${e.seq}`;
      words.set(id, [...(words.get(id) ?? []), e]);
    }
    let found = [...words.values()];
    if (found.length > 1 && hasKanji(kanji))
      found = found.filter(w => w.some(e => e.term === kanji));
    const [word] = found;
    return found.length === 1 && word?.[0] ? word[0].term : null;
  }

  /** Counts for the confirmation: what a backfill would change, without changing anything. */
  async backfillPreview(): Promise<AnkiBackfillPreview> {
    return (await this.#scan()).preview;
  }

  /**
   * Rebuilds the glossary fields of the notes `backfillPreview` counts as matched, from the dictionaries loaded now, replacing
   * what they hold. Other fields are left alone, and a note whose glossary would come out empty is skipped, not blanked.
   * Resolves with the final progress (its `error` set when it stopped part way); one run at a time (see `backfilling`).
   */
  async backfill(
    progress: (p: AnkiBackfillProgress) => void,
  ): Promise<AnkiBackfillProgress> {
    this.#backfilling = true;
    const p: AnkiBackfillProgress = {
      done: 0,
      total: 0,
      updated: 0,
      skipped: 0,
    };
    try {
      const { jobs } = await this.#scan();
      p.total = jobs.length;
      const glossary = backfillFields(this.#app.anki).glossary;
      const stored = new Set<string>();
      progress({ ...p });
      for (const job of jobs) {
        const media: GlossaryMedia = new Map();
        const { note } = this.#note({ entry: job.entry }, null, media);
        const fields = Object.fromEntries(
          glossary.map(name => [name, note.fields[name] ?? '']),
        );
        if (
          Object.values(fields).some(v => !fieldText(v) && !v.includes('<img'))
        ) {
          p.skipped++;
        } else {
          for (const [filename, data] of media) {
            if (stored.has(filename)) continue;
            await this.#invoke('storeMediaFile', {
              filename,
              data: data.toString('base64'),
            });
            stored.add(filename);
          }
          await this.#invoke('updateNoteFields', {
            note: { id: job.noteId, fields },
          });
          p.updated++;
        }
        p.done++;
        if (p.done % 5 === 0) progress({ ...p });
      }
      p.finished = true;
      return p;
    } catch (e) {
      p.error = errorMessage(e);
      return p;
    } finally {
      this.#backfilling = false;
    }
  }
}
