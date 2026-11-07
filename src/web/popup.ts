// Hover popup dictionary over `.jp` text blocks.
import type { LookupResponse } from '../shared/api.ts';
import { blockChars } from './text.ts';
import { esc, getJson } from './util.ts';

const JP_CHAR = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ々〆ヵヶ]/;
const MAX_QUERY = 16;

export class DictionaryPopup {
  enabled = false;

  readonly #popup: HTMLElement;
  readonly #cache = new Map<string, Promise<LookupResponse>>();
  #token = 0;
  #highlighted: Element[] = [];

  constructor(popup: HTMLElement) {
    this.#popup = popup;
    document.addEventListener('mouseover', (e) => { void this.#onHover(e); });
  }

  hide(): void {
    this.#popup.hidden = true;
    this.#clearHighlight();
  }

  async #onHover(e: MouseEvent): Promise<void> {
    const target = e.target;
    if (!(target instanceof Element) || this.#popup.contains(target)) return;
    const span = target.closest<HTMLElement>('.jp > span');
    const block = span?.parentElement;
    const chars = block && blockChars.get(block);
    if (!span || !block || !chars) {
      if (!target.closest('.jp')) this.hide();
      return;
    }
    const i = Number(span.dataset.i);
    if (!JP_CHAR.test(chars[i] ?? '')) { this.hide(); return; }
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
    if (!res.length) { this.#popup.hidden = true; return; }
    this.#highlighted = idx.slice(0, res.length).flatMap((j) => block.children[j] ?? []);
    this.#highlighted.forEach((s) => s.classList.add('hl'));
    this.#show(res, span.getBoundingClientRect());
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

  #show(res: LookupResponse, anchor: DOMRect): void {
    const popup = this.#popup;
    popup.innerHTML = res.entries.map((en) => `
      <div class="entry">
        <span class="dict">${esc(en.dict)}</span>
        <span class="term">${esc(en.term)}</span>${en.reading && en.reading !== en.term ? `<span class="reading">${esc(en.reading)}</span>` : ''}
        <ol>${en.glosses.map((g) => `<li>${esc(g)}</li>`).join('')}</ol>
      </div>`).join('');
    popup.hidden = false;
    const pw = popup.offsetWidth, ph = popup.offsetHeight;
    const left = Math.max(8, Math.min(anchor.left, innerWidth - pw - 8));
    let top = anchor.bottom + 6;
    if (top + ph > innerHeight - 8) top = Math.max(8, anchor.top - ph - 6);
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
  }

  #clearHighlight(): void {
    this.#highlighted.forEach((s) => s.classList.remove('hl'));
    this.#highlighted = [];
  }
}
