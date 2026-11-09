// MeikiOCR (https://github.com/rtr46/meikiocr): a detector that finds text lines plus a recognizer that reads each line
// as a row of *detected characters*, trained on Japanese video game text. Runs on ONNX Runtime (CPU).
//
// Why it is here: Windows' built-in OCR misses large outlined dialogue on busy backgrounds. The recognizer also yields a
// box per character, which is exactly what the hover overlay needs.
//
// onnxruntime-node is an optional dependency, loaded only when this engine is used. The two models (LGPL-3.0) live in
// models/meiki/: the repo and the packaged app ship them, and OcrManager.downloadMeikiModels (manager.ts) fetches them if missing.
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_MAX_DIM, type OcrChar, type OcrLine, type OcrResponse } from '../../shared/api.ts';
import { CANCELLED, type OcrEngine } from './engine.ts';
import { decodeImage, isRaster, type Raster } from './image.ts';

export const MEIKI_FILES = { detect: 'detect.onnx', recognize: 'recognize.onnx' } as const;

// The slice of onnxruntime-node's API this file uses (typed locally so the package stays optional).
interface OrtTensor { data: ArrayLike<number | bigint>; dims: readonly number[] }
interface OrtSession { inputNames: readonly string[]; outputNames: readonly string[]; run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>> }
interface OrtModule {
  InferenceSession: { create(file: string, options: Record<string, unknown>): Promise<OrtSession> };
  Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: number[]) => unknown;
}

const DET_W = 960, DET_H = 544, DET_THRESHOLD = 0.4; // detector input and the confidence to keep a text line
const REC_W = 960, REC_H = 32, REC_THRESHOLD = 0.1; // recognizer input and the confidence to keep a character
const X_OVERLAP = 0.3; // two characters overlapping more than this are one (the lower-confidence one is dropped)
const MAX_CHARS = 40; // the recognizer reads at most 48 characters; longer lines are read in pieces
const MAX_STRETCH = 1.15; // a screen whose shape is within this factor of the detector's is stretched; others are letterboxed
// Line pieces per recognizer run: measured 36 ms for one alone, about 23 ms each in batches of 8 (larger batches gain little).
const REC_BATCH = 8;

interface Sessions { ort: OrtModule; det: OrtSession; rec: OrtSession }
interface LineBox { x1: number; y1: number; x2: number; y2: number }

/** Run a MeikiOCR model on `n` CHW float32 images of w x h (both models take the images plus their size; batches work). */
function infer(ort: OrtModule, session: OrtSession, image: Float32Array, w: number, h: number, n = 1): Promise<Record<string, OrtTensor>> {
  const sizes = new BigInt64Array(n * 2);
  for (let i = 0; i < n; i++) { sizes[i * 2] = BigInt(w); sizes[i * 2 + 1] = BigInt(h); }
  return session.run({
    [session.inputNames[0] ?? 'images']: new ort.Tensor('float32', image, [n, 3, h, w]),
    [session.inputNames[1] ?? 'orig_target_sizes']: new ort.Tensor('int64', sizes, [n, 2]),
  });
}

let runtime: Promise<OrtModule | null> | null = null;
/** Is onnxruntime-node installed? (It is an optional dependency.) Only a success is remembered, so installing it later is noticed. */
export async function meikiRuntime(): Promise<OrtModule | null> {
  const name = 'onnxruntime-node';
  runtime ??= import(name).then((m: unknown) => (m as { default?: OrtModule }).default ?? (m as OrtModule)).catch(() => null);
  const found = await runtime;
  if (!found) runtime = null;
  return found;
}

export function meikiInstalled(dir: string): boolean {
  return Object.values(MEIKI_FILES).every((f) => fs.existsSync(path.join(dir, f)));
}

/**
 * Bilinear resample of a source rectangle into a CHW float32 tensor (B, G, R planes, 0..1), the way OpenCV's INTER_LINEAR does.
 * A gray raster puts the same value in all three planes. `base` is where the image starts in `out` (one image of a batch).
 */
function resizeInto(out: Float32Array, outW: number, outH: number, img: Raster, rx: number, ry: number, rw: number, rh: number, dw: number, dh: number, ox = 0, oy = 0, base = 0): void {
  const { width: sw, height: sh, data, channels: n } = img;
  const plane = outW * outH;
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ry + ((y + 0.5) * rh) / dh - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), wy = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(sw - 1, Math.max(0, rx + ((x + 0.5) * rw) / dw - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), wx = fx - x0;
      const i00 = (y0 * sw + x0) * n, i01 = (y0 * sw + x1) * n, i10 = (y1 * sw + x0) * n, i11 = (y1 * sw + x1) * n;
      const o = base + (y + oy) * outW + x + ox;
      if (n === 1) {
        const top = (data[i00] ?? 0) * (1 - wx) + (data[i01] ?? 0) * wx;
        const bottom = (data[i10] ?? 0) * (1 - wx) + (data[i11] ?? 0) * wx;
        out[o] = out[o + plane] = out[o + 2 * plane] = (top * (1 - wy) + bottom * wy) / 255;
        continue;
      }
      for (let c = 0; c < 3; c++) {
        const ch = 2 - c;
        const top = (data[i00 + ch] ?? 0) * (1 - wx) + (data[i01 + ch] ?? 0) * wx;
        const bottom = (data[i10 + ch] ?? 0) * (1 - wx) + (data[i11 + ch] ?? 0) * wx;
        out[o + c * plane] = (top * (1 - wy) + bottom * wy) / 255;
      }
    }
  }
}

interface Found { c: string; x1: number; x2: number; conf: number }

/** The first inference is slow (about 1.5 s of one-time setup). Do it at load time so the first real read is as fast as the rest. */
async function warmUp({ ort, det, rec }: Sessions): Promise<void> {
  await infer(ort, det, new Float32Array(3 * DET_H * DET_W), DET_W, DET_H);
  await infer(ort, rec, new Float32Array(3 * REC_H * REC_W), REC_W, REC_H);
}

export class MeikiOcr implements OcrEngine {
  readonly name = 'meiki';
  ready = false;
  error: string | null = 'Not started';
  maxDim = DEFAULT_MAX_DIM;

  readonly #dir: string;
  #sessions: Promise<Sessions> | null = null;
  #queue: Promise<unknown> = Promise.resolve(); // one read at a time

  constructor(modelDir: string) {
    this.#dir = modelDir;
  }

  start(): void {
    this.ready = false;
    this.error = null;
    this.#sessions = null;
    if (!meikiInstalled(this.#dir)) { this.error = 'MeikiOCR models are not downloaded yet (Settings > Text reader).'; return; }
    this.#sessions = this.#load();
    void this.#warm(this.#sessions);
  }

  stop(): void {
    this.ready = false;
    this.#sessions = null;
  }

  async #warm(sessions: Promise<Sessions>): Promise<void> {
    try {
      await warmUp(await sessions);
      this.ready = true;
      console.log('[ocr] MeikiOCR ready');
    } catch (e) {
      this.error = (e as Error).message;
      console.error(`[ocr] MeikiOCR: ${this.error}`);
    }
  }

  async #load(): Promise<Sessions> {
    const ort = await meikiRuntime();
    if (!ort) throw new Error('onnxruntime-node is not installed. Run "npm install" to add the optional MeikiOCR runtime.');
    // CPU only: DirectML runs but returns no detections for these models. A few threads, so a read doesn't starve a game.
    const options = { executionProviders: ['cpu'], graphOptimizationLevel: 'all', intraOpNumThreads: 4, logSeverityLevel: 3 };
    const [det, rec] = await Promise.all([
      ort.InferenceSession.create(path.join(this.#dir, MEIKI_FILES.detect), options),
      ort.InferenceSession.create(path.join(this.#dir, MEIKI_FILES.recognize), options),
    ]);
    return { ort, det, rec };
  }

  recognize(image: Buffer | string | Raster, signal?: AbortSignal): Promise<OcrResponse> {
    const run = this.#queue.then(() => this.#recognize(image, signal));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #recognize(image: Buffer | string | Raster, signal?: AbortSignal): Promise<OcrResponse> {
    const t0 = Date.now();
    if (!this.#sessions) return { error: this.error ?? 'MeikiOCR is not ready' };
    if (signal?.aborted) return { error: CANCELLED };
    try {
      const { ort, det, rec } = await this.#sessions;
      const img = isRaster(image) ? image : decodeImage(typeof image === 'string' ? Buffer.from(image, 'base64') : image);
      const e0 = Date.now();

      // The detector wants 960x544. A screen is stretched to fit (as it was trained); a very wide strip would be squashed
      // beyond recognition, so it is scaled uniformly, centred and padded with its own average colour instead.
      const input = new Float32Array(3 * DET_H * DET_W);
      const ratio = img.width / img.height / (DET_W / DET_H);
      let sx = DET_W / img.width, sy = DET_H / img.height, padX = 0, padY = 0;
      if (ratio > MAX_STRETCH || ratio < 1 / MAX_STRETCH) {
        sx = sy = Math.min(sx, sy);
        const dw = Math.max(1, Math.round(img.width * sx)), dh = Math.max(1, Math.round(img.height * sy));
        padX = Math.floor((DET_W - dw) / 2); padY = Math.floor((DET_H - dh) / 2);
        const total = img.width * img.height, stride = Math.max(1, Math.floor(total / 4000)), n = img.channels;
        let r = 0, g = 0, b = 0, count = 0;
        for (let p = 0; p < total; p += stride, count++) {
          const i = p * n;
          r += img.data[n === 1 ? i : i + 2] ?? 0; g += img.data[n === 1 ? i : i + 1] ?? 0; b += img.data[i] ?? 0;
        }
        const plane = DET_W * DET_H;
        input.fill(r / count / 255, 0, plane); input.fill(g / count / 255, plane, 2 * plane); input.fill(b / count / 255, 2 * plane, 3 * plane);
        resizeInto(input, DET_W, DET_H, img, 0, 0, img.width, img.height, dw, dh, padX, padY);
      } else {
        resizeInto(input, DET_W, DET_H, img, 0, 0, img.width, img.height, DET_W, DET_H);
      }
      const out = await infer(ort, det, input, DET_W, DET_H);
      const boxes = out[det.outputNames[1] ?? 'boxes']?.data ?? [];
      const scores = out[det.outputNames[2] ?? 'scores']?.data ?? [];
      const lines: LineBox[] = [];
      for (let i = 0; i < scores.length; i++) {
        if (Number(scores[i]) <= DET_THRESHOLD) continue;
        const x1 = Math.max(0, Math.floor((Number(boxes[i * 4]) - padX) / sx));
        const y1 = Math.max(0, Math.floor((Number(boxes[i * 4 + 1]) - padY) / sy));
        const x2 = Math.min(img.width, Math.ceil((Number(boxes[i * 4 + 2]) - padX) / sx));
        const y2 = Math.min(img.height, Math.ceil((Number(boxes[i * 4 + 3]) - padY) / sy));
        if (x2 - x1 > 2 && y2 - y1 > 2) lines.push({ x1, y1, x2, y2 });
      }
      lines.sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);

      // Every line's pieces go through the recognizer REC_BATCH at a time (much cheaper per line than one by one). A released
      // key stops the read between batches.
      const pieces = lines.flatMap((l, li) => planPieces(l, li));
      const found: Found[][] = lines.map(() => []);
      const size = 3 * REC_H * REC_W;
      for (let b = 0; b < pieces.length; b += REC_BATCH) {
        if (signal?.aborted) return { error: CANCELLED };
        const batch = pieces.slice(b, b + REC_BATCH);
        const input = new Float32Array(batch.length * size);
        batch.forEach((p, i) => {
          const l = lines[p.line] as LineBox;
          resizeInto(input, REC_W, REC_H, img, p.x1, l.y1, p.cw, l.y2 - l.y1, p.nw, p.nh, 0, 0, i * size);
        });
        const out = await infer(ort, rec, input, REC_W, REC_H, batch.length);
        const labels = out[rec.outputNames[0] ?? 'char_codes'];
        const boxes = out[rec.outputNames[1] ?? 'boxes']?.data ?? [];
        const scores = out[rec.outputNames[2] ?? 'scores']?.data ?? [];
        const per = labels?.dims[1] ?? 0; // characters the recognizer reports per image (48)
        batch.forEach((p, i) => {
          for (let k = 0; k < per; k++) {
            const j = i * per + k, conf = Number(scores[j]);
            if (!(conf >= REC_THRESHOLD)) continue;
            const a = (Math.min(Number(boxes[j * 4]), p.nw) / p.nw) * p.cw, z = (Math.min(Number(boxes[j * 4 + 2]), p.nw) / p.nw) * p.cw;
            found[p.line]?.push({ c: String.fromCodePoint(Number(labels?.data[j])), x1: p.x1 + a, x2: p.x1 + z, conf });
          }
        });
      }
      const result: OcrLine[] = [];
      lines.forEach((l, li) => {
        const chars = lineChars(l, found[li] ?? []);
        if (chars.length) result.push({ text: chars.map((c) => c.c).join(''), chars });
      });
      const engineMs = Date.now() - e0;
      const texts = result.map((l) => l.text);
      return {
        lines: texts, text: texts.join('\n'), boxes: result,
        width: img.width, height: img.height, ms: Date.now() - t0, engineMs,
      };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

}

/** One recognizer input: part of a detected line (`line` indexes the lines), and the size it is scaled to inside 960x32. */
interface Piece { line: number; x1: number; cw: number; nw: number; nh: number }

/** Cut a detected line into the pieces the recognizer reads: long lines in overlapping pieces of at most MAX_CHARS. */
function planPieces(l: LineBox, line: number): Piece[] {
  const w = l.x2 - l.x1, h = l.y2 - l.y1;
  const count = Math.max(1, Math.ceil(w / (h * MAX_CHARS)));
  const step = w / count, overlap = h * 0.5;
  const out: Piece[] = [];
  for (let k = 0; k < count; k++) {
    const x1 = Math.max(l.x1, Math.floor(l.x1 + k * step - (k ? overlap : 0)));
    const x2 = Math.min(l.x2, Math.ceil(l.x1 + (k + 1) * step + (k < count - 1 ? overlap : 0)));
    const cw = x2 - x1;
    if (cw < 2) continue;
    let nh = REC_H, nw = Math.round(cw * (REC_H / h));
    if (nw > REC_W) { nh = Math.round(nh * (REC_W / nw)); nw = REC_W; }
    out.push({ line, x1, cw, nw: Math.max(1, nw), nh: Math.max(1, Math.min(REC_H, nh)) });
  }
  return out;
}

/** A line's characters from what its pieces found, in line coordinates. */
function lineChars(l: LineBox, found: Found[]): OcrChar[] {
  // The same character can be read twice where two pieces overlap, or twice inside one piece: keep the most confident.
  found.sort((a, b) => b.conf - a.conf);
  const kept: Found[] = [];
  for (const c of found) {
    const width = c.x2 - c.x1 + 1e-6;
    if (!kept.some((k) => Math.max(0, Math.min(c.x2, k.x2) - Math.max(c.x1, k.x1)) / width > X_OVERLAP)) kept.push(c);
  }
  kept.sort((a, b) => a.x1 - b.x1);
  // Same shape as the Windows engine's boxes: one box per character, all with the line's top and height.
  const h = l.y2 - l.y1;
  return kept.filter((c) => c.c.trim()).map((c) => ({ c: c.c, x: Math.round(c.x1), y: l.y1, w: Math.max(1, Math.round(c.x2 - c.x1)), h }));
}
