// Manages one persistent PowerShell process running native/ocr.ps1 (Windows.Media.Ocr).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { OcrChar, OcrLine, OcrResponse } from '../../shared/api.ts';

interface StatusMessage { ready: boolean; error?: string; lang?: string; maxDim?: number }
interface RawWord { t: string; x: number; y: number; w: number; h: number }
interface RawLine { text: string; words: RawWord[] }
interface ResultMessage { lines?: RawLine[]; width?: number; height?: number; engineMs?: number; error?: string }
type Pending = (msg: ResultMessage) => void;

const CJK = '\\u3000-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef';
// Windows OCR puts spaces between every Japanese character.
const CJK_SPACES = new RegExp(`(?<=[${CJK}])\\s+|\\s+(?=[${CJK}])`, 'g');

export function cleanLine(line: string): string {
  return line.replace(CJK_SPACES, '').trim();
}

/** Split each OCR word into per-character boxes (Japanese words are usually single chars; Latin words get split evenly). */
export function lineChars(line: RawLine): OcrLine {
  const chars: OcrChar[] = [];
  for (const word of line.words) {
    const letters = Array.from(word.t).filter((c) => c.trim());
    const w = word.w / (letters.length || 1);
    letters.forEach((c, i) => chars.push({ c, x: word.x + i * w, y: word.y, w, h: word.h }));
  }
  // Per-char boxes are tight around the glyph ("る" is shorter than "食"); use the line's extent so hover boxes are even.
  if (!chars.length) return { text: '', chars };
  const top = Math.min(...chars.map((b) => b.y));
  const bottom = Math.max(...chars.map((b) => b.y + b.h));
  for (const b of chars) { b.y = top; b.h = bottom - top; }
  return { text: chars.map((b) => b.c).join(''), chars };
}

/** What the server needs from an OCR engine. Windows' built-in OCR and MeikiOCR both provide it. */
export interface OcrEngine {
  readonly name: string;
  ready: boolean;
  error: string | null;
  maxDim: number;
  start(): void;
  stop(): void;
  /** `image` is the file bytes (PNG or BMP), or the same bytes base64-encoded. */
  recognize(image: Buffer | string): Promise<OcrResponse>;
}

export class OcrWorker implements OcrEngine {
  readonly name = 'windows';
  ready = false;
  error: string | null = null;
  maxDim = 10000;

  readonly #script: string;
  readonly #lang: string;
  #proc: ChildProcessWithoutNullStreams | null = null;
  #queue: Pending[] = [];
  #stopped = false;

  constructor(script: string, lang: string) {
    this.#script = script;
    this.#lang = lang;
  }

  start(): void {
    this.ready = false;
    const proc = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.#script, this.#lang,
    ], { windowsHide: true });
    this.#proc = proc;
    let gotStatus = false;
    let buf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg: unknown;
        try { msg = JSON.parse(line); } catch { console.error('[ocr] bad output:', line); continue; }
        if (!gotStatus) {
          gotStatus = true;
          this.#onStatus(msg as StatusMessage);
        } else {
          this.#queue.shift()?.(msg as ResultMessage);
        }
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d: string) => console.error('[ocr stderr]', d.trim()));
    proc.on('exit', (code) => {
      for (const pending of this.#queue.splice(0)) pending({ error: 'OCR worker crashed' });
      if (this.#stopped || this.#proc !== proc) return;
      console.error(`[ocr] worker exited (${code}), restarting`);
      setTimeout(() => this.start(), 1000);
    });
  }

  stop(): void {
    this.#stopped = true;
    this.#proc?.kill();
  }

  /** `image` is the file bytes, or the same bytes already base64-encoded (skips a decode/encode round trip for big screenshots). */
  recognize(image: Buffer | string): Promise<OcrResponse> {
    const t0 = Date.now();
    return new Promise((resolve) => {
      if (!this.#proc) { resolve({ error: 'OCR worker not running' }); return; }
      this.#queue.push((msg) => {
        if (msg.error) { resolve({ error: msg.error }); return; }
        // Boxes drive the overlay; `lines` keeps the cleaned text (and its Latin spacing) for display/Describe.
        const raw = (msg.lines ?? []).filter((l) => cleanLine(l.text));
        const lines = raw.map((l) => cleanLine(l.text));
        resolve({
          lines, text: lines.join('\n'), boxes: raw.map(lineChars),
          width: msg.width ?? 0, height: msg.height ?? 0, ms: Date.now() - t0,
          ...(msg.engineMs === undefined ? {} : { engineMs: msg.engineMs }),
        });
      });
      this.#proc.stdin.write((typeof image === 'string' ? image : image.toString('base64')) + '\n');
    });
  }

  #onStatus(msg: StatusMessage): void {
    this.ready = msg.ready;
    this.error = msg.ready ? null : (msg.error ?? 'unknown OCR error');
    if (msg.maxDim) this.maxDim = msg.maxDim;
    console.log(msg.ready ? `[ocr] ready (${msg.lang})` : `[ocr] ${this.error}`);
  }
}
