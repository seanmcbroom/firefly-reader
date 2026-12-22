// AnkiConnect client (https://foosoft.net/projects/anki-connect/): adds a looked-up word to Anki, Yomitan style.
// Uses Node's built-in fetch to the AnkiConnect add-on on localhost; nothing runs unless the user clicks an add button (or
// opens a card in Anki's browser).
// What goes in a card's fields is in templates.ts; the glossary backfill is in backfill.ts.
import {
  errorMessage,
  type AnkiBackfillPreview,
  type AnkiBackfillProgress,
  type AnkiCardRequest,
  type AnkiOpenRequest,
  type AnkiStatusResponse,
  type AnkiWord,
} from '../../shared/api.ts';
import type { Config } from '../config.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import type { OriginalRow } from '../dictionary/original.ts';
import {
  runBackfill,
  scanNotes,
  searchValue,
  type BackfillHost,
} from './backfill.ts';
import type { GlossaryMedia } from './glossary.ts';
import { renderTemplate, tokens } from './templates.ts';

const API_VERSION = 6;
/** How long to wait for AnkiConnect before giving up (Anki may be busy syncing). */
const ANKI_TIMEOUT_MS = 8000;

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
  /** What the backfill uses of this. */
  readonly #host: BackfillHost;
  #backfilling = false;

  /** `app` is the running config: its `anki` part is read at each call, so a change in Settings applies at once. */
  constructor(app: Config, dict: Dictionary) {
    this.#app = app;
    this.#dict = dict;
    this.#host = {
      dict,
      config: () => app.anki,
      invoke: (action, params) => this.#invoke(action, params),
      fill: (entry, media) => this.#note({ entry }, null, media).note.fields,
    };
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

  /** Counts for the confirmation: what a backfill would change, without changing anything. */
  async backfillPreview(): Promise<AnkiBackfillPreview> {
    return (await scanNotes(this.#host)).preview;
  }

  /**
   * Rebuilds the glossary fields of the notes `backfillPreview` counts as matched. Resolves with the final progress (its
   * `error` set when it stopped part way); one run at a time (see `backfilling`).
   */
  async backfill(
    progress: (p: AnkiBackfillProgress) => void,
  ): Promise<AnkiBackfillProgress> {
    this.#backfilling = true;
    try {
      return await runBackfill(this.#host, progress);
    } finally {
      this.#backfilling = false;
    }
  }
}
