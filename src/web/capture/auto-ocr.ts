// Auto OCR for capture cards: watches a small thumbnail of the saved text region and asks for an OCR as soon as the
// text has changed and stopped changing. Event driven: it runs on video frames (requestVideoFrameCallback), so it costs
// nothing while the capture card is not delivering frames and nothing at all while auto OCR is off.
import type { Region } from './capture.ts';

/** Look at the region at most this often. Lower = notices changes sooner, more (cheap) thumbnail work. */
const SAMPLE_MS = 100;
/** Unchanged samples needed before reading, so half-printed (typewriter) text is not read. Lower = less lag. */
const STABLE_SAMPLES = 2;
/** A thumbnail pixel counts as changed when its brightness moves by more than this (0..255). */
const PIXEL_DELTA = 40;
/** The text counts as changed when more than this fraction of thumbnail pixels changed (ignores capture noise). */
const CHANGED_FRACTION = 0.008;

export interface AutoOcrHooks {
  /** The saved text region, if any. */
  region(): Region | null;
  /** Small grayscale copy of the region, or null when no frame is available. */
  thumbnail(region: Region): Uint8Array | null;
  /** The text under the region started changing: drop anything drawn for the old text. */
  onChanging(): void;
  /** The text settled: read it. Resolves when the read is finished. */
  onSettled(): Promise<void>;
}

export class AutoOcr {
  /** Bumped every time the region's pixels change; lets a finished OCR see that its capture is already out of date. */
  generation = 0;

  readonly #video: HTMLVideoElement;
  readonly #hooks: AutoOcrHooks;
  #on = false;
  #handle = 0;
  #lastSample = -Infinity;
  #last: Uint8Array | null = null;
  #pending = false;
  #stable = 0;
  #busy = false;

  constructor(video: HTMLVideoElement, hooks: AutoOcrHooks) {
    this.#video = video;
    this.#hooks = hooks;
  }

  setActive(on: boolean): void {
    if (on === this.#on) return;
    this.#on = on;
    this.reset();
    if (on) this.#arm();
    else if (this.#handle) {
      this.#video.cancelVideoFrameCallback(this.#handle);
      this.#handle = 0;
    }
  }

  /** Forget the previous thumbnail (region or source changed): the next look reads whatever is on screen. */
  reset(): void {
    this.#last = null;
    this.#pending = this.#on;
    this.#stable = 0;
    this.generation++;
  }

  #arm(): void {
    if (this.#on && !this.#handle)
      this.#handle = this.#video.requestVideoFrameCallback(this.#onFrame);
  }

  readonly #onFrame = (now: number): void => {
    this.#handle = 0;
    if (!this.#on) return;
    if (now - this.#lastSample >= SAMPLE_MS) {
      this.#lastSample = now;
      this.#sample();
    }
    this.#arm();
  };

  #sample(): void {
    const region = this.#hooks.region();
    if (!region) {
      this.#last = null;
      return;
    }
    const now = this.#hooks.thumbnail(region);
    if (!now) return;
    const prev = this.#last;
    this.#last = now;
    if (prev?.length !== now.length) {
      this.#pending = true;
      this.#stable = 0;
      return;
    } // first look

    let changed = 0;
    for (let i = 0; i < now.length; i++)
      if (Math.abs((now[i] ?? 0) - (prev[i] ?? 0)) > PIXEL_DELTA) changed++;
    if (changed > now.length * CHANGED_FRACTION) {
      this.#pending = true;
      this.#stable = 0;
      this.generation++;
      this.#hooks.onChanging(); // don't leave stale boxes over new text
      return;
    }
    // Settled. If a read is still running, keep waiting: the next sample after it finishes starts the latest read.
    if (this.#pending && ++this.#stable >= STABLE_SAMPLES && !this.#busy) {
      this.#pending = false;
      void this.#run();
    }
  }

  async #run(): Promise<void> {
    this.#busy = true;
    try {
      await this.#hooks.onSettled();
    } finally {
      this.#busy = false;
    }
  }
}
