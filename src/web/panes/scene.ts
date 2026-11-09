// The scene panel: Claude's description of the current frame.
import { muted } from '../lib/util.ts';
import { jpBlock } from '../text/jp-block.ts';

export class ScenePanel {
  readonly #el: HTMLElement;

  constructor(el: HTMLElement) {
    this.#el = el;
    this.#el.replaceChildren(
      muted(
        'Ask for a scene description to get story context and useful vocabulary.',
      ),
    );
  }

  loading(): void {
    this.#el.replaceChildren(muted('Looking at the scene…'));
  }

  show(text: string): void {
    this.#el.replaceChildren(jpBlock(text));
  }

  error(message: string): void {
    const p = document.createElement('p');
    p.className = 'error';
    p.textContent = message;
    this.#el.replaceChildren(p);
  }
}
