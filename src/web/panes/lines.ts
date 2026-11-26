// The Lines pane: every line read from the capture card, newest first.
import { placeholder } from '../lib/util.ts';
import { jpBlock } from '../text/jp-block.ts';

/** Lines kept in the pane; older ones drop off the bottom. */
const MAX_LINES = 200;

export class History {
  lastText = '';
  readonly #el: HTMLElement;

  constructor(el: HTMLElement) {
    this.#el = el;
    this.clear();
  }

  add(text: string, meta: string): void {
    this.#el.querySelector('.placeholder')?.remove();
    this.lastText = text;
    const line = document.createElement('div');
    line.className = 'line';
    const m = document.createElement('span');
    m.className = 'meta';
    m.textContent = `${new Date().toLocaleTimeString()} · ${meta}`;
    line.append(jpBlock(text), m);
    this.#el.prepend(line);
    while (this.#el.children.length > MAX_LINES)
      this.#el.lastElementChild?.remove();
  }

  clear(): void {
    this.lastText = '';
    this.#el.replaceChildren(
      placeholder('Lines you read show up here. Hover a word to look it up.'),
    );
  }
}
