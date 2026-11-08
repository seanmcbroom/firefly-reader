// The Lines pane: every line read from the capture card, newest first.
import { muted } from '../lib/util.ts';
import { jpBlock } from '../text/jp-block.ts';

export class History {
  lastText = '';
  readonly #el: HTMLElement;
  readonly #max: number;

  constructor(el: HTMLElement, max = 200) {
    this.#el = el;
    this.#max = max;
    this.clear();
  }

  add(text: string, meta: string): void {
    this.#el.querySelector('.muted')?.remove();
    this.lastText = text;
    const line = document.createElement('div');
    line.className = 'line';
    const m = document.createElement('span');
    m.className = 'meta';
    m.textContent = `${new Date().toLocaleTimeString()} · ${meta}`;
    line.append(jpBlock(text), m);
    this.#el.prepend(line);
    while (this.#el.children.length > this.#max) this.#el.lastElementChild?.remove();
  }

  clear(): void {
    this.lastText = '';
    this.#el.replaceChildren(muted('Lines you read show up here. Hover a word to look it up.'));
  }
}
