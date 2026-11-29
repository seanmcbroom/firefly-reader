// Windows' built-in OCR (Windows.Media.Ocr): one long-lived PowerShell process running native/ocr.ps1. It takes one base64 image
// per line on stdin and answers one JSON line each, in order; its first line says whether the language is installed.
import {
  DEFAULT_MAX_DIM,
  type OcrChar,
  type OcrLine,
} from '../../shared/api.ts';
import { spawnJsonLines, type JsonLinesProcess } from '../jsonl.ts';
import type { OcrEngine, OcrResponse } from './engine.ts';
import { encodeGrayBmp, isRaster, type Raster } from './image.ts';

interface StatusMessage {
  ready: boolean;
  error?: string;
  lang?: string;
  maxDim?: number;
}
interface RawWord {
  t: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
interface RawLine {
  text: string;
  words: RawWord[];
}
interface ResultMessage {
  lines?: RawLine[];
  width?: number;
  height?: number;
  engineMs?: number;
  error?: string;
}
type Pending = (msg: ResultMessage) => void;

const CJK = '\\u3000-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef';
// Windows OCR puts spaces between every Japanese character.
const CJK_SPACES = new RegExp(`(?<=[${CJK}])\\s+|\\s+(?=[${CJK}])`, 'g');

function cleanLine(line: string): string {
  return line.replace(CJK_SPACES, '').trim();
}

/** Split each OCR word into per-character boxes (Japanese words are usually single chars; Latin words get split evenly). */
function charBoxes(line: RawLine): OcrLine {
  const chars: OcrChar[] = [];
  for (const word of line.words) {
    const letters = Array.from(word.t).filter(c => c.trim());
    const w = word.w / (letters.length || 1);
    letters.forEach((c, i) =>
      chars.push({ c, x: word.x + i * w, y: word.y, w, h: word.h }),
    );
  }
  // Per-char boxes are tight around the glyph ("る" is shorter than "食"); use the line's extent so hover boxes are even.
  if (!chars.length) return { text: '', chars };
  const top = Math.min(...chars.map(b => b.y));
  const bottom = Math.max(...chars.map(b => b.y + b.h));
  for (const b of chars) {
    b.y = top;
    b.h = bottom - top;
  }
  return { text: chars.map(b => b.c).join(''), chars };
}

/** A worker that exits this soon after starting, this many times in a row, is not restarted again. */
const QUICK_EXIT_MS = 10_000;
const MAX_QUICK_EXITS = 3;

export class WindowsOcr implements OcrEngine {
  ready = false;
  error: string | null = null;
  maxDim = DEFAULT_MAX_DIM;
  onChange: (() => void) | null = null;

  readonly #script: string;
  readonly #lang: string;
  /** The running worker, and the requests it has not answered yet (its own: answers are matched to them in order). */
  #worker: JsonLinesProcess | null = null;
  #queue: Pending[] = [];
  #stopped = false;
  #quickExits = 0;

  constructor(script: string, lang: string) {
    this.#script = script;
    this.#lang = lang;
  }

  start(): void {
    this.#set(false, null);
    this.#stopped = false; // started again after a stop (engine switched back): crashes restart it again
    // Each worker answers only what was sent to it: an old worker exiting must not fail (or take) a new one's requests.
    const queue: Pending[] = [];
    let gotStatus = false;
    const started = Date.now();
    const worker = spawnJsonLines(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        this.#script,
        this.#lang,
      ],
      'ocr',
      msg => {
        if (gotStatus) queue.shift()?.(msg as ResultMessage);
        else {
          gotStatus = true;
          if (this.#worker === worker) this.#onStatus(msg as StatusMessage);
        }
      },
      code => {
        for (const pending of queue.splice(0))
          pending({ error: 'OCR worker crashed' });
        if (this.#worker !== worker) return; // stopped, or replaced by a newer worker
        this.#worker = null; // a read now answers "not running" instead of waiting on a dead worker
        if (this.#stopped) return this.#set(false, null);
        this.#quickExits =
          Date.now() - started < QUICK_EXIT_MS ? this.#quickExits + 1 : 1;
        if (this.#quickExits >= MAX_QUICK_EXITS)
          return this.#set(
            false,
            'The Windows OCR worker keeps stopping. Restart Firefly, or use MeikiOCR (Settings > Text reader).',
          );
        console.error(`[ocr] worker exited (${code}), restarting`);
        this.#set(false, null);
        setTimeout(() => {
          if (!this.#stopped) this.start();
        }, 1000);
      },
    );
    this.#worker = worker;
    this.#queue = queue;
  }

  stop(): void {
    this.#stopped = true;
    this.#worker?.proc.kill(); // its exit answers what it still owes
    this.#worker = null;
    this.#set(false, null);
  }

  /**
   * `image` is a PNG (passed on as it is) or the helper's gray pixels (sent as a gray BMP). A request already sent to the worker
   * can't be stopped, so this engine takes no AbortSignal.
   */
  recognize(image: Buffer | Raster): Promise<OcrResponse> {
    const payload = (isRaster(image) ? encodeGrayBmp(image) : image).toString(
      'base64',
    );
    const t0 = Date.now();
    return new Promise(resolve => {
      if (!this.#worker) {
        resolve({ error: this.error ?? 'OCR worker not running' });
        return;
      }
      this.#queue.push(msg => {
        if (msg.error) {
          resolve({ error: msg.error });
          return;
        }
        // The text keeps the cleaned line (with its Latin spacing); the boxes, one per character, drive the hover layers.
        const read = (msg.lines ?? [])
          .map(l => ({ l, text: cleanLine(l.text) }))
          .filter(r => r.text);
        resolve({
          text: read.map(r => r.text).join('\n'),
          boxes: read.map(r => charBoxes(r.l)),
          width: msg.width ?? 0,
          height: msg.height ?? 0,
          ms: Date.now() - t0,
          ...(msg.engineMs === undefined ? {} : { engineMs: msg.engineMs }),
        });
      });
      this.#worker.writeLine(payload);
    });
  }

  #onStatus(msg: StatusMessage): void {
    if (msg.maxDim) this.maxDim = msg.maxDim;
    if (msg.ready) {
      this.#quickExits = 0;
      console.log(`[ocr] ready (${msg.lang})`);
    } else console.error(`[ocr] ${msg.error ?? 'unknown OCR error'}`);
    this.#set(msg.ready, msg.ready ? null : (msg.error ?? 'unknown OCR error'));
  }

  #set(ready: boolean, error: string | null): void {
    if (ready === this.ready && error === this.error) return;
    this.ready = ready;
    this.error = error;
    this.onChange?.();
  }
}
