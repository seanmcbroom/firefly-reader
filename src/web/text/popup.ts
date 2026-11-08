// Hover popup dictionary over `.jp` text blocks. It stays until you click outside it (or press Esc), so its buttons are reachable.
import type { AnkiCardRequest, DictEntry, ErrorResponse, LookupResponse } from '../../shared/api.ts';
import { isError } from '../../shared/api.ts';
import { lookupCount } from '../lib/count.ts';
import { errorMessage, esc, getJson } from '../lib/util.ts';
import { blockChars } from './jp-block.ts';
import { parseTag, splitTags } from './pos.ts';

/** One numbered sense: its tag chips on their own row (flush with the number), then the gloss. */
function sense(gloss: string, n: number): string {
  const { tags, text } = splitTags(gloss);
  const chip = (t: string): string => { const { kind, label } = parseTag(t); return `<span class="tag k-${kind}">${esc(label)}</span>`; };
  const chips = tags.length ? `<div class="tags">${tags.map(chip).join('')}</div>` : '';
  return `<li class="sense">${chips}<span class="n">${n}.</span><span class="gloss">${esc(text)}</span></li>`;
}

const JP_CHAR = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ々〆ヵヶ]/;
const MAX_QUERY = 16;
/** A popup that stays up this long counts as one lookup in the history. */
const DWELL_MS = 700;
/** Where a card's sentence ends. */
const SENTENCE_STOPS = '。！？!?';

/** What a card needs to know about where the word was read. */
interface Context { block: HTMLElement; sentence: string; start: number; len: number }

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
  #entries: DictEntry[] = [];
  #context: Context | null = null;

  constructor(popup: HTMLElement) {
    this.#popup = popup;
    document.addEventListener('mouseover', (e) => { void this.#onHover(e); });
    // Stays until a click outside it.
    document.addEventListener('mousedown', (e) => {
      if (e.target instanceof Node && !this.#popup.hidden && !this.#popup.contains(e.target)) this.hide();
    });
    popup.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest<HTMLButtonElement>('.anki-add') : null;
      if (btn?.dataset.state === 'add') void this.#addToAnki(btn);
    });
  }

  /** Forget cached lookups (the installed dictionaries changed). */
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
    if (!JP_CHAR.test(chars[i] ?? '')) return;
    if (!this.enabled) return;

    // Text from this char onward, skipping line breaks (game text boxes wrap mid-sentence).
    const idx: number[] = [];
    for (let j = i; j < chars.length && idx.length < MAX_QUERY; j++) {
      if (chars[j] !== '\n') idx.push(j);
    }
    const query = idx.map((j) => chars[j]).join('');
    const token = ++this.#token;
    const res = await this.#lookup(query);
    if (token !== this.#token) return; // mouse moved on

    this.#clearHighlight();
    if (!res.length) return; // not a word: leave the current popup alone
    this.#highlighted = idx.slice(0, res.length).flatMap((j) => block.children[j] ?? []);
    this.#highlighted.forEach((s) => s.classList.add('hl'));
    this.#entries = res.entries;
    this.#context = { block, ...sentenceAround(chars, i, res.length) };
    this.#show(res, span.getBoundingClientRect());
    this.#countAfterDwell(res.entries[0]);
    if (this.ankiEnabled) void this.#markExisting(token, res.entries);
  }

  #lookup(q: string): Promise<LookupResponse> {
    let p = this.#cache.get(q);
    if (!p) {
      p = getJson<LookupResponse>(`/api/lookup?q=${encodeURIComponent(q)}`);
      this.#cache.set(q, p);
      if (this.#cache.size > 500) {
        const oldest = this.#cache.keys().next().value;
        if (oldest !== undefined) this.#cache.delete(oldest);
      }
    }
    return p;
  }

  /** Report the top entry as a lookup if the mouse is still on the word after DWELL_MS. */
  #countAfterDwell(entry: DictEntry | undefined): void {
    if (!entry) return;
    this.#seenTimer = window.setTimeout(() => {
      void fetch('/api/lookups', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ term: entry.term, reading: entry.reading, gloss: entry.glosses[0] ?? '' }),
      }).catch(() => { /* history is a nicety; ignore a failed report */ });
    }, DWELL_MS);
  }

  #show(res: LookupResponse, anchor: DOMRect): void {
    const popup = this.#popup;
    popup.innerHTML = res.entries.map((en, n) => `
      <div class="entry" data-i="${n}">
        ${this.ankiEnabled ? '<button class="anki-add" data-state="add" title="Add to Anki" aria-label="Add to Anki">+</button>' : ''}
        <span class="dict">${esc(en.dict)}</span>
        <ruby class="term">${esc(en.term)}${en.reading && en.reading !== en.term ? `<rt>${esc(en.reading)}</rt>` : ''}</ruby>${en.reasons?.length ? `<span class="infl">${esc(en.reasons.join(' ← '))}</span>` : ''}${en.seen ? `<span class="seen"><span class="cap">Looked up</span>${lookupCount(en.seen)}</span>` : ''}
        <div class="anki-err" hidden></div>
        <ol>${en.glosses.map((g, i) => sense(g, i + 1)).join('')}</ol>
      </div>`).join('');
    popup.hidden = false;
    popup.style.left = '0px'; // measure at its natural width, not squeezed by the old position
    popup.style.top = '0px';
    const pw = popup.offsetWidth, ph = popup.offsetHeight;
    const left = Math.max(8, Math.min(anchor.left, innerWidth - pw - 8));
    let top = anchor.bottom + 6;
    if (top + ph > innerHeight - 8) top = Math.max(8, anchor.top - ph - 6);
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
  }

  /** Mark entries whose card already exists in Anki. */
  async #markExisting(token: number, entries: DictEntry[]): Promise<void> {
    try {
      const out = await getJson<{ canAdd: boolean[] } | ErrorResponse>('/api/anki/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: entries.map((e) => ({ term: e.term, reading: e.reading })) }),
      });
      if (isError(out) || token !== this.#token) return;
      out.canAdd.forEach((can, n) => {
        if (!can) this.#setButton(this.#popup.querySelector<HTMLButtonElement>(`.entry[data-i="${n}"] .anki-add`), 'added');
      });
    } catch { /* Anki closed: leave the buttons as they are */ }
  }

  #setButton(btn: HTMLButtonElement | null, state: 'add' | 'busy' | 'added' | 'error'): void {
    if (!btn) return;
    btn.dataset.state = state;
    btn.textContent = state === 'added' ? '✓' : state === 'error' ? '✕' : state === 'busy' ? '…' : '+';
    btn.title = state === 'added' ? 'In Anki' : state === 'error' ? 'Could not add' : 'Add to Anki';
  }

  async #addToAnki(btn: HTMLButtonElement): Promise<void> {
    const entryEl = btn.closest<HTMLElement>('.entry');
    const entry = this.#entries[Number(entryEl?.dataset.i)];
    const ctx = this.#context;
    if (!entry || !entryEl) return;
    const err = entryEl.querySelector<HTMLElement>('.anki-err');
    if (err) err.hidden = true;
    this.#setButton(btn, 'busy');
    const card: AnkiCardRequest = {
      entry: { term: entry.term, reading: entry.reading, glosses: entry.glosses, dict: entry.dict, ...(entry.reasons ? { reasons: entry.reasons } : {}) },
      ...(ctx ? { sentence: ctx.sentence, start: ctx.start, len: ctx.len } : {}),
    };
    const image = ctx && this.screenshot?.(ctx.block);
    if (image) card.image = image;
    try {
      const out = await getJson<{ noteId: number } | ErrorResponse>('/api/anki/add', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(card),
      });
      if (isError(out)) throw new Error(out.error);
      this.#setButton(btn, 'added');
    } catch (e) {
      this.#setButton(btn, 'error');
      if (err) { err.textContent = `Anki: ${errorMessage(e)}`; err.hidden = false; }
    }
  }

  #clearHighlight(): void {
    this.#highlighted.forEach((s) => s.classList.remove('hl'));
    this.#highlighted = [];
  }
}

/** The sentence around chars[i] (the match is `len` characters, line breaks not counted), cut at 。！？ on either side. */
function sentenceAround(chars: string[], i: number, len: number): { sentence: string; start: number; len: number } {
  const kept: string[] = [];
  let at = 0;
  chars.forEach((c, j) => { if (c !== '\n') { if (j === i) at = kept.length; kept.push(c); } });
  const text = kept.join('');
  const end = Math.min(text.length, at + len);
  let s0 = 0;
  for (let k = at - 1; k >= 0; k--) if (SENTENCE_STOPS.includes(text[k] ?? '')) { s0 = k + 1; break; }
  let e0 = text.length;
  for (let k = end; k < text.length; k++) if (SENTENCE_STOPS.includes(text[k] ?? '')) { e0 = k + 1; break; }
  return { sentence: text.slice(s0, e0), start: at - s0, len: end - at };
}
