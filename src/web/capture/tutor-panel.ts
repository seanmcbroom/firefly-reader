// The tutor's answer over the capture-card video (fullscreen too): a panel at the stage's right edge, open from a question
// until it is closed (its ×, Esc, or the tutor key again). Closing it before the answer is finished stops the answer, so no
// more is spent on it. Its Japanese can be hovered to look words up, like the Lines pane.
import type { TutorAnswer } from '../../shared/api.ts';
import { $, muted, postJson } from '../lib/util.ts';
import { jpBlock } from '../text/jp-block.ts';

/** Answers remembered for follow(): an answer's first events can arrive before the question's id does. */
const SEEN_MAX = 4;

function errorLine(message: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'error';
  p.textContent = message;
  return p;
}

/** Stop answer `id` on the server (its panel was closed); a failure only means it runs to its end. */
function stopAnswer(id: number): void {
  postJson('/api/tutor/cancel', { id }).catch(() => {
    /* the server is gone: nothing to stop */
  });
}

export class TutorPanel {
  readonly #el: HTMLElement;
  readonly #title: HTMLElement;
  readonly #body: HTMLElement;
  /** The answer shown; null while the question is on its way. */
  #id: number | null = null;
  #done = false;
  /** Closed before the question's id came back: stop that answer as soon as it does. */
  #dropped = false;
  readonly #seen = new Map<number, TutorAnswer>();

  constructor(el: HTMLElement) {
    this.#el = el;
    this.#title = $('#tutor .tutor-title');
    this.#body = $('#tutor .tutor-body');
    $('#tutor .tutor-close').addEventListener('click', () => this.close());
  }

  get open(): boolean {
    return !this.#el.hidden;
  }

  /** A question is being asked: open, thinking, until its answer comes. */
  asking(): void {
    this.#id = null;
    this.#done = false;
    this.#dropped = false;
    this.#title.textContent = 'Tutor';
    this.#body.replaceChildren(muted('Thinking…'));
    this.#body.scrollTop = 0;
    this.#el.hidden = false;
  }

  /** The question's answer is `id`. */
  follow(id: number): void {
    if (this.#dropped) {
      this.#dropped = false;
      stopAnswer(id);
      return;
    }
    if (!this.open) return;
    this.#id = id;
    const a = this.#seen.get(id);
    if (a) this.#render(a);
  }

  /** The question never reached Claude. */
  failed(message: string): void {
    this.#done = true;
    this.#dropped = false;
    if (this.open) this.#body.replaceChildren(errorLine(message));
  }

  /** An answer grew or finished (the `tutor` event). */
  apply(a: TutorAnswer): void {
    this.#seen.delete(a.id);
    this.#seen.set(a.id, a);
    for (const id of this.#seen.keys()) {
      if (this.#seen.size <= SEEN_MAX) break;
      this.#seen.delete(id);
    }
    if (this.open && a.id === this.#id) this.#render(a);
  }

  close(): void {
    if (!this.open) return;
    this.#el.hidden = true;
    if (this.#id === null) this.#dropped = !this.#done;
    else if (!this.#done) stopAnswer(this.#id);
    this.#id = null;
  }

  #render(a: TutorAnswer): void {
    this.#done = a.done;
    this.#title.textContent = a.prompt || 'Tutor';
    const parts: HTMLElement[] = [];
    if (a.text) parts.push(jpBlock(a.text));
    else if (!a.done) parts.push(muted('Thinking…'));
    if (a.error) parts.push(errorLine(a.error));
    this.#body.replaceChildren(...parts);
  }
}
