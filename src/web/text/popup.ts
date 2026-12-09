// The page's dictionary popup over `.jp` text blocks (the lines read from a capture card, scene notes). It stays until you
// click outside it (or press Esc), so its buttons are reachable. A click on a cross-reference (See also, Antonym) shows that
// word in the popup; a back row returns to the previous one. Nested lookups: while the hold-to-read key is down, pointing at
// Japanese inside a popup opens another popup on top for the word there (as many levels deep as you like). A click inside a
// popup closes the ones above it; a click outside closes all. The native popup does the same (docs/popups.md).
import {
  errorMessage,
  type AnkiAddResponse,
  type AnkiCardRequest,
  type AnkiCheckRequest,
  type AnkiCheckResponse,
  type AnkiOpenRequest,
  type AnkiOpenResponse,
  type DictEntry,
  type DictSettings,
  type LookupRecordRequest,
  type LookupResponse,
  type PopupWidth,
} from '../../shared/api.ts';
import { escapeHtml } from '../../shared/html.ts';
import { api } from '../lib/util.ts';
import { entryHtml } from './entry.ts';
import { blockChars } from './jp-block.ts';

/** A character a lookup can start at: kana, kanji, halfwidth katakana, 々 and 〆. */
const JP_CHAR = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ々〆]/;
const MAX_QUERY = 16;
/** Lookups remembered, so hovering back over a word answers at once. */
const CACHE_MAX = 500;
/** The arrow on the Anki button once the word is in the deck: a click shows its card in Anki (PopupWindow.DrawAddButton
 * draws the same lines). */
const OPEN_ICON =
  '<svg viewBox="-6 -6 12 12" width="12" height="12" aria-hidden="true"><path d="M-3.85 3.85 3.85-3.85M-.55-3.85h4.4v4.4"/></svg>';
/** The Anki button in each state: its content and tooltip. */
const ANKI_BUTTON = {
  add: ['+', 'Add to Anki'],
  busy: ['…', 'Add to Anki'],
  added: [OPEN_ICON, 'Open in Anki'],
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
/** Room below the word that is enough to open there (a taller popup scrolls), as the native popup decides. */
const USEFUL_BELOW = 200;
/** The popup's distance from the word, and from the window's edges; and the least height it is squeezed to. */
const GAP = 6;
const EDGE = 8;
const MIN_HEIGHT = 60;
/** Where a card's sentence ends. */
const SENTENCE_STOPS = '。！？!?';
/** The first popup's stacking level; each nested one sits one above the popup it came from. */
const BASE_Z = 10;
/** Text in a popup that is not looked up: the headword (it is what the popup shows) and its reading, furigana, pitch morae,
 * the forms table's stamps. */
const NOT_SCANNED = '.term, rt, .pitch, .fm';
/** The blocks a popup's text is read in: a query or a card's sentence never runs from one into the next. */
const TEXT_BLOCK = 'div, li, td, th, p, summary, figcaption, button';
/** The CSS highlight (`::highlight(popup-word)` in style.css) over the words nested popups were opened for. */
const MARK_NAME = 'popup-word';

/** What a card needs to know about where the word was read. `block` is null for a word read inside a popup (no screenshot). */
interface Context {
  block: HTMLElement | null;
  sentence: string;
  start: number;
  len: number;
}

/** What the popup shows: its entries, and where they were read (none for a word reached through a cross-reference). */
interface View {
  entries: DictEntry[];
  context: Context | null;
}

/** A run of one text node: characters [start, end) of `node`. */
interface Piece {
  node: Text;
  start: number;
  end: number;
}

/** The room above and below the word (it never covers it), inside the window's edges. */
function roomAround(anchor: DOMRect): { above: number; below: number } {
  return {
    above: anchor.top - GAP - EDGE,
    below: innerHeight - EDGE - (anchor.bottom + GAP),
  };
}

/** One popup of the stack: its element, what it shows, and where. */
class Layer {
  readonly el: HTMLElement;
  view: View = { entries: [], context: null };
  /** The views a cross-reference click left, most recent last. */
  back: View[] = [];
  /** The word the popup belongs to, and whether it opened above it. */
  anchor: DOMRect | null = null;
  above = false;
  /** The word in this popup the popup above it shows. */
  mark: Range | null = null;
  /** Counts renders, so an Anki check that comes back late for older content is dropped. */
  shown = 0;

  constructor(el: HTMLElement) {
    this.el = el;
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  close(): void {
    this.el.hidden = true;
    this.back = [];
    this.mark = null;
    this.anchor = null;
  }

  render(anki: boolean): void {
    const prev = this.back[this.back.length - 1]?.entries[0];
    const back = prev
      ? `<button class="back" title="Back to ${escapeHtml(prev.term)}">← ${escapeHtml(prev.term)}</button>`
      : '';
    this.el.innerHTML = `<div class="pz">${back}${this.view.entries.map((en, n) => entryHtml(en, n, anki)).join('')}</div>`;
    this.el.scrollTop = 0;
    this.el.hidden = false;
    this.mark = null;
    this.shown++;
  }

  /**
   * Put the popup at the word, as the native popup does (PopupWindow.ShowEntries): below it whenever a useful amount fits there
   * (it scrolls), so the line being read stays in view and the popup doesn't jump as you scan; above only when there is less
   * room below and more above. It never covers the word.
   */
  place(anchor: DOMRect): void {
    const el = this.el;
    el.style.left = '0px'; // measure at its natural width, not squeezed by the old position
    el.style.top = '0px';
    el.style.maxHeight = ''; // and its natural height (up to --popup-maxh)
    const pw = el.offsetWidth,
      ph = el.offsetHeight;
    const { above, below } = roomAround(anchor);
    this.anchor = anchor;
    this.above = below < Math.min(ph, USEFUL_BELOW) && above > below;
    el.style.left = `${Math.max(EDGE, Math.min(anchor.left, innerWidth - pw - EDGE))}px`;
    this.fit();
  }

  /** Cap the popup to the room on its side of the word (it scrolls past that) and keep it against the word: above it, it grows upwards. */
  fit(): void {
    const anchor = this.anchor;
    if (!anchor) return;
    const el = this.el;
    el.style.maxHeight = '';
    const { above, below } = roomAround(anchor);
    const room = Math.max(MIN_HEIGHT, this.above ? above : below);
    const h = Math.min(el.offsetHeight, room);
    if (el.offsetHeight > room) el.style.maxHeight = `${room}px`;
    el.style.top = `${this.above ? anchor.top - GAP - h : anchor.bottom + GAP}px`;
  }

  /** After new content for the same word (a cross-reference, back): fit it again, and pull it back inside the window if it got wider. */
  refit(): void {
    this.fit();
    const r = this.el.getBoundingClientRect();
    if (r.right > innerWidth - EDGE)
      this.el.style.left = `${Math.max(EDGE, innerWidth - r.width - EDGE)}px`;
  }
}

export class DictionaryPopup {
  enabled = false;
  /** Show an add-to-Anki button on each entry (a deck, note type and fields are set up). */
  ankiEnabled = false;
  /** Screenshot for a card (base64 JPEG), given the block the word was in; undefined for text with no picture (old lines). */
  screenshot: ((block: HTMLElement) => string | undefined) | null = null;
  /** Called as a card is opened in Anki, so the app window can let Anki's browser come to the front. */
  yieldFocus: (() => void) | null = null;

  /** The popups, the first one at the bottom (level 0). Closed ones keep their element for the next nested lookup. */
  readonly #layers: Layer[] = [];
  readonly #cache = new Map<string, Promise<LookupResponse>>();
  #token = 0;
  #seenTimer = 0;
  #highlighted: Element[] = [];
  #settings: DictSettings | null = null;
  /** The hold-to-read key is down: Japanese inside a popup is looked up. */
  #held = false;
  /** Where the mouse last was, so pressing the key looks up what it is already resting on. */
  #mouse: { x: number; y: number } | null = null;
  /** The character a nested lookup was last asked for, so moving within it asks nothing. */
  #scanned: { node: Node; i: number } | null = null;

  constructor(popup: HTMLElement) {
    this.#layers.push(this.#wire(popup));
    document.addEventListener('mouseover', e => {
      void this.#onHover(e);
    });
    document.addEventListener(
      'mousemove',
      e => {
        this.#mouse = { x: e.clientX, y: e.clientY };
        if (this.#held) void this.#scan(e.clientX, e.clientY);
      },
      { passive: true },
    );
    // Stays until a click outside it; a click inside one closes the popups above it.
    document.addEventListener('mousedown', e => {
      if (!(e.target instanceof Node) || !this.#layers[0]?.open) return;
      const level = this.#levelOf(e.target);
      if (level < 0) this.hide();
      else this.#closeAbove(level);
    });
    api<DictSettings>('/api/dicts/settings').then(
      s => this.setStyle(s),
      () => {
        /* the stylesheet's defaults stay */
      },
    );
  }

  /** Size the popups from Settings: their text size scales the whole content (see .popup .pz in style.css). */
  setStyle(s: DictSettings): void {
    this.#settings = s;
    for (const layer of this.#layers) this.#applyStyle(layer.el);
  }

  #applyStyle(el: HTMLElement): void {
    const s = this.#settings;
    if (!s) return;
    el.style.setProperty('--popup-size', String(s.textSize / 100));
    el.style.setProperty('--popup-w', POPUP_WIDTH[s.width]);
    el.style.setProperty('--popup-maxh', `${s.maxHeight}vh`);
  }

  /** Forget cached lookups (the installed dictionaries or what the popup shows changed). */
  clearCache(): void {
    this.#cache.clear();
    this.hide();
  }

  /** Close every popup. */
  hide(): void {
    clearTimeout(this.#seenTimer);
    for (const layer of this.#layers) layer.close();
    this.#scanned = null;
    this.#paintMarks();
    this.#clearHighlight();
  }

  /** The hold-to-read key went down or up. While it is down, pointing at Japanese in a popup looks it up. */
  hold(on: boolean): void {
    this.#held = on;
    this.#scanned = null;
    if (on && this.#mouse) void this.#scan(this.#mouse.x, this.#mouse.y);
  }

  /** The popup element for `level`, made (and wired) the first time it is needed. */
  #layer(level: number): Layer {
    let layer = this.#layers[level];
    if (!layer) {
      const el = document.createElement('div');
      el.className = 'popup';
      el.hidden = true;
      document.body.append(el);
      layer = this.#wire(el);
      this.#layers[level] = layer;
    }
    layer.el.style.zIndex = String(BASE_Z + level);
    return layer;
  }

  #wire(el: HTMLElement): Layer {
    const layer = new Layer(el);
    this.#applyStyle(el);
    el.addEventListener('click', e => {
      const t = e.target instanceof Element ? e.target : null;
      const btn = t?.closest<HTMLButtonElement>('.anki-add');
      if (btn?.dataset.state === 'add') {
        void this.#addToAnki(layer, btn);
        return;
      }
      if (btn?.dataset.state === 'added') {
        void this.#openInAnki(layer, btn);
        return;
      }
      const refBtn = t?.closest<HTMLButtonElement>('.ref');
      if (refBtn?.dataset.term) {
        void this.#follow(
          layer,
          refBtn.dataset.term,
          refBtn.dataset.reading ?? '',
        );
        return;
      }
      if (t?.closest('.back')) this.#goBack(layer);
    });
    return layer;
  }

  /** Which open popup holds `node` (the topmost one), or -1. */
  #levelOf(node: Node): number {
    for (let k = this.#layers.length - 1; k >= 0; k--) {
      const layer = this.#layers[k];
      if (layer?.open && layer.el.contains(node)) return k;
    }
    return -1;
  }

  /** Close the popups above `level`; the word that opened them is no longer marked. */
  #closeAbove(level: number): void {
    for (let k = level + 1; k < this.#layers.length; k++)
      this.#layers[k]?.close();
    const layer = this.#layers[level];
    if (layer) layer.mark = null;
    this.#scanned = null;
    this.#paintMarks();
  }

  async #onHover(e: MouseEvent): Promise<void> {
    const target = e.target;
    if (!(target instanceof Element) || this.#levelOf(target) >= 0) return;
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
    const res = await this.#fresh(`q=${encodeURIComponent(query)}`);
    if (!res) return;
    if (!res.length) {
      this.#clearHighlight();
      return;
    } // not a word: leave the current popup alone

    this.#clearHighlight();
    this.#highlighted = idx
      .slice(0, res.length)
      .flatMap(j => block.children[j] ?? []);
    this.#highlighted.forEach(s => s.classList.add('hl'));
    this.#closeAbove(0);
    const layer = this.#layer(0);
    layer.back = [];
    this.#present(
      layer,
      {
        entries: res.entries,
        context: { block, ...sentenceAround(chars, i, res.length) },
      },
      span.getBoundingClientRect(),
    );
    this.#countAfterDwell(res.entries[0]);
  }

  /**
   * The hold key is down and the mouse is at (x, y): if that is a Japanese character in a popup, look up the word starting there
   * and show it in a popup above that one, the word marked under the highlighter.
   */
  async #scan(x: number, y: number): Promise<void> {
    if (!this.enabled) return;
    const hit = document.elementFromPoint(x, y);
    const level = hit ? this.#levelOf(hit) : -1;
    const layer = this.#layers[level];
    if (!layer) return;
    const at = charAt(x, y);
    if (!at || !layer.el.contains(at.node)) return;
    if (this.#scanned?.node === at.node && this.#scanned.i === at.i) return;
    this.#scanned = at;
    const pieces = textFrom(layer.el, at.node, at.i);
    const query = pieces.map(p => p.node.data.slice(p.start, p.end)).join('');
    clearTimeout(this.#seenTimer);
    const res = await this.#fresh(`q=${encodeURIComponent(query)}`);
    if (!res || !layer.open || !res.length) return; // moved on, closed, or not a word: leave the popups alone

    const word = rangeOf(pieces, res.length);
    this.#closeAbove(level);
    layer.mark = word;
    this.#paintMarks();
    const { chars, i } = blockText(at.node, at.i);
    const child = this.#layer(level + 1);
    child.back = [];
    this.#present(
      child,
      {
        entries: res.entries,
        context: { block: null, ...sentenceAround(chars, i, res.length) },
      },
      word.getClientRects()[0] ?? word.getBoundingClientRect(),
    );
    this.#countAfterDwell(res.entries[0]);
  }

  /** Show `view` in `layer`: at `anchor` (a new word), or where it is (new content for the same word). */
  #present(layer: Layer, view: View, anchor?: DOMRect): void {
    layer.view = view;
    layer.render(this.ankiEnabled);
    if (anchor) layer.place(anchor);
    else layer.refit();
    void this.#markExisting(layer, view.entries);
  }

  /** The words nested popups were opened for, under the highlighter. */
  #paintMarks(): void {
    const marks = this.#layers.flatMap(l => (l.open && l.mark ? [l.mark] : []));
    if (marks.length) CSS.highlights.set(MARK_NAME, new Highlight(...marks));
    else CSS.highlights.delete(MARK_NAME);
  }

  /** The lookup, unless it failed (the server unreachable) or a newer one started meanwhile (the mouse moved on): then null. */
  async #fresh(params: string): Promise<LookupResponse | null> {
    const token = ++this.#token;
    try {
      const res = await this.#lookup(params);
      return token === this.#token ? res : null;
    } catch {
      return null;
    }
  }

  /** `params` is the query string of /api/lookup. A failed lookup is not kept: the next hover asks again. */
  #lookup(params: string): Promise<LookupResponse> {
    let p = this.#cache.get(params);
    if (!p) {
      const asked = api<LookupResponse>(`/api/lookup?${params}`);
      asked.catch(() => {
        if (this.#cache.get(params) === asked) this.#cache.delete(params);
      });
      p = asked;
      this.#cache.set(params, p);
      if (this.#cache.size > CACHE_MAX) {
        const oldest = this.#cache.keys().next().value;
        if (oldest !== undefined) this.#cache.delete(oldest);
      }
    }
    return p;
  }

  /** Show a cross-reference's target in place of the popup's entries (not counted as a lookup, no sentence for a card). */
  async #follow(layer: Layer, term: string, reading: string): Promise<void> {
    clearTimeout(this.#seenTimer);
    const res = await this.#fresh(
      `exact=1&q=${encodeURIComponent(term)}&r=${encodeURIComponent(reading)}`,
    );
    if (!res || !layer.open || !res.entries.length) return;
    this.#closeAbove(this.#layers.indexOf(layer));
    layer.back.push(layer.view);
    this.#present(layer, { entries: res.entries, context: null });
  }

  #goBack(layer: Layer): void {
    const prev = layer.back.pop();
    if (!prev) return;
    ++this.#token; // a cross-reference still on its way is no longer wanted
    this.#closeAbove(this.#layers.indexOf(layer));
    this.#present(layer, prev);
  }

  /** Report the top entry as a lookup if the mouse is still on the word after DWELL_MS. */
  #countAfterDwell(entry: DictEntry | undefined): void {
    if (!entry) return;
    this.#seenTimer = window.setTimeout(() => {
      api('/api/lookups', {
        json: {
          term: entry.term,
          reading: entry.reading,
          gloss: entry.glosses[0] ?? '',
        } satisfies LookupRecordRequest,
      }).catch(() => {
        /* history is a nicety; ignore a failed report */
      });
    }, DWELL_MS);
  }

  /** Mark entries whose card already exists in Anki (when Anki is set up). */
  async #markExisting(layer: Layer, entries: DictEntry[]): Promise<void> {
    if (!this.ankiEnabled) return;
    const shown = layer.shown;
    try {
      const out = await api<AnkiCheckResponse>('/api/anki/check', {
        json: {
          entries: entries.map(e => ({ term: e.term, reading: e.reading })),
        } satisfies AnkiCheckRequest,
      });
      if (shown !== layer.shown) return;
      out.canAdd.forEach((can, n) => {
        if (!can)
          setButton(
            layer.el.querySelector<HTMLButtonElement>(
              `.entry[data-i="${n}"] .anki-add`,
            ),
            'added',
          );
      });
    } catch {
      /* Anki closed: leave the buttons as they are */
    }
  }

  async #addToAnki(layer: Layer, btn: HTMLButtonElement): Promise<void> {
    const found = entryOf(layer, btn);
    if (!found) return;
    const { entry, err } = found;
    const ctx = layer.view.context;
    setButton(btn, 'busy');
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
    const image = ctx?.block && this.screenshot?.(ctx.block);
    if (image) card.image = image;
    try {
      const { noteId } = await api<AnkiAddResponse>('/api/anki/add', {
        json: card,
      });
      btn.dataset.note = String(noteId);
      setButton(btn, 'added');
    } catch (e) {
      setButton(btn, 'error');
      showError(err, e);
    }
  }

  /** Shows the entry's card in Anki's browser: the note just added from this button, else the word's note in the deck. */
  async #openInAnki(layer: Layer, btn: HTMLButtonElement): Promise<void> {
    const found = entryOf(layer, btn);
    if (!found) return;
    const { entry, err } = found;
    const noteId = Number(btn.dataset.note);
    this.yieldFocus?.();
    try {
      await api<AnkiOpenResponse>('/api/anki/open', {
        json: {
          term: entry.term,
          reading: entry.reading,
          ...(noteId > 0 ? { noteId } : {}),
        } satisfies AnkiOpenRequest,
      });
    } catch (e) {
      showError(err, e);
    }
  }

  #clearHighlight(): void {
    this.#highlighted.forEach(s => s.classList.remove('hl'));
    this.#highlighted = [];
  }
}

/** The entry an Anki button belongs to, and its error line (hidden again: a new try starts). */
function entryOf(
  layer: Layer,
  btn: HTMLButtonElement,
): { entry: DictEntry; err: HTMLElement | null } | null {
  const el = btn.closest<HTMLElement>('.entry');
  const entry = layer.view.entries[Number(el?.dataset.i)];
  if (!entry || !el) return null;
  const err = el.querySelector<HTMLElement>('.anki-err');
  if (err) err.hidden = true;
  return { entry, err };
}

function setButton(
  btn: HTMLButtonElement | null,
  state: keyof typeof ANKI_BUTTON,
): void {
  if (!btn) return;
  const [content, title] = ANKI_BUTTON[state];
  btn.dataset.state = state;
  btn.innerHTML = content;
  btn.title = title;
  btn.setAttribute('aria-label', title);
}

/** An Anki call's failure, on the line under the entry's headword. */
function showError(err: HTMLElement | null, e: unknown): void {
  if (!err) return;
  err.textContent = `Anki: ${errorMessage(e)}`;
  err.hidden = false;
}

/** The Japanese character under (x, y), as its text node and index, if the point is on it (not merely nearest to it). */
function charAt(x: number, y: number): { node: Text; i: number } | null {
  const pos = document.caretPositionFromPoint(x, y);
  const node = pos?.offsetNode,
    offset = pos?.offset ?? 0;
  if (!(node instanceof Text) || node.parentElement?.closest(NOT_SCANNED))
    return null;
  // The caret sits before or after the character the point is on, whichever edge is nearer.
  const r = document.createRange();
  for (const i of [offset, offset - 1]) {
    if (i < 0 || i >= node.length || !JP_CHAR.test(node.data[i] ?? ''))
      continue;
    r.setStart(node, i);
    r.setEnd(node, i + 1);
    for (const b of r.getClientRects())
      if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)
        return { node, i };
  }
  return null;
}

/** The text nodes of `root` that are read (not furigana, pitch or stamps). */
function readable(root: Node): TreeWalker {
  return document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n =>
      n.parentElement?.closest(NOT_SCANNED)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
}

/** Up to MAX_QUERY characters from character `i` of `node` onward, through the following text of the same block. */
function textFrom(root: HTMLElement, node: Text, i: number): Piece[] {
  const block = node.parentElement?.closest(TEXT_BLOCK);
  const pieces: Piece[] = [];
  let left = MAX_QUERY;
  const walker = readable(root);
  walker.currentNode = node;
  for (
    let n: Node | null = node, start = i;
    n instanceof Text && left > 0;
    n = walker.nextNode(), start = 0
  ) {
    if (n.parentElement?.closest(TEXT_BLOCK) !== block) break;
    const end = Math.min(n.length, start + left);
    if (end > start) pieces.push({ node: n, start, end });
    left -= end - start;
  }
  return pieces;
}

/** A range over the first `len` characters of `pieces`. */
function rangeOf(pieces: Piece[], len: number): Range {
  const r = document.createRange();
  const first = pieces[0];
  if (!first) return r;
  r.setStart(first.node, first.start);
  let left = len;
  for (const p of pieces) {
    const n = Math.min(left, p.end - p.start);
    r.setEnd(p.node, p.start + n);
    left -= n;
    if (left <= 0) break;
  }
  return r;
}

/** The readable text of the block around character `i` of `node`, as characters, and where that character is in it. */
function blockText(node: Text, i: number): { chars: string[]; i: number } {
  const block = node.parentElement?.closest(TEXT_BLOCK) ?? node.parentElement;
  let text = '',
    at = 0;
  if (block) {
    const walker = readable(block);
    for (let n = walker.nextNode(); n instanceof Text; n = walker.nextNode()) {
      if (n === node) at = text.length + i;
      text += n.data;
    }
  }
  return { chars: Array.from(text), i: Array.from(text.slice(0, at)).length };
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
