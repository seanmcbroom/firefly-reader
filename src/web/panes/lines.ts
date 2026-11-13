// The Lines pane: every line read from the capture card, newest first.
import { muted } from '../lib/util.ts';
import { jpBlock } from '../text/jp-block.ts';

/** Lines kept in the pane; older ones drop off the bottom. */
const MAX_LINES = 200;
/** Lines kept for the tutor's questions (its settings send up to this many). */
const RECENT_LINES = 10;

export class History {
  lastText = '';
  readonly #el: HTMLElement;
  /** The newest lines, oldest first. */
  #recent: string[] = [];

  constructor(el: HTMLElement) {
    this.#el = el;
    this.clear();
  }

  /** The lines read lately, oldest first: the context a tutor question sends. */
  recent(): string[] {
    return [...this.#recent];
  }

  add(text: string, meta: string): void {
    this.#el.querySelector('.muted')?.remove();
    this.lastText = text;
    this.#recent = [...this.#recent, text].slice(-RECENT_LINES);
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
    this.#recent = [];
    this.#el.replaceChildren(
      muted('Lines you read show up here. Hover a word to look it up.'),
    );
  }
}
