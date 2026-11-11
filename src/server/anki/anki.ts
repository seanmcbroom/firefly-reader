// AnkiConnect client (https://foosoft.net/projects/anki-connect/): adds a looked-up word to Anki, Yomitan style.
// Uses Node's built-in fetch to the AnkiConnect add-on on localhost; nothing runs unless the user clicks an add button.
// Field templates use Yomitan's names where there is one ({furigana}, {glossary-brief}…), and {glossary} is the
// dictionary's own formatting read back from its zip (glossary.ts), so the cards match the ones Yomitan makes.
import type {
  AnkiCardRequest,
  AnkiConfig,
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

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** A gloss like "[v1, vi] to be late" -> tags and text. (Jitendex puts the part of speech in square brackets.) */
function splitGloss(g: string): { tags: string; text: string } {
  const m = /^\[([^\]]*)\]\s*(.*)$/s.exec(g);
  // Drop the kind prefixes the cache gives misc, field, dialect and kana tags ("u:kana" -> "kana"; see dictionary/build.ts).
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

/**
 * Values for the {tokens}. `shot` is the screenshot's name in Anki's media; `originals` reads the entry's rows back from the
 * dictionary zips (only called for a glossary token); pictures those rows show are collected in `media`.
 */
function tokens(
  card: AnkiCardRequest,
  shot: string | null,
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

  constructor(config: () => AnkiConfig, dict: Dictionary) {
    this.#config = config;
    this.#dict = dict;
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
    const out = (await res.json()) as { result: T; error: string | null };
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
    shot: string | null,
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
    const t = tokens(card, shot, originals, media);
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
      ? `yomiberry_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.jpg`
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
}
