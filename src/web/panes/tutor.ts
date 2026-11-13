// The Tutor tab: this session's tutor answers (the server keeps the last 20), newest first, filled in as they are written. It
// gets Desktop mode's answers too. Hover a word to look it up.
import type { TutorAnswer, TutorAnswersResponse } from '../../shared/api.ts';
import { getJson, muted } from '../lib/util.ts';
import { jpBlock } from '../text/jp-block.ts';

/** As many as the server keeps. */
const MAX_ITEMS = 20;

export class TutorList {
  readonly #el: HTMLElement;
  readonly #items = new Map<number, HTMLElement>();

  constructor(el: HTMLElement) {
    this.#el = el;
    el.replaceChildren(
      muted('Answers from the tutor show up here. Hover a word to look it up.'),
    );
  }

  /** The answers the server has from before the page opened. */
  async load(): Promise<void> {
    try {
      const { answers } = await getJson<TutorAnswersResponse>('/api/tutor');
      for (const a of [...answers].reverse()) this.apply(a);
    } catch {
      /* server unreachable: the list starts empty */
    }
  }

  /** An answer started, grew or finished. Returns true when it is a new one. */
  apply(a: TutorAnswer): boolean {
    let item = this.#items.get(a.id);
    const added = !item;
    if (!item) {
      item = document.createElement('article');
      item.className = 'tutor-item';
      this.#el.querySelector(':scope > .muted')?.remove();
      this.#el.prepend(item);
      this.#items.set(a.id, item);
      for (const [id, old] of this.#items) {
        if (this.#items.size <= MAX_ITEMS) break;
        old.remove();
        this.#items.delete(id);
      }
    }
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = [new Date(a.at).toLocaleTimeString(), a.prompt, a.model]
      .filter(Boolean)
      .join(' · ');
    const parts: HTMLElement[] = [meta];
    if (a.text) parts.push(jpBlock(a.text));
    else if (!a.done) parts.push(muted('Thinking…'));
    if (a.stopped) parts.push(muted('Closed before it was finished.'));
    if (a.error) {
      const p = document.createElement('p');
      p.className = 'error';
      p.textContent = a.error;
      parts.push(p);
    }
    item.replaceChildren(...parts);
    return added;
  }
}
