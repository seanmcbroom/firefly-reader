// The scene panel: Claude's description of the current frame. Its pane stays hidden until a description is asked for.
import { placeholder } from '../lib/util.ts';
import { jpBlock } from '../text/jp-block.ts';

export class ScenePanel {
  readonly #el: HTMLElement;
  readonly #pane: HTMLElement;

  constructor(el: HTMLElement, pane: HTMLElement) {
    this.#el = el;
    this.#pane = pane;
  }

  loading(): void {
    this.#set(placeholder('Looking at the scene…'));
  }

  show(text: string): void {
    this.#set(jpBlock(text));
  }

  error(message: string): void {
    const p = document.createElement('p');
    p.className = 'error';
    p.textContent = message;
    this.#set(p);
  }

  #set(content: Node): void {
    this.#el.replaceChildren(content);
    this.#pane.hidden = false;
  }
}
