// Invisible, hoverable copy of the OCR'd text laid over the capture-card video, so the dictionary popup works in place.
// The spans carry the `.jp` markup that DictionaryPopup already listens for; they are transparent and only the
// highlight (`.hl`) is visible.
import type { OcrResult } from '../../shared/api.ts';
import { jpBlock } from '../text/jp-block.ts';
import type { Region } from './capture.ts';

export class VideoTextLayer {
  readonly #el: HTMLElement;
  #held = false;

  constructor(el: HTMLElement) {
    this.#el = el;
    el.hidden = true; // only shown while the hold key is down
  }

  /** Lay out `result.boxes` (pixels of the OCR'd crop) over the video, given the crop region used (0..1 of the frame). */
  show(result: OcrResult, region: Region): void {
    const flat: {
      c: string;
      x: number;
      y: number;
      w: number;
      h: number;
      vertical?: boolean;
    }[] = [];
    result.boxes.forEach((line, li) => {
      if (li > 0) flat.push({ c: '\n', x: 0, y: 0, w: 0, h: 0 });
      for (const ch of line.chars) {
        const c = Array.from(ch.c)[0];
        if (c?.trim()) flat.push({ ...ch, c, vertical: line.vertical });
      }
    });
    if (!flat.length || !result.width || !result.height) {
      this.clear();
      return;
    }

    // One block for all lines (joined by '\n'), so a word that wraps onto the next line can still be looked up.
    const block = jpBlock(flat.map(f => f.c).join(''));
    const pct = (v: number): string => `${(v * 100).toFixed(3)}%`;
    flat.forEach((f, i) => {
      const s = block.children[i];
      if (!(s instanceof HTMLElement)) return;
      if (f.c === '\n') {
        s.hidden = true;
        return;
      }
      s.style.left = pct(region.x + (f.x / result.width) * region.w);
      s.style.top = pct(region.y + (f.y / result.height) * region.h);
      s.style.width = pct((f.w / result.width) * region.w);
      s.style.height = pct((f.h / result.height) * region.h);
      s.classList.toggle('v', Boolean(f.vertical)); // a column's: the highlight's line runs down its right side
    });
    this.#el.replaceChildren(block);
    this.#el.hidden = !this.#held;
  }

  clear(): void {
    this.#el.replaceChildren();
  }

  /** The hold key is down: reveal the hoverable text. Releasing hides it again (the text is kept). */
  hold(on: boolean): void {
    this.#held = on;
    this.#el.hidden = !on;
  }
}
