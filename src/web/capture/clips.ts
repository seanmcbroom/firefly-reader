// Which stretch of the capture card's audio a card gets ({sentence-audio}): one clip per read, fitted to how it was read.
// - Auto-read reads a line as it appears, so its clip runs from the line's first change until the next line starts (at
//   most 20 s); a card added while the line is still up gets the clip so far.
// - A read by hand comes after the line appeared, so its clip is the 10 s before the read and the 3 s after; a card added
//   sooner waits out those 3 s.
// The Desktop helper cuts its own clips the second way (Program.Lookup.cs).
import { CLIP_RATE, wavFile } from '../../shared/wav.ts';
import type { GameAudio } from './game-audio.ts';

const BEFORE_S = 10;
const AFTER_S = 3;
const AUTO_MAX_S = 20;
/** A line's first change is seen up to a sample (100 ms) late; its voice may start with it. */
const AUTO_LEAD_S = 0.3;

/** The latest read's clip: where it starts and ends (null while auto-read's line is still up), and its samples once cut. */
interface Clip {
  start: number;
  end: number | null;
  pcm: Promise<Int16Array> | null;
  timer: number;
}

const msUntil = (audio: GameAudio, pos: number): number =>
  Math.max(0, ((pos - audio.now()) / CLIP_RATE) * 1000);

/** Base64 of `bytes`, in chunks (one String.fromCharCode call can't take half a megabyte of arguments). */
function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export class CardClips {
  readonly #audio: GameAudio;
  #clip: Clip | null = null;
  /** Where auto-read saw the text start changing, for the next line's clip. */
  #lineStart: number | null = null;

  constructor(audio: GameAudio) {
    this.#audio = audio;
  }

  /** The current position, to mark a read by. */
  now(): number {
    return this.#audio.now();
  }

  /** Auto-read saw the text start to change: the line on screen is going, and the next one starts here. */
  lineChanging(): void {
    if (!this.#audio.recording) return;
    const now = this.#audio.now();
    this.#lineStart ??= now;
    if (this.#clip?.end === null) this.#cut(this.#clip, now);
  }

  /**
   * A read finished: `at` is when its frame was taken, `auto` whether auto-read did it, `sameLine` whether it found the line
   * it already had (then an auto-read clip carries on).
   */
  read(at: number, auto: boolean, sameLine: boolean): void {
    const lineStart = this.#lineStart;
    this.#lineStart = null; // used by this read either way: a flicker over the same line is not the next line's start
    if (auto && sameLine && this.#clip) return;
    this.#drop();
    if (!this.#audio.recording) return;
    const rate = CLIP_RATE;
    const clip: Clip = auto
      ? {
          start: (lineStart ?? at) - AUTO_LEAD_S * rate,
          end: null,
          pcm: null,
          timer: 0,
        }
      : {
          start: at - BEFORE_S * rate,
          end: at + AFTER_S * rate,
          pcm: null,
          timer: 0,
        };
    const end = clip.end ?? clip.start + AUTO_MAX_S * rate;
    clip.timer = window.setTimeout(
      () => this.#cut(clip, end),
      msUntil(this.#audio, end),
    );
    this.#clip = clip;
  }

  /** The latest read's clip as base64 WAV, or undefined when there is none. */
  async wav(): Promise<string | undefined> {
    const clip = this.#clip;
    if (!clip || !this.#audio.recording) return undefined;
    let pcm: Int16Array;
    if (clip.pcm) pcm = await clip.pcm;
    else if (clip.end === null)
      pcm = await this.#audio.clip(clip.start, this.#audio.now()); // the line is still up: what there is so far
    else {
      const end = clip.end;
      await new Promise(r => setTimeout(r, msUntil(this.#audio, end))); // a read by hand: its 3 s after
      pcm = await this.#cut(clip, end);
    }
    return pcm.length ? base64(wavFile(pcm, CLIP_RATE)) : undefined;
  }

  /** Close `clip` at `end` and cut its samples (once). */
  #cut(clip: Clip, end: number): Promise<Int16Array> {
    clearTimeout(clip.timer);
    clip.end = end;
    clip.pcm ??= this.#audio.clip(clip.start, end);
    return clip.pcm;
  }

  #drop(): void {
    if (this.#clip) clearTimeout(this.#clip.timer);
    this.#clip = null;
  }
}
