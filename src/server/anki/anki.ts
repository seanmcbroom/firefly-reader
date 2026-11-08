// AnkiConnect client (https://foosoft.net/projects/anki-connect/): adds a looked-up word to Anki, Yomitan style.
// Uses Node's built-in fetch to the AnkiConnect add-on on localhost; nothing runs unless the user clicks an add button.
import type { AnkiCardRequest, AnkiConfig, AnkiStatusResponse } from '../../shared/api.ts';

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
  return Boolean(c.deck && c.model && Object.values(c.fields).some((t) => t.trim()));
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A gloss like "[v1, vi] to be late" -> tags and text. (Jitendex puts the part of speech in square brackets.) */
function splitGloss(g: string): { tags: string; text: string } {
  const m = /^\[([^\]]*)\]\s*(.*)$/s.exec(g);
  // Drop the kind prefixes the cache gives misc, field, dialect and kana tags ("u:kana" -> "kana"; see dictionary/build.ts).
  const tags = (m?.[1] ?? '').split(', ').map((t) => (/^[mfdu]:/.test(t) ? t.slice(2) : t)).join(', ');
  return m ? { tags, text: m[2] ?? '' } : { tags: '', text: g };
}

/** Values for the {tokens} a field template can use. */
function tokens(card: AnkiCardRequest, media: string | null): Record<string, string> {
  const { entry } = card;
  const s = card.sentence ?? '';
  const start = Math.max(0, Math.min(card.start ?? 0, s.length));
  const end = Math.max(start, Math.min(start + (card.len ?? 0), s.length));
  const sentence = s
    ? `${escapeHtml(s.slice(0, start))}${end > start ? `<b>${escapeHtml(s.slice(start, end))}</b>` : ''}${escapeHtml(s.slice(end))}`
    : '';
  const list = (glosses: string[]): string => `<ol>${glosses.map((g) => {
    const { tags, text } = splitGloss(g);
    return `<li>${tags ? `<i>(${escapeHtml(tags)})</i> ` : ''}${escapeHtml(text)}</li>`;
  }).join('')}</ol>`;
  // A merged entry keeps each dictionary's senses under its name, as in the popup.
  const glossary = entry.sections && entry.sections.length > 1
    ? entry.sections.map((s) => `<div><b>${escapeHtml(s.dict)}</b>${list(s.glosses)}</div>`).join('')
    : entry.glosses.length ? list(entry.glosses) : '';
  return {
    expression: escapeHtml(entry.term),
    reading: escapeHtml(entry.reading),
    glossary,
    'glossary-first': escapeHtml(splitGloss(entry.glosses[0] ?? '').text),
    sentence,
    'sentence-plain': escapeHtml(s),
    screenshot: media ? `<img src="${escapeHtml(media)}">` : '',
    dictionary: escapeHtml(entry.dict),
  };
}

/** Fill a field template: "{expression}" etc. Unknown tokens are left as typed so a typo is visible on the card. */
function renderTemplate(template: string, t: Record<string, string>): string {
  return template.replace(/\{([a-z-]+)\}/g, (whole, name: string) => t[name] ?? whole);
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

  constructor(config: () => AnkiConfig) {
    this.#config = config;
  }

  async #invoke<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.#config().url, {
        method: 'POST',
        body: JSON.stringify({ action, version: API_VERSION, params }),
        signal: AbortSignal.timeout(ANKI_TIMEOUT_MS),
      });
    } catch {
      throw new Error("Can't reach Anki. Open Anki with the AnkiConnect add-on installed.");
    }
    const out = (await res.json()) as { result: T; error: string | null };
    if (out.error) throw new Error(out.error);
    return out.result;
  }

  async status(): Promise<AnkiStatusResponse> {
    try {
      const version = await this.#invoke<number>('version');
      const [decks, models] = await Promise.all([this.#invoke<string[]>('deckNames'), this.#invoke<string[]>('modelNames')]);
      return { connected: true, version, decks: decks.sort(), models: models.sort() };
    } catch (e) {
      return { connected: false, decks: [], models: [], error: (e as Error).message };
    }
  }

  fields(model: string): Promise<string[]> {
    return this.#invoke<string[]>('modelFieldNames', { modelName: model });
  }

  #note(card: AnkiCardRequest, media: string | null): Note {
    const c = this.#config();
    const t = tokens(card, media);
    const fields: Record<string, string> = {};
    for (const [name, template] of Object.entries(c.fields)) fields[name] = renderTemplate(template, t);
    return { deckName: c.deck, modelName: c.model, fields, tags: c.tags, options: { allowDuplicate: c.allowDuplicates, duplicateScope: 'deck' } };
  }

  /** For each word: can a card be added (true), or is it already in the deck (false)? */
  async canAdd(words: { term: string; reading: string }[]): Promise<boolean[]> {
    const notes = words.map((w) => this.#note({ entry: { term: w.term, reading: w.reading, glosses: [], dict: '' } }, null));
    return this.#invoke<boolean[]>('canAddNotes', { notes });
  }

  async add(card: AnkiCardRequest): Promise<number> {
    let media: string | null = null;
    if (card.image) {
      media = `yomiberry_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.jpg`;
      await this.#invoke('storeMediaFile', { filename: media, data: card.image });
    }
    return this.#invoke<number>('addNote', { note: this.#note(card, media) });
  }
}
