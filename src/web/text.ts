// Hoverable Japanese text blocks, the OCR history list and the scene panel.

/** Characters of each rendered block, so the popup can read text after the hovered char. */
export const blockChars = new WeakMap<HTMLElement, string[]>();

/** Render text as one <span> per character inside a `.jp` block. */
export function jpBlock(text: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'jp';
  const chars = Array.from(text);
  blockChars.set(el, chars);
  const frag = document.createDocumentFragment();
  chars.forEach((ch, i) => {
    const s = document.createElement('span');
    s.textContent = ch;
    s.dataset.i = String(i);
    frag.append(s);
  });
  el.append(frag);
  return el;
}

function muted(html: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'muted';
  p.innerHTML = html;
  return p;
}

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
    this.#el.replaceChildren(muted('Select a region and press the OCR key to read it.'));
  }
}

export class ScenePanel {
  readonly #el: HTMLElement;

  constructor(el: HTMLElement) {
    this.#el = el;
    this.#el.replaceChildren(muted('Press the Describe key to have Claude describe the current scene.'));
  }

  loading(): void { this.#el.replaceChildren(muted('Describing…')); }

  show(text: string): void { this.#el.replaceChildren(jpBlock(text)); }

  error(message: string): void {
    const p = document.createElement('p');
    p.className = 'error';
    p.textContent = message;
    this.#el.replaceChildren(p);
  }
}
