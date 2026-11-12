// Drag-to-select OCR region drawn on a canvas over the video. One saved region per source.
import { store } from '../lib/util.ts';
import type { Region } from './capture.ts';

interface Drag {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const clamp = (v: number): number => Math.max(0, Math.min(1, v));

/** A colour token from style.css (a canvas can't use var(), but it can take the value). */
const token = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function normalize({ x0, y0, x1, y1 }: Drag): Region {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
}

export class RegionSelector {
  region: Region | null = null;
  /** Called when the region is cleared or re-drawn, so things positioned from the old one can be dropped. */
  onChange: (() => void) | null = null;

  readonly #canvas: HTMLCanvasElement;
  readonly #hint: HTMLElement;
  #drag: Drag | null = null;
  #source = 'default';

  constructor(canvas: HTMLCanvasElement, hint: HTMLElement) {
    this.#canvas = canvas;
    this.#hint = hint;
    new ResizeObserver(() => this.#resize()).observe(canvas);
    canvas.addEventListener('pointerdown', e => this.#onDown(e));
    canvas.addEventListener('pointermove', e => this.#onMove(e));
    canvas.addEventListener('pointerup', () => this.#onUp());
  }

  /** Switch to the saved region for a source (capture card id or desktop). */
  setSource(source: string): void {
    this.#source = source;
    this.region = store.get<Region | null>(this.#key, null);
    this.draw();
    this.onChange?.();
  }

  clear(): void {
    this.region = null;
    store.set(this.#key, null);
    this.draw();
    this.onChange?.();
  }

  draw(): void {
    const ctx = this.#canvas.getContext('2d');
    if (!ctx) return;
    const W = this.#canvas.width,
      H = this.#canvas.height;
    ctx.clearRect(0, 0, W, H);
    const r = this.#drag ? normalize(this.#drag) : this.region;
    this.#hint.hidden = Boolean(r);
    if (!r) return;
    const x = r.x * W,
      y = r.y * H,
      w = r.w * W,
      h = r.h * H;
    ctx.fillStyle = token('--region-dim'); // dim everything outside the region
    ctx.fillRect(0, 0, W, y);
    ctx.fillRect(0, y + h, W, H - y - h);
    ctx.fillRect(0, y, x, h);
    ctx.fillRect(x + w, y, W - x - w, h);
    ctx.strokeStyle = token('--vt-hl'); // the video highlighter, so it reads on any picture
    ctx.lineWidth = 2 * devicePixelRatio;
    ctx.strokeRect(x, y, w, h);
  }

  get #key(): string {
    return `region:${this.#source}`;
  }

  #resize(): void {
    const r = this.#canvas.getBoundingClientRect();
    this.#canvas.width = Math.round(r.width * devicePixelRatio);
    this.#canvas.height = Math.round(r.height * devicePixelRatio);
    this.draw();
  }

  #point(e: PointerEvent): { x: number; y: number } {
    const r = this.#canvas.getBoundingClientRect();
    return {
      x: clamp((e.clientX - r.left) / r.width),
      y: clamp((e.clientY - r.top) / r.height),
    };
  }

  #onDown(e: PointerEvent): void {
    this.#canvas.setPointerCapture(e.pointerId);
    const p = this.#point(e);
    this.#drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  }

  #onMove(e: PointerEvent): void {
    if (!this.#drag) return;
    const p = this.#point(e);
    this.#drag.x1 = p.x;
    this.#drag.y1 = p.y;
    this.draw();
  }

  #onUp(): void {
    if (!this.#drag) return;
    const r = normalize(this.#drag);
    this.#drag = null;
    if (r.w > 0.01 && r.h > 0.01) {
      this.region = r;
      store.set(this.#key, r);
      this.onChange?.();
    }
    this.draw();
  }
}
