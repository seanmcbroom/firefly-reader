// AnkiConnect client (https://foosoft.net/projects/anki-connect/): adds a looked-up word to Anki, Yomitan style.
// Uses Node's built-in fetch to the AnkiConnect add-on on localhost; nothing runs unless the user clicks an add button.
// Field templates use Yomitan's names where there is one ({furigana}, {glossary-brief}…), and {glossary} is the
// dictionary's own formatting read back from its zip (glossary.ts), so the cards match the ones Yomitan makes.
import type {
  AnkiAddResponse,
  AnkiBackfillPreview,
  AnkiBackfillProgress,
  AnkiCardRequest,
  AnkiConfig,
  AnkiState,
  AnkiStatusResponse,
  DictEntry,
} from '../../shared/api.ts';
import {
  furiganaHtml,
  furiganaPlain,
  hasKanji,
} from '../../shared/furigana.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import type { OriginalRow } from '../dictionary/original.ts';
import {
  wrapGlossary,
  yomitanGlossary,
  type GlossaryMedia,
} from './glossary.ts';

const API_VERSION = 6;
/** How long to wait for AnkiConnect before giving up (Anki may be busy syncing). */
const ANKI_TIMEOUT_MS = 8000;

export const DEFAULT_ANKI: AnkiConfig = {
  url: 'http://127.0.0.1:8765',
  deck: '',
  model: '',
  fields: {},
  tags: ['yomiberry'],
  allowDuplicates: false,
};

/** An add button is only shown once a deck, a note type and at least one field template are set. */
export function ankiConfigured(c: AnkiConfig): boolean {
  return Boolean(
    c.deck && c.model && Object.values(c.fields).some(t => t.trim()),
  );
}

/**
 * Add buttons show (`configured`), and a field uses {sentence-audio} (`clip`): only then do the helper and the page keep
 * game audio for clips, since recording is work done all the time.
 */
export function ankiState(c: AnkiConfig): AnkiState {
  const configured = ankiConfigured(c);
  return {
    configured,
    clip:
      configured &&
      Object.values(c.fields).some(t => t.includes('{sentence-audio}')),
  };
}

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** A gloss like "[v1, vi] to be late" -> tags and text. (Jitendex puts the part of speech in square brackets.) */
function splitGloss(g: string): { tags: string; text: string } {
  const m = /^\[([^\]]*)\]\s*(.*)$/s.exec(g);
  // Drop the kind prefixes plainGlosses() gives misc, field, dialect and kana tags ("u:kana" -> "kana"; dictionary/jitendex.ts).
  const tags = (m?.[1] ?? '')
    .split(', ')
    .map(t => (/^[mfdu]:/.test(t) ? t.slice(2) : t))
    .join(', ');
  return m ? { tags, text: m[2] ?? '' } : { tags: '', text: g };
}

/** The plain numbered glosses: the glossary when the dictionary's own rows can't be read back. */
function plainList(glosses: string[]): string {
  return `<ol>${glosses
    .map(g => {
      const { tags, text } = splitGloss(g);
      return `<li>${tags ? `<i>(${escapeHtml(tags)})</i> ` : ''}${escapeHtml(text)}</li>`;
    })
    .join('')}</ol>`;
}

/** The headword's kanji spelling: the headword itself when it has kanji, else the first kanji spelling of its forms. */
function kanjiOf(entry: Omit<DictEntry, 'seen'>): string {
  if (hasKanji(entry.term)) return entry.term;
  const spellings = [
    ...(entry.forms?.kanji ?? []),
    ...(entry.sections ?? []).flatMap(s => s.forms?.kanji ?? []),
  ];
  return spellings.find(k => k !== '∅' && hasKanji(k)) ?? '';
}

/** The tokens a field template can use; each is only worked out if a template uses it. */
type Tokens = Record<string, () => string>;

const TOKEN = /\{([a-z-]+)\}/g;

/** The {tokens} the card field templates use. */
function usedTokens(c: AnkiConfig): Set<string> {
  return new Set(
    Object.values(c.fields).flatMap(t =>
      [...t.matchAll(TOKEN)].map(m => m[1] ?? ''),
    ),
  );
}

/**
 * What a card has that is worked out before its fields: the names of its screenshot and its game audio clip in Anki's media,
 * and the sentence's translation.
 */
interface Prepared {
  shot: string | null;
  sound: string | null;
  translation: string;
}
const NOTHING_PREPARED: Prepared = { shot: null, sound: null, translation: '' };

/**
 * Values for the {tokens}. `originals` reads the entry's rows back from the dictionary zips (only called for a glossary token);
 * pictures those rows show are collected in `media`.
 */
function tokens(
  card: AnkiCardRequest,
  { shot, sound, translation }: Prepared,
  originals: () => OriginalRow[],
  media: GlossaryMedia,
): Tokens {
  const { entry } = card;
  const s = card.sentence ?? '';
  const start = Math.max(0, Math.min(card.start ?? 0, s.length));
  const end = Math.max(start, Math.min(start + (card.len ?? 0), s.length));
  // A merged entry keeps each dictionary's senses under its name, as in the popup.
  const plain = (first: boolean): string => {
    const sections =
      entry.sections && entry.sections.length > 1
        ? first
          ? entry.sections.slice(0, 1)
          : entry.sections
        : null;
    if (sections)
      return sections
        .map(
          x => `<div><b>${escapeHtml(x.dict)}</b>${plainList(x.glosses)}</div>`,
        )
        .join('');
    return entry.glosses.length ? plainList(entry.glosses) : '';
  };
  const glossary = (which: 'all' | 'first' | 'brief'): string => {
    const all = originals();
    const rows = which === 'first' ? all.filter(r => r.id === all[0]?.id) : all;
    if (rows.length)
      return yomitanGlossary(rows, { brief: which === 'brief' }, media);
    const list = plain(which === 'first');
    return list ? wrapGlossary(list) : '';
  };
  return {
    expression: () => escapeHtml(entry.term),
    reading: () => escapeHtml(entry.reading),
    furigana: () => furiganaHtml(entry.term, entry.reading),
    'furigana-plain': () =>
      escapeHtml(furiganaPlain(entry.term, entry.reading)),
    kanji: () => escapeHtml(kanjiOf(entry)),
    glossary: () => glossary('all'),
    'glossary-brief': () => glossary('brief'),
    'glossary-first': () => glossary('first'),
    sentence: () =>
      s
        ? `${escapeHtml(s.slice(0, start))}${end > start ? `<b>${escapeHtml(s.slice(start, end))}</b>` : ''}${escapeHtml(s.slice(end))}`
        : '',
    'sentence-plain': () => escapeHtml(s),
    'sentence-translation': () => escapeHtml(translation),
    'sentence-audio': () => (sound ? `[sound:${sound}]` : ''),
    screenshot: () => (shot ? `<img src="${escapeHtml(shot)}">` : ''),
    dictionary: () => escapeHtml(entry.dict),
  };
}

/** Fill a field template: "{expression}" etc. Unknown tokens are left as typed so a typo is visible on the card. */
function renderTemplate(
  template: string,
  t: Tokens,
  done: Map<string, string>,
): string {
  return template.replace(TOKEN, (whole, name: string) => {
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

const GLOSSARY_TOKEN = /\{glossary(-brief|-first)?\}/;

interface NoteInfo {
  noteId: number;
  tags: string[];
  fields: Record<string, { value: string }>;
}

/** The note fields a backfill reads (expression, reading) and rewrites (glossary), from the card field templates. */
function backfillFields(c: AnkiConfig): {
  expression?: string;
  reading?: string;
  glossary: string[];
} {
  const named = (token: string): string | undefined =>
    Object.entries(c.fields).find(([, t]) => t.trim() === token)?.[0];
  return {
    expression: named('{expression}'),
    reading: named('{reading}'),
    glossary: Object.entries(c.fields)
      .filter(([, t]) => GLOSSARY_TOKEN.test(t))
      .map(([name]) => name),
  };
}

/** One note a backfill will rewrite, with the entry that gives it a glossary. */
interface BackfillJob {
  noteId: number;
  entry: Omit<DictEntry, 'seen'>;
}

interface Note {
  deckName: string;
  modelName: string;
  fields: Record<string, string>;
  tags: string[];
  options: { allowDuplicate: boolean; duplicateScope: string };
}

export class Anki {
  readonly #config: () => AnkiConfig;
  readonly #dict: Dictionary;
  /** A sentence in English ({sentence-translation}); '' when there is no Claude key. */
  readonly #translate: (sentence: string) => Promise<string>;
  #backfilling = false;

  constructor(
    config: () => AnkiConfig,
    dict: Dictionary,
    translate: (sentence: string) => Promise<string>,
  ) {
    this.#config = config;
    this.#dict = dict;
    this.#translate = translate;
  }

  async #invoke<T>(
    action: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.#config().url, {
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
    const notAnki = `${this.#config().url} is not AnkiConnect`;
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
        error: (e as Error).message,
      };
    }
  }

  fields(model: string): Promise<string[]> {
    return this.#invoke<string[]>('modelFieldNames', { modelName: model });
  }

  /** The note for `card`, and which tokens its templates used. */
  #note(
    card: AnkiCardRequest,
    prepared: Prepared,
    media: GlossaryMedia,
  ): { note: Note; used: Set<string> } {
    const c = this.#config();
    let rows: OriginalRow[] | undefined;
    const { entry } = card;
    const originals = (): OriginalRow[] =>
      (rows ??= this.#dict.originals(
        Array.isArray(entry.src) ? entry.src : [],
        entry.term,
      ));
    const t = tokens(card, prepared, originals, media);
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
          NOTHING_PREPARED,
          new Map(),
        ).note,
    );
    return this.#invoke<boolean[]>('canAddNotes', { notes });
  }

  async add(card: AnkiCardRequest): Promise<AnkiAddResponse> {
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const shot = card.image ? `yomiberry_${id}.jpg` : null;
    const sound = card.audio ? `yomiberry_${id}.wav` : null;
    // The translation is asked for only when a field shows it. If Claude fails, the card is still added, without it.
    let translation = '';
    let warning: string | undefined;
    if (usedTokens(this.#config()).has('sentence-translation') && card.sentence)
      try {
        translation = await this.#translate(card.sentence);
      } catch (e) {
        warning = `Added without a translation: ${(e as Error).message}.`;
      }
    const media: GlossaryMedia = new Map();
    const { note, used } = this.#note(
      card,
      { shot, sound, translation },
      media,
    );
    // Media goes in first, so the card never shows a missing file: the screenshot and the clip only when a field uses them.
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
    if (sound && card.audio && used.has('sentence-audio'))
      uploads.push(
        this.#invoke('storeMediaFile', { filename: sound, data: card.audio }),
      );
    await Promise.all(uploads);
    const noteId = await this.#invoke<number>('addNote', { note });
    return warning ? { noteId, warning } : { noteId };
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
    const c = this.#config();
    const preview: AnkiBackfillPreview = {
      notes: 0,
      matched: 0,
      notFound: 0,
      readingMismatch: 0,
      unreadable: 0,
      tags: c.tags,
      model: c.model,
    };
    const f = backfillFields(c);
    const problem = !c.model
      ? 'Choose a note type first.'
      : !c.tags.length
        ? 'Set a tag first: only notes with it are changed.'
        : !f.glossary.length
          ? 'No field uses {glossary}.'
          : !f.expression || !f.reading
            ? 'Notes are matched by two fields: one set to {expression} and one set to {reading}.'
            : '';
    if (problem || !f.expression || !f.reading)
      return { preview: { ...preview, problem }, jobs: [] };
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
        const spelled = this.#dict
          .lookupExact(term, reading)
          .entries.filter(e => e.term === term);
        if (!spelled.length) {
          preview.notFound++;
          continue;
        }
        // A reading-less dictionary entry (or note) stands for the headword itself.
        const same = spelled.filter(
          e => (e.reading || e.term) === (reading || term),
        );
        const first = same[0];
        if (!first) {
          preview.readingMismatch++;
          continue;
        }
        const src = same.flatMap(e => e.src ?? []);
        const { seen: _seen, ...entry } = first;
        jobs.push({
          noteId: n.noteId,
          entry: { ...entry, ...(src.length ? { src } : {}) },
        });
        preview.matched++;
      }
    }
    return { preview, jobs };
  }

  /** Counts for the confirmation: what a backfill would change, without changing anything. */
  async backfillPreview(): Promise<AnkiBackfillPreview> {
    return (await this.#scan()).preview;
  }

  /**
   * Rebuilds the glossary fields of the notes `backfillPreview` counts as matched, from the dictionaries loaded now, replacing
   * what they hold. Other fields are left alone, and a note whose glossary would come out empty is skipped, not blanked.
   */
  async backfill(
    progress: (p: AnkiBackfillProgress) => void,
  ): Promise<AnkiBackfillProgress> {
    if (this.#backfilling) throw new Error('A backfill is already running.');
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
      const glossary = backfillFields(this.#config()).glossary;
      const stored = new Set<string>();
      progress({ ...p });
      for (const job of jobs) {
        const media: GlossaryMedia = new Map();
        const { note } = this.#note(
          { entry: job.entry },
          NOTHING_PREPARED,
          media,
        );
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
      p.error = (e as Error).message;
      throw Object.assign(new Error(p.error), { progress: p });
    } finally {
      this.#backfilling = false;
    }
  }
}
