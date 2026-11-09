// Hover popup dictionary over `.jp` text blocks. It stays until you click outside it (or press Esc), so its buttons are reachable.
// A click on a cross-reference (See also, Antonym) shows that word in the popup; a back row returns to the previous one.
import {
  isError,
  type AnkiCardRequest,
  type DictEntry,
  type DictSettings,
  type ErrorResponse,
  type LookupResponse,
  type PopupWidth,
} from '../../shared/api.ts';
import { errorMessage, esc, getJson, ok, postJson } from '../lib/util.ts';
import { entryHtml } from './entry.ts';
import { blockChars } from './jp-block.ts';

const JP_CHAR = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ々〆ヵヶ]/;
const MAX_QUERY = 16;
/** Lookups remembered, so hovering back over a word answers at once. */
const CACHE_MAX = 500;
/** The add-to-Anki button in each state: its label and tooltip. */
const ANKI_BUTTON = {
  add: ['+', 'Add to Anki'],
  busy: ['…', 'Add to Anki'],
  added: ['✓', 'In Anki'],
  error: ['✕', 'Could not add'],
} as const;
/** The popup's width (Settings > Dictionary popup), before its text size scales it. */
const POPUP_WIDTH: Record<PopupWidth, string> = {
  narrow: '370px',
  normal: '460px',
  wide: '600px',
};
/** A popup that stays up this long counts as one lookup in the history. */
const DWELL_MS = 700;
/** Where a card's sentence ends. */
const SENTENCE_STOPS = '。！？!?';

/** What a card needs to know about where the word was read. */
interface Context {
  block: HTMLElement;
  sentence: string;
  start: number;
  len: number;
}

/** What the popup shows: its entries, and where they were read (none for a word reached through a cross-reference). */
interface View {
  entries: DictEntry[];
  context: Context | null;
}

export class DictionaryPopup {
  enabled = false;
  /** Show an add-to-Anki button on each entry (a deck, note type and fields are set up). */
  ankiEnabled = false;
  /** Screenshot for a card (base64 JPEG), given the block the word was in; undefined for text with no picture (old lines). */
  screenshot: ((block: HTMLElement) => string | undefined) | null = null;

  readonly #popup: HTMLElement;
  readonly #cache = new Map<string, Promise<LookupResponse>>();
  #token = 0;
  #seenTimer = 0;
  #highlighted: Element[] = [];
  #view: View = { entries: [], context: null };
  /** The views a cross-reference click left, most recent last. */
  #back: View[] = [];

  constructor(popup: HTMLElement) {
    this.#popup = popup;
    document.addEventListener('mouseover', e => {
      void this.#onHover(e);
    });
    // Stays until a click outside it.
    document.addEventListener('mousedown', e => {
      if (
        e.target instanceof Node &&
        !this.#popup.hidden &&
        !this.#popup.contains(e.target)
      )
        this.hide();
    });
    popup.addEventListener('click', e => {
      const el = e.target instanceof Element ? e.target : null;
      const btn = el?.closest<HTMLButtonElement>('.anki-add');
      if (btn?.dataset.state === 'add') {
        void this.#addToAnki(btn);
        return;
      }
      const refBtn = el?.closest<HTMLButtonElement>('.ref');
      if (refBtn?.dataset.term) {
        void this.#follow(refBtn.dataset.term, refBtn.dataset.reading ?? '');
        return;
      }
      if (el?.closest('.back')) this.#goBack();
    });
    getJson<DictSettings>('/api/dicts/settings').then(
      s => this.setStyle(s),
      () => {
        /* the stylesheet's defaults stay */
      },
    );
  }

  /** Size the popup from Settings: its text size scales the whole content (see #popup .pz in style.css). */
  setStyle(s: DictSettings): void {
    const st = this.#popup.style;
    st.setProperty('--popup-size', String(s.textSize / 100));
    st.setProperty('--popup-w', POPUP_WIDTH[s.width]);
    st.setProperty('--popup-maxh', `${s.maxHeight}vh`);
  }

  /** Forget cached lookups (the installed dictionaries or what the popup shows changed). */
  clearCache(): void {
    this.#cache.clear();
    this.hide();
  }

  /** Drop cached lookups without closing the popup (their "looked up N times" is out of date). */
  refresh(): void {
    this.#cache.clear();
  }

  hide(): void {
    clearTimeout(this.#seenTimer);
    this.#popup.hidden = true;
    this.#back = [];
    this.#clearHighlight();
  }

  async #onHover(e: MouseEvent): Promise<void> {
    const target = e.target;
    if (!(target instanceof Element) || this.#popup.contains(target)) return;
    clearTimeout(this.#seenTimer); // left the word (or moved to another): not a lookup unless a new popup stays up
    const span = target.closest<HTMLElement>('.jp > span');
    const block = span?.parentElement;
    const chars = block && blockChars.get(block);
    if (!span || !block || !chars) return; // not on a word: the popup stays
    const i = Number(span.dataset.i);
    if (!this.enabled || !JP_CHAR.test(chars[i] ?? '')) return;

    // Text from this char onward, skipping line breaks (game text boxes wrap mid-sentence).
    const idx: number[] = [];
    for (let j = i; j < chars.length && idx.length < MAX_QUERY; j++) {
      if (chars[j] !== '\n') idx.push(j);
    }
    const query = idx.map(j => chars[j]).join('');
    const token = ++this.#token;
    const res = await this.#lookup(`q=${encodeURIComponent(query)}`);
    if (token !== this.#token) return; // mouse moved on
    if (!res.length) {
      this.#clearHighlight();
      return;
    } // not a word: leave the current popup alone

    this.#clearHighlight();
    this.#highlighted = idx
      .slice(0, res.length)
      .flatMap(j => block.children[j] ?? []);
    this.#highlighted.forEach(s => s.classList.add('hl'));
    this.#back = [];
    this.#view = {
      entries: res.entries,
      context: { block, ...sentenceAround(chars, i, res.length) },
    };
    this.#render();
    this.#place(span.getBoundingClientRect());
    this.#countAfterDwell(res.entries[0]);
    if (this.ankiEnabled) void this.#markExisting(token, res.entries);
  }

  /** `params` is the query string of /api/lookup. */
  #lookup(params: string): Promise<LookupResponse> {
    let p = this.#cache.get(params);
    if (!p) {
      p = getJson<LookupResponse>(`/api/lookup?${params}`);
      this.#cache.set(params, p);
      if (this.#cache.size > CACHE_MAX) {
        const oldest = this.#cache.keys().next().value;
        if (oldest !== undefined) this.#cache.delete(oldest);
      }
    }
    return p;
  }

  /** Show a cross-reference's target in place of the current entries (not counted as a lookup, no sentence for a card). */
  async #follow(term: string, reading: string): Promise<void> {
    const token = ++this.#token;
    clearTimeout(this.#seenTimer);
    let res: LookupResponse;
    try {
      res = await this.#lookup(
        `exact=1&q=${encodeURIComponent(term)}&r=${encodeURIComponent(reading)}`,
      );
    } catch {
      return;
    }
    if (token !== this.#token || !res.entries.length) return;
    this.#back.push(this.#view);
    this.#view = { entries: res.entries, context: null };
    this.#render();
    this.#keepOnScreen();
    if (this.ankiEnabled) void this.#markExisting(token, res.entries);
  }

  #goBack(): void {
    const prev = this.#back.pop();
    if (!prev) return;
    const token = ++this.#token;
    this.#view = prev;
    this.#render();
    this.#keepOnScreen();
    if (this.ankiEnabled) void this.#markExisting(token, prev.entries);
  }

  /** Report the top entry as a lookup if the mouse is still on the word after DWELL_MS. */
  #countAfterDwell(entry: DictEntry | undefined): void {
    if (!entry) return;
    this.#seenTimer = window.setTimeout(() => {
      postJson('/api/lookups', {
        term: entry.term,
        reading: entry.reading,
        gloss: entry.glosses[0] ?? '',
      }).catch(() => {
        /* history is a nicety; ignore a failed report */
      });
    }, DWELL_MS);
  }

  #render(): void {
    const prev = this.#back[this.#back.length - 1]?.entries[0];
    const back = prev
      ? `<button class="back" title="Back to ${esc(prev.term)}">← ${esc(prev.term)}</button>`
      : '';
    this.#popup.innerHTML = `<div class="pz">${back}${this.#view.entries.map((en, n) => entryHtml(en, n, this.ankiEnabled)).join('')}</div>`;
    this.#popup.scrollTop = 0;
    this.#popup.hidden = false;
  }

  /** Put the popup below the word (above it when it does not fit), inside the window. */
  #place(anchor: DOMRect): void {
    const popup = this.#popup;
    popup.style.left = '0px'; // measure at its natural width, not squeezed by the old position
    popup.style.top = '0px';
    const pw = popup.offsetWidth,
      ph = popup.offsetHeight;
    const left = Math.max(8, Math.min(anchor.left, innerWidth - pw - 8));
    let top = anchor.bottom + 6;
    if (top + ph > innerHeight - 8) top = Math.max(8, anchor.top - ph - 6);
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
  }

  /** After new content in the same place: pull it back inside the window if it grew past an edge. */
  #keepOnScreen(): void {
    const popup = this.#popup;
    const r = popup.getBoundingClientRect();
    if (r.right > innerWidth - 8)
      popup.style.left = `${Math.max(8, innerWidth - r.width - 8)}px`;
    if (r.bottom > innerHeight - 8)
      popup.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`;
  }

  /** Mark entries whose card already exists in Anki. */
  async #markExisting(token: number, entries: DictEntry[]): Promise<void> {
    try {
      const out = await postJson<{ canAdd: boolean[] } | ErrorResponse>(
        '/api/anki/check',
        {
          entries: entries.map(e => ({ term: e.term, reading: e.reading })),
        },
      );
      if (isError(out) || token !== this.#token) return;
      out.canAdd.forEach((can, n) => {
        if (!can)
          this.#setButton(
            this.#popup.querySelector<HTMLButtonElement>(
              `.entry[data-i="${n}"] .anki-add`,
            ),
            'added',
          );
      });
    } catch {
      /* Anki closed: leave the buttons as they are */
    }
  }

  #setButton(
    btn: HTMLButtonElement | null,
    state: keyof typeof ANKI_BUTTON,
  ): void {
    if (!btn) return;
    btn.dataset.state = state;
    [btn.textContent, btn.title] = ANKI_BUTTON[state];
  }

  async #addToAnki(btn: HTMLButtonElement): Promise<void> {
    const entryEl = btn.closest<HTMLElement>('.entry');
    const entry = this.#view.entries[Number(entryEl?.dataset.i)];
    const ctx = this.#view.context;
    if (!entry || !entryEl) return;
    const err = entryEl.querySelector<HTMLElement>('.anki-err');
    if (err) err.hidden = true;
    this.#setButton(btn, 'busy');
    const card: AnkiCardRequest = {
      entry: {
        term: entry.term,
        reading: entry.reading,
        glosses: entry.glosses,
        dict: entry.dict,
        ...(entry.reasons ? { reasons: entry.reasons } : {}),
        // Where its rows are in the dictionary (the card shows them as Yomitan would) and its spellings ({kanji}).
        ...(entry.src ? { src: entry.src } : {}),
        ...(entry.forms ? { forms: entry.forms } : {}),
      },
      ...(ctx
        ? { sentence: ctx.sentence, start: ctx.start, len: ctx.len }
        : {}),
    };
    const image = ctx && this.screenshot?.(ctx.block);
    if (image) card.image = image;
    try {
      ok(
        await postJson<{ noteId: number } | ErrorResponse>(
          '/api/anki/add',
          card,
        ),
      );
      this.#setButton(btn, 'added');
    } catch (e) {
      this.#setButton(btn, 'error');
      if (err) {
        err.textContent = `Anki: ${errorMessage(e)}`;
        err.hidden = false;
      }
    }
  }

  #clearHighlight(): void {
    this.#highlighted.forEach(s => s.classList.remove('hl'));
    this.#highlighted = [];
  }
}

/** The sentence around chars[i] (the match is `len` characters, line breaks not counted), cut at 。！？ on either side. */
function sentenceAround(
  chars: string[],
  i: number,
  len: number,
): { sentence: string; start: number; len: number } {
  const kept: string[] = [];
  let at = 0;
  chars.forEach((c, j) => {
    if (c !== '\n') {
      if (j === i) at = kept.length;
      kept.push(c);
    }
  });
  const text = kept.join('');
  const end = Math.min(text.length, at + len);
  let s0 = 0;
  for (let k = at - 1; k >= 0; k--)
    if (SENTENCE_STOPS.includes(text[k] ?? '')) {
      s0 = k + 1;
      break;
    }
  let e0 = text.length;
  for (let k = end; k < text.length; k++)
    if (SENTENCE_STOPS.includes(text[k] ?? '')) {
      e0 = k + 1;
      break;
    }
  return { sentence: text.slice(s0, e0), start: at - s0, len: end - at };
}
