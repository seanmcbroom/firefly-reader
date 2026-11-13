// Manages one persistent PowerShell process running native/ocr.ps1 (Windows.Media.Ocr).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import {
  DEFAULT_MAX_DIM,
  type OcrChar,
  type OcrLine,
  type OcrResponse,
} from '../../shared/api.ts';
import type { OcrEngine } from './engine.ts';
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
function lineChars(line: RawLine): OcrLine {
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

export class WindowsOcr implements OcrEngine {
  readonly name = 'windows';
  ready = false;
  error: string | null = null;
  maxDim = DEFAULT_MAX_DIM;

  readonly #script: string;
  readonly #lang: string;
  /** The running worker, and the requests it has not answered yet (its own: answers are matched to them in order). */
  #proc: ChildProcessWithoutNullStreams | null = null;
  #queue: Pending[] = [];
  #stopped = false;

  constructor(script: string, lang: string) {
    this.#script = script;
    this.#lang = lang;
  }

  start(): void {
    this.ready = false;
    this.#stopped = false; // started again after a stop (engine switched back): crashes restart it again
    const proc = spawn(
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
      { windowsHide: true },
    );
    // Each worker answers only what was sent to it: an old worker exiting must not fail (or take) a new one's requests.
    const queue: Pending[] = [];
    this.#proc = proc;
    this.#queue = queue;
    let gotStatus = false;

    readline.createInterface({ input: proc.stdout }).on('line', raw => {
      const line = raw.trim();
      if (!line) return;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        console.error('[ocr] bad output:', line);
        return;
      }
      if (!gotStatus) {
        gotStatus = true;
        if (this.#proc === proc) this.#onStatus(msg as StatusMessage);
      } else {
        queue.shift()?.(msg as ResultMessage);
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d: string) =>
      console.error('[ocr stderr]', d.trim()),
    );
    proc.on('exit', code => {
      for (const pending of queue.splice(0))
        pending({ error: 'OCR worker crashed' });
      if (this.#proc !== proc) return; // stopped, or replaced by a newer worker
      this.#proc = null; // until the restart, a read answers "not running" instead of waiting on a dead worker
      this.ready = false;
      if (this.#stopped) return;
      console.error(`[ocr] worker exited (${code}), restarting`);
      setTimeout(() => {
        if (!this.#stopped) this.start();
      }, 1000);
    });
  }

  stop(): void {
    this.#stopped = true;
    this.ready = false;
    this.#proc?.kill(); // its exit answers what it still owes
    this.#proc = null;
  }

  /**
   * `image` is the file bytes, the same bytes already base64-encoded (skips a decode/encode round trip for big screenshots), or
   * decoded pixels (sent on as a gray BMP). A request already sent to the worker can't be stopped, so `signal` is not used.
   */
  recognize(
    image: Buffer | string | Raster,
    _signal?: AbortSignal,
  ): Promise<OcrResponse> {
    const payload =
      typeof image === 'string'
        ? image
        : (isRaster(image) ? encodeGrayBmp(image) : image).toString('base64');
    const t0 = Date.now();
    return new Promise(resolve => {
      if (!this.#proc) {
        resolve({ error: 'OCR worker not running' });
        return;
      }
      this.#queue.push(msg => {
        if (msg.error) {
          resolve({ error: msg.error });
          return;
        }
        // Boxes drive the overlay; `lines` keeps the cleaned text (and its Latin spacing) for display and the tutor.
        const read = (msg.lines ?? [])
          .map(l => ({ l, text: cleanLine(l.text) }))
          .filter(r => r.text);
        const lines = read.map(r => r.text);
        resolve({
          lines,
          text: lines.join('\n'),
          boxes: read.map(r => lineChars(r.l)),
          width: msg.width ?? 0,
          height: msg.height ?? 0,
          ms: Date.now() - t0,
          ...(msg.engineMs === undefined ? {} : { engineMs: msg.engineMs }),
        });
      });
      this.#proc.stdin.write(payload + '\n');
    });
  }

  #onStatus(msg: StatusMessage): void {
    this.ready = msg.ready;
    this.error = msg.ready ? null : (msg.error ?? 'unknown OCR error');
    if (msg.maxDim) this.maxDim = msg.maxDim;
    if (msg.ready) console.log(`[ocr] ready (${msg.lang})`);
    else console.error(`[ocr] ${this.error}`);
  }
}
