// MeikiOCR (https://github.com/rtr46/meikiocr): a detector that finds text lines plus a recognizer that reads each line
// as a row of *detected characters*, trained on Japanese video game text. Runs on ONNX Runtime, on the CPU or (Settings) the GPU.
//
// Why it is here: Windows' built-in OCR misses large outlined dialogue on busy backgrounds. The recognizer also yields a
// box per character, which is exactly what the hover overlay needs.
//
// onnxruntime-node is loaded only when this engine starts (and the server still runs without it). The two models (LGPL-3.0)
// live in models/meiki/: the repo and the packaged app ship them, and OcrManager.downloadMeikiModels (manager.ts) fetches them
// from MEIKI_MODELS' addresses if they are missing.
//
// A read: the detector finds the text lines on the whole image (#detect), then the recognizer reads every line, in pieces of at
// most MAX_CHARS characters and REC_BATCH pieces per run (#readLines); each character comes with its box.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  DEFAULT_MAX_DIM,
  errorMessage,
  type OcrChar,
  type OcrDevice,
  type OcrLine,
} from '../../shared/api.ts';
import { CANCELLED, type OcrEngine, type OcrResponse } from './engine.ts';
import { decodeImage, isRaster, type Raster } from './image.ts';

const HF = 'https://huggingface.co/rtr46';
/** The two models: their file in models/meiki/, and where they are downloaded from when they are missing. */
export const MEIKI_MODELS = {
  detect: {
    file: 'detect.onnx',
    url: `${HF}/meiki.text.detect.v0/resolve/main/meiki.text.detect.v0.1.960x544.onnx`,
  },
  recognize: {
    file: 'recognize.onnx',
    url: `${HF}/meiki.txt.recognition.v0/resolve/main/meiki.text.rec.v0.960x32.onnx`,
  },
} as const;

// The slice of onnxruntime-node's API this file uses (typed locally: it is imported by name, at run time, only when needed).
interface OrtTensor {
  data: ArrayLike<number | bigint>;
  dims: readonly number[];
}
interface OrtSession {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
}
interface OrtModule {
  InferenceSession: {
    create(file: string, options: Record<string, unknown>): Promise<OrtSession>;
  };
  Tensor: new (
    type: string,
    data: Float32Array | BigInt64Array,
    dims: number[],
  ) => unknown;
}

const DET_W = 960,
  DET_H = 544,
  DET_THRESHOLD = 0.4; // detector input and the confidence to keep a text line
const REC_W = 960,
  REC_H = 32,
  REC_THRESHOLD = 0.1; // recognizer input and the confidence to keep a character
const X_OVERLAP = 0.3; // two characters overlapping more than this are one (the lower-confidence one is dropped)
const MAX_CHARS = 40; // the recognizer reads at most 48 characters; longer lines are read in pieces
const MAX_STRETCH = 1.15; // a screen whose shape is within this factor of the detector's is stretched; others are letterboxed
// Line pieces per recognizer run. CPU: 36 ms for one alone, about 23 ms each in batches of 8 (larger batches gain little).
// GPU: batches of 32 read a 60-line page in ~410 ms instead of ~550 ms at 8, for ~90 MB more GPU memory (64: 1.3 GB, no faster).
const REC_BATCH: Record<OcrDevice, number> = { cpu: 8, gpu: 32 };

// CPU: a few threads, so a read doesn't starve a game.
const CPU_OPTIONS = {
  executionProviders: ['cpu'],
  graphOptimizationLevel: 'all',
  intraOpNumThreads: 4,
  logSeverityLevel: 3,
};
// GPU: ONNX Runtime's WebGPU provider (Dawn on Direct3D 12; needs dxcompiler.dll beside onnxruntime.dll). On a GTX 1070 it read
// three test screens exactly like the CPU: detection 58 ms instead of 115, a 60-line page 0.47 s instead of 1.2 s, 630–670 MB of GPU
// memory. Not DirectML: with these models it finds no lines and misreads characters, at every optimization level.
const GPU_OPTIONS = {
  executionProviders: ['webgpu'],
  graphOptimizationLevel: 'all',
  logSeverityLevel: 3,
};
// A GPU run that takes longer than this is taken to be stuck (it can't be cancelled): MeikiOCR moves to the CPU. The first runs
// compile shaders (~3.5 s), so warm-up gets longer.
const GPU_STALL_MS = 15_000,
  GPU_WARM_STALL_MS = 60_000;

interface Sessions {
  ort: OrtModule;
  det: OrtSession;
  rec: OrtSession;
  device: OcrDevice;
}

class GpuStall extends Error {}

/** Load both models with these session options. If one fails, the other is released (on the GPU it holds hundreds of MB). */
async function createPair(
  ort: OrtModule,
  dir: string,
  options: Record<string, unknown>,
): Promise<{ det: OrtSession; rec: OrtSession }> {
  const [det, rec] = await Promise.allSettled([
    ort.InferenceSession.create(
      path.join(dir, MEIKI_MODELS.detect.file),
      options,
    ),
    ort.InferenceSession.create(
      path.join(dir, MEIKI_MODELS.recognize.file),
      options,
    ),
  ]);
  if (det.status === 'fulfilled' && rec.status === 'fulfilled')
    return { det: det.value, rec: rec.value };
  for (const s of [det, rec])
    if (s.status === 'fulfilled') void s.value.release().catch(() => undefined);
  throw (
    det.status === 'rejected'
      ? det.reason
      : (rec as PromiseRejectedResult).reason
  ) as Error;
}

async function release({ det, rec }: Sessions): Promise<void> {
  await Promise.allSettled([det.release(), rec.release()]);
}

/** ONNX Runtime's errors start with a source path and a failed check; keep the readable part. */
function shortError(e: unknown): string {
  const line =
    (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0] ?? '';
  const i = line.indexOf(' was false. ');
  return (i >= 0 ? line.slice(i + 12) : line).slice(0, 200);
}
interface LineBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Run a MeikiOCR model on `n` CHW float32 images of w x h (both models take the images plus their size; batches work). */
function infer(
  ort: OrtModule,
  session: OrtSession,
  image: Float32Array,
  w: number,
  h: number,
  n = 1,
): Promise<Record<string, OrtTensor>> {
  const sizes = new BigInt64Array(n * 2);
  for (let i = 0; i < n; i++) {
    sizes[i * 2] = BigInt(w);
    sizes[i * 2 + 1] = BigInt(h);
  }
  return session.run({
    [session.inputNames[0] ?? 'images']: new ort.Tensor('float32', image, [
      n,
      3,
      h,
      w,
    ]),
    [session.inputNames[1] ?? 'orig_target_sizes']: new ort.Tensor(
      'int64',
      sizes,
      [n, 2],
    ),
  });
}

const RUNTIME = 'onnxruntime-node';
const load = createRequire(import.meta.url);
let runtime: OrtModule | null = null;

/** Is onnxruntime-node there? (A checkout may lack it.) Found without loading it: it is big, and only MeikiOCR needs it. */
export function meikiRuntimeInstalled(): boolean {
  try {
    load.resolve(RUNTIME);
    return true;
  } catch {
    return false;
  }
}

/**
 * onnxruntime-node, loaded when MeikiOCR first starts. With require, not import(): Node keeps a failed import() of a CommonJS
 * package and answers every later one with the same error until a restart, while a failed require is tried afresh, so a
 * load that failed once (the native library could not be opened at that moment) can work on the next try. Throws an error
 * that says why, and logs the full one.
 */
function loadRuntime(): OrtModule {
  if (runtime) return runtime;
  try {
    runtime = load(RUNTIME) as OrtModule;
    return runtime;
  } catch (e) {
    console.error(`[ocr] MeikiOCR: could not load ${RUNTIME}:`, e);
    throw new Error(
      meikiRuntimeInstalled()
        ? `Could not load the MeikiOCR runtime: ${shortError(e)}`
        : 'The MeikiOCR runtime (onnxruntime-node) is missing. Reinstall Hotaru, or run "npm install" in a source checkout.',
      { cause: e },
    );
  }
}

/** A rectangle of the source image. */
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where a resample goes: an `outW` x `outH` image starting at `base` in `out` (one image of a batch), at `x`, `y` in it. */
interface Target {
  out: Float32Array;
  outW: number;
  outH: number;
  base?: number;
  x?: number;
  y?: number;
  /** The size the source rectangle is scaled to. */
  w: number;
  h: number;
}

/**
 * Bilinear resample of a source rectangle into a CHW float32 tensor (B, G, R planes, 0..1), the way OpenCV's INTER_LINEAR does.
 * A gray raster puts the same value in all three planes.
 */
function resizeInto(img: Raster, src: Rect, to: Target): void {
  const { width: sw, height: sh, data, channels: n } = img;
  const { x: rx, y: ry, w: rw, h: rh } = src;
  const { out, outW, outH, base = 0, x: ox = 0, y: oy = 0, w: dw, h: dh } = to;
  const plane = outW * outH;
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ry + ((y + 0.5) * rh) / dh - 0.5));
    const y0 = Math.floor(fy),
      y1 = Math.min(sh - 1, y0 + 1),
      wy = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(
        sw - 1,
        Math.max(0, rx + ((x + 0.5) * rw) / dw - 0.5),
      );
      const x0 = Math.floor(fx),
        x1 = Math.min(sw - 1, x0 + 1),
        wx = fx - x0;
      const i00 = (y0 * sw + x0) * n,
        i01 = (y0 * sw + x1) * n,
        i10 = (y1 * sw + x0) * n,
        i11 = (y1 * sw + x1) * n;
      const o = base + (y + oy) * outW + x + ox;
      if (n === 1) {
        const top = (data[i00] ?? 0) * (1 - wx) + (data[i01] ?? 0) * wx;
        const bottom = (data[i10] ?? 0) * (1 - wx) + (data[i11] ?? 0) * wx;
        out[o] =
          out[o + plane] =
          out[o + 2 * plane] =
            (top * (1 - wy) + bottom * wy) / 255;
        continue;
      }
      for (let c = 0; c < 3; c++) {
        const ch = 2 - c;
        const top =
          (data[i00 + ch] ?? 0) * (1 - wx) + (data[i01 + ch] ?? 0) * wx;
        const bottom =
          (data[i10 + ch] ?? 0) * (1 - wx) + (data[i11 + ch] ?? 0) * wx;
        out[o + c * plane] = (top * (1 - wy) + bottom * wy) / 255;
      }
    }
  }
}

/** A character the recognizer read, in image pixels along its line. */
interface ReadChar {
  c: string;
  x1: number;
  x2: number;
  conf: number;
}

export class MeikiOcr implements OcrEngine {
  ready = false;
  error: string | null = 'Not started';
  maxDim = DEFAULT_MAX_DIM;
  onChange: (() => void) | null = null;
  /** Set to the GPU but running on the CPU: why. */
  gpuFallback: string | null = null;

  readonly #dir: string;
  #device: OcrDevice;
  #sessions: Promise<Sessions> | null = null;
  #queue: Promise<unknown> = Promise.resolve(); // one read at a time; warm-up and releasing models queue here too
  /** The runtime failed to load: the next read tries again (start), instead of failing until a restart. */
  #retryLoad = false;

  constructor(modelDir: string, device: OcrDevice = 'cpu') {
    this.#dir = modelDir;
    this.#device = device;
  }

  get device(): OcrDevice {
    return this.#device;
  }
  /** models/meiki/ */
  get modelDir(): string {
    return this.#dir;
  }
  /** Are both models there? */
  get installed(): boolean {
    return Object.values(MEIKI_MODELS).every(m =>
      fs.existsSync(path.join(this.#dir, m.file)),
    );
  }

  /** Run on the CPU or the GPU from now on. `active` (MeikiOCR is the engine in use) moves the models there now. */
  setDevice(device: OcrDevice, active: boolean): void {
    if (device === this.#device) return;
    this.#device = device;
    if (active) this.start();
  }

  start(): void {
    this.stop();
    this.gpuFallback = null;
    if (!this.installed)
      return this.#set(
        false,
        'MeikiOCR models are not downloaded yet (Settings > Text reader).',
      );
    this.#set(false, null);
    this.#use(this.#load(this.#device));
  }

  /** Stop, and free the models (on the GPU, hundreds of MB) once the reads already queued on them are done. */
  stop(): void {
    this.#set(false, this.error);
    const old = this.#sessions;
    this.#sessions = null;
    if (old)
      this.#queue = this.#queue.then(() => old).then(release, () => undefined);
  }

  #use(sessions: Promise<Sessions>): void {
    this.#sessions = sessions;
    this.#queue = this.#queue.then(() => this.#warm(sessions)); // reads queued after it wait for it
  }

  /** The first inference is slow (one-time setup; shader compiles on the GPU). Do it at load time, so the first read is as fast as the rest. */
  async #warm(sessions: Promise<Sessions>): Promise<void> {
    let s: Sessions | undefined;
    try {
      s = await sessions;
      await this.#run(
        s,
        s.det,
        new Float32Array(3 * DET_H * DET_W),
        DET_W,
        DET_H,
        1,
        GPU_WARM_STALL_MS,
      );
      const n = REC_BATCH[s.device]; // a full batch: on the GPU each new batch size compiles its own shaders
      await this.#run(
        s,
        s.rec,
        new Float32Array(n * 3 * REC_H * REC_W),
        REC_W,
        REC_H,
        n,
        GPU_WARM_STALL_MS,
      );
      if (this.#sessions !== sessions) return; // replaced meanwhile
      this.#set(true, null);
      console.log(
        `[ocr] MeikiOCR ready (${s.device === 'gpu' ? 'GPU' : 'CPU'})`,
      );
    } catch (e) {
      if (this.#sessions !== sessions) return;
      if (s?.device === 'gpu') {
        this.#toCpu(
          e instanceof GpuStall ? 'the GPU stopped responding' : shortError(e),
        );
        return;
      }
      console.error(`[ocr] MeikiOCR: ${errorMessage(e)}`);
      this.#set(false, errorMessage(e));
    }
  }

  /** Load the models on `device`. A GPU that can't be used (no Direct3D 12 adapter, missing DLL) falls back to the CPU. */
  async #load(device: OcrDevice): Promise<Sessions> {
    this.#retryLoad = false;
    let ort: OrtModule;
    try {
      ort = loadRuntime();
    } catch (e) {
      this.#retryLoad = true;
      throw e;
    }
    if (device === 'gpu') {
      try {
        return {
          ort,
          device,
          ...(await createPair(ort, this.#dir, GPU_OPTIONS)),
        };
      } catch (e) {
        this.gpuFallback = shortError(e);
        console.error(
          `[ocr] MeikiOCR: no GPU, using the CPU: ${this.gpuFallback}`,
        );
      }
    }
    return {
      ort,
      device: 'cpu',
      ...(await createPair(ort, this.#dir, CPU_OPTIONS)),
    };
  }

  #set(ready: boolean, error: string | null): void {
    if (ready === this.ready && error === this.error) return;
    this.ready = ready;
    this.error = error;
    this.onChange?.();
  }

  /** The GPU failed after loading (warm-up error, or a run that never finished): say why and continue on the CPU. */
  #toCpu(reason: string): void {
    console.error(`[ocr] MeikiOCR: GPU failed, using the CPU: ${reason}`);
    this.gpuFallback = reason;
    this.#set(false, this.error);
    this.#use(this.#load('cpu')); // a stuck GPU run may still hold the old models, so they are not released
  }

  /** One inference. On the GPU a run that never finishes would hold every later read, so it is given up after `limit` ms. */
  #run(
    s: Sessions,
    session: OrtSession,
    image: Float32Array,
    w: number,
    h: number,
    n = 1,
    limit = GPU_STALL_MS,
  ): Promise<Record<string, OrtTensor>> {
    const run = infer(s.ort, session, image, w, h, n);
    if (s.device !== 'gpu') return run;
    let timer: NodeJS.Timeout | undefined;
    const stall = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new GpuStall()), limit);
    });
    return Promise.race([run, stall]).finally(() => clearTimeout(timer));
  }

  recognize(
    image: Buffer | Raster,
    signal?: AbortSignal,
  ): Promise<OcrResponse> {
    if (this.#retryLoad) this.start(); // the read waits for the new load (it queues after the warm-up)
    const run = this.#queue.then(() => this.#recognize(image, signal));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #recognize(
    image: Buffer | Raster,
    signal?: AbortSignal,
  ): Promise<OcrResponse> {
    const t0 = Date.now();
    const current = this.#sessions;
    if (!current) return { error: this.error ?? 'MeikiOCR is not ready' };
    if (signal?.aborted) return { error: CANCELLED };
    try {
      const s = await current;
      const img = isRaster(image) ? image : decodeImage(image);
      const e0 = Date.now();
      const lines = await this.#detect(s, img);
      const found = await this.#readLines(s, img, lines, signal);
      if (!found) return { error: CANCELLED };
      const result: OcrLine[] = [];
      lines.forEach((l, li) => {
        const chars = lineChars(l, found[li] ?? []);
        if (chars.length)
          result.push({ text: chars.map(c => c.c).join(''), chars });
      });
      const engineMs = Date.now() - e0;
      return {
        text: result.map(l => l.text).join('\n'),
        boxes: result,
        width: img.width,
        height: img.height,
        ms: Date.now() - t0,
        engineMs,
      };
    } catch (e) {
      if (e instanceof GpuStall && this.#sessions === current) {
        this.#toCpu('the GPU stopped responding');
        return {
          error:
            'The GPU stopped responding: MeikiOCR moved to the CPU. Read again.',
        };
      }
      return { error: errorMessage(e) };
    }
  }

  /**
   * The text lines on the image, top to bottom, in image pixels. The detector wants 960x544: a screen is stretched to fit (as it
   * was trained), but a very wide strip would be squashed beyond recognition, so it is scaled uniformly, centred and padded
   * with its own average colour instead.
   */
  async #detect(s: Sessions, img: Raster): Promise<LineBox[]> {
    const input = new Float32Array(3 * DET_H * DET_W);
    const ratio = img.width / img.height / (DET_W / DET_H);
    let sx = DET_W / img.width,
      sy = DET_H / img.height,
      dw = DET_W,
      dh = DET_H,
      padX = 0,
      padY = 0;
    if (ratio > MAX_STRETCH || ratio < 1 / MAX_STRETCH) {
      sx = sy = Math.min(sx, sy);
      dw = Math.max(1, Math.round(img.width * sx));
      dh = Math.max(1, Math.round(img.height * sy));
      padX = Math.floor((DET_W - dw) / 2);
      padY = Math.floor((DET_H - dh) / 2);
      const [r, g, b] = averageColour(img);
      const plane = DET_W * DET_H;
      input.fill(r, 0, plane);
      input.fill(g, plane, 2 * plane);
      input.fill(b, 2 * plane, 3 * plane);
    }
    resizeInto(
      img,
      { x: 0, y: 0, w: img.width, h: img.height },
      { out: input, outW: DET_W, outH: DET_H, x: padX, y: padY, w: dw, h: dh },
    );
    const { det } = s;
    const out = await this.#run(s, det, input, DET_W, DET_H);
    const boxes = out[det.outputNames[1] ?? 'boxes']?.data ?? [];
    const scores = out[det.outputNames[2] ?? 'scores']?.data ?? [];
    const lines: LineBox[] = [];
    for (let i = 0; i < scores.length; i++) {
      if (Number(scores[i]) <= DET_THRESHOLD) continue;
      const x1 = Math.max(0, Math.floor((Number(boxes[i * 4]) - padX) / sx));
      const y1 = Math.max(
        0,
        Math.floor((Number(boxes[i * 4 + 1]) - padY) / sy),
      );
      const x2 = Math.min(
        img.width,
        Math.ceil((Number(boxes[i * 4 + 2]) - padX) / sx),
      );
      const y2 = Math.min(
        img.height,
        Math.ceil((Number(boxes[i * 4 + 3]) - padY) / sy),
      );
      if (x2 - x1 > 2 && y2 - y1 > 2) lines.push({ x1, y1, x2, y2 });
    }
    return lines.sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
  }

  /**
   * The characters of every line (by line). Each line's pieces go through the recognizer REC_BATCH at a time (much cheaper per
   * line than one by one); a released key (`signal`) stops the read between batches, and then this answers null.
   */
  async #readLines(
    s: Sessions,
    img: Raster,
    lines: LineBox[],
    signal?: AbortSignal,
  ): Promise<ReadChar[][] | null> {
    const { rec, device } = s;
    const pieces = lines.flatMap((l, li) => planPieces(l, li));
    const found: ReadChar[][] = lines.map(() => []);
    const size = 3 * REC_H * REC_W,
      perRun = REC_BATCH[device];
    for (let b = 0; b < pieces.length; b += perRun) {
      if (signal?.aborted) return null;
      const batch = pieces.slice(b, b + perRun);
      const input = new Float32Array(batch.length * size);
      batch.forEach((p, i) => {
        const l = lines[p.line] as LineBox;
        resizeInto(
          img,
          { x: p.x1, y: l.y1, w: p.cw, h: l.y2 - l.y1 },
          {
            out: input,
            outW: REC_W,
            outH: REC_H,
            base: i * size,
            w: p.nw,
            h: p.nh,
          },
        );
      });
      const out = await this.#run(s, rec, input, REC_W, REC_H, batch.length);
      const labels = out[rec.outputNames[0] ?? 'char_codes'];
      const boxes = out[rec.outputNames[1] ?? 'boxes']?.data ?? [];
      const scores = out[rec.outputNames[2] ?? 'scores']?.data ?? [];
      const per = labels?.dims[1] ?? 0; // characters the recognizer reports per image (48)
      batch.forEach((p, i) => {
        for (let k = 0; k < per; k++) {
          const j = i * per + k,
            conf = Number(scores[j]);
          if (!(conf >= REC_THRESHOLD)) continue;
          const a = (Math.min(Number(boxes[j * 4]), p.nw) / p.nw) * p.cw,
            z = (Math.min(Number(boxes[j * 4 + 2]), p.nw) / p.nw) * p.cw;
          found[p.line]?.push({
            c: String.fromCodePoint(Number(labels?.data[j])),
            x1: p.x1 + a,
            x2: p.x1 + z,
            conf,
          });
        }
      });
    }
    return found;
  }
}

/** The image's average colour as R, G, B in 0..1, from about 4000 of its pixels. */
function averageColour(img: Raster): [number, number, number] {
  const total = img.width * img.height,
    stride = Math.max(1, Math.floor(total / 4000)),
    n = img.channels;
  let r = 0,
    g = 0,
    b = 0,
    count = 0;
  for (let p = 0; p < total; p += stride, count++) {
    const i = p * n;
    r += img.data[n === 1 ? i : i + 2] ?? 0;
    g += img.data[n === 1 ? i : i + 1] ?? 0;
    b += img.data[i] ?? 0;
  }
  return [r / count / 255, g / count / 255, b / count / 255];
}

/** One recognizer input: part of a detected line (`line` indexes the lines), and the size it is scaled to inside 960x32. */
interface Piece {
  line: number;
  x1: number;
  cw: number;
  nw: number;
  nh: number;
}

/** Cut a detected line into the pieces the recognizer reads: long lines in overlapping pieces of at most MAX_CHARS. */
function planPieces(l: LineBox, line: number): Piece[] {
  const w = l.x2 - l.x1,
    h = l.y2 - l.y1;
  const count = Math.max(1, Math.ceil(w / (h * MAX_CHARS)));
  const step = w / count,
    overlap = h * 0.5;
  const out: Piece[] = [];
  for (let k = 0; k < count; k++) {
    const x1 = Math.max(l.x1, Math.floor(l.x1 + k * step - (k ? overlap : 0)));
    const x2 = Math.min(
      l.x2,
      Math.ceil(l.x1 + (k + 1) * step + (k < count - 1 ? overlap : 0)),
    );
    const cw = x2 - x1;
    if (cw < 2) continue;
    let nh = REC_H,
      nw = Math.round(cw * (REC_H / h));
    if (nw > REC_W) {
      nh = Math.round(nh * (REC_W / nw));
      nw = REC_W;
    }
    out.push({
      line,
      x1,
      cw,
      nw: Math.max(1, nw),
      nh: Math.max(1, Math.min(REC_H, nh)),
    });
  }
  return out;
}

/** A line's characters from what its pieces found, in line coordinates. */
function lineChars(l: LineBox, found: ReadChar[]): OcrChar[] {
  // The same character can be read twice where two pieces overlap, or twice inside one piece: keep the most confident.
  found.sort((a, b) => b.conf - a.conf);
  const kept: ReadChar[] = [];
  for (const c of found) {
    const width = c.x2 - c.x1 + 1e-6;
    if (
      !kept.some(
        k =>
          Math.max(0, Math.min(c.x2, k.x2) - Math.max(c.x1, k.x1)) / width >
          X_OVERLAP,
      )
    )
      kept.push(c);
  }
  kept.sort((a, b) => a.x1 - b.x1);
  // Same shape as the Windows engine's boxes: one box per character, all with the line's top and height.
  const h = l.y2 - l.y1;
  return kept
    .filter(c => c.c.trim())
    .map(c => ({
      c: c.c,
      x: Math.round(c.x1),
      y: l.y1,
      w: Math.max(1, Math.round(c.x2 - c.x1)),
      h,
    }));
}
