// MeikiOCR (https://github.com/rtr46/meikiocr): a detector that finds text lines plus a recognizer that reads each line
// as a row of *detected characters*, trained on Japanese video game text. Runs on ONNX Runtime, on the CPU or (Settings) the GPU.
//
// Why it is here: Windows' built-in OCR misses large outlined dialogue on busy backgrounds. The recognizer also yields a
// box per character, which is exactly what the hover overlay needs.
//
// onnxruntime-node is loaded only when this engine starts (and the server still runs without it). Two model sets (LGPL-3.0)
// ship with the repo and the packaged app, and Settings picks one (`ocrModels`); only that one is loaded:
// - games: rtr46's own, in models/meiki/, the best on game fonts. OcrManager.downloadMeikiModels (manager.ts) fetches them
//   from MEIKI_MODELS' addresses if files are missing.
// - desktop: smaller ones trained in the meikiocr lab (https://github.com/seanmcbroom/meikiocr) with rtr46's as teachers, in
//   models/meiki-desktop/: better on desktop pages and small text, and faster, but weaker on some game fonts.
//
// A read: the detector finds the text lines on the whole image, then the recognizer reads every line, in pieces of at most
// MAX_CHARS characters and REC_BATCH pieces per run (#readLines); each character comes with its box. rtr46's detector
// (#detect) reads the screen at 960x544 and returns at most 64 lines. The lab's detect.onnx has a single output: a
// segmentation detector (#detectSeg) that reads the screen at up to SEG_MAX_SIDE with no limit on lines.
//
// Vertical text (Settings, off by default): a third model reads columns top to bottom. Only then is it loaded, a line taller
// than it is wide is read as a column (layoutLines), and columns side by side are put in reading order, right to left.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  DEFAULT_MAX_DIM,
  errorMessage,
  type OcrChar,
  type OcrDevice,
  type OcrLine,
  type OcrModels,
} from '../../shared/api.ts';
import { CANCELLED, type OcrEngine, type OcrResponse } from './engine.ts';
import { decodeImage, isRaster, type Raster } from './image.ts';

const HF = 'https://huggingface.co/rtr46';
/** The models' files (the same in both sets' folders), and where rtr46's are downloaded from when one is missing. */
export const MEIKI_MODELS = {
  detect: {
    file: 'detect.onnx',
    url: `${HF}/meiki.text.detect.v0/resolve/main/meiki.text.detect.v0.1.960x544.onnx`,
  },
  recognize: {
    file: 'recognize.onnx',
    url: `${HF}/meiki.txt.recognition.v0/resolve/main/meiki.text.rec.v0.960x32.onnx`,
  },
  /** Needed only with vertical text on. */
  recognizeVertical: {
    file: 'recognize-vertical.onnx',
    url: `${HF}/meiki.txt.recognition.v0/resolve/main/meiki.text.rec.v0.vertical.32x480.onnx`,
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
// The vertical recognizer: a column scaled to 32 wide, up to 480 high; it reports at most 24 characters. It reads short inputs
// much better than full ones, so a column taller than 320 is read in segments of 320 overlapping by 64, all in the scaled size
// (meikiocr benchmark, synth-v2: vertical CER 0.387 -> 0.327 against segments of 420 from 480).
const VREC_W = 32,
  VREC_H = 480,
  VREC_SEGMENT = 320,
  VREC_OVERLAP = 64;
const X_OVERLAP = 0.3; // two characters overlapping more than this are one (the lower-confidence one is dropped)
const MAX_CHARS = 40; // the recognizer reads at most 48 characters; longer lines are read in pieces
// A detected line mostly (this fraction of its area) inside a larger one about as thick (within this factor) is the same line
// found twice; a much thicker one is a bad box spanning several lines, so the line inside it stays
const DUPLICATE_INSIDE = 0.8,
  DUPLICATE_THICKNESS = 1.5;
const MAX_STRETCH = 1.15; // a screen whose shape is within this factor of the detector's is stretched; others are letterboxed
// A segmentation detector (a detect.onnx with one output, a map of text "kernels": each line shrunk by SEG_SHRINK of its
// thickness per side; trained in the meikiocr lab) reads the screen scaled to at most SEG_MAX_SIDE (a screen smaller than
// SEG_MIN_SIDE is enlarged to it, so a small window's 8 px text is read at ~14 px; sides multiples of 32). Its lines are the
// connected regions of the map above SEG_BIN, split where several rows touch (SEG_SPLIT), whose mean is at least SEG_THRESHOLD,
// grown back by the shrink, then pieces of one line rejoined (SEG_MERGE_*). It has no limit on lines, and small text on a large
// screen stays readable. Lab, 15 hand-labelled game screenshots: line error rate 0.496 -> 0.247 with the split, the rejoin and
// SEG_THRESHOLD 0.7 rather than 0.5 (20-40% fewer false lines on game art and UI at the same F1 on the validation sets).
const SEG_MAX_SIDE = 1600,
  SEG_MIN_SIDE = 960,
  SEG_SHRINK = 0.2,
  SEG_BIN = 0.3,
  SEG_THRESHOLD = 0.7,
  SEG_MIN_AREA = 2,
  // a region is cut at a row (column) whose summed probability is under this share of the fullest row on each side of it
  SEG_SPLIT = 0.65,
  // two pieces of a row (column) are one line when they share this share of the thinner one's height and lie at most
  // SEG_MERGE_GAP of the thicker one's height apart
  SEG_MERGE_OVERLAP = 0.6,
  SEG_MERGE_GAP = 0.5;
// With a segmentation detector, a column is read from a slightly narrower strip further left (x1 and x2 move by these
// fractions of its width), where the shipped vertical recognizer reads best (lab, synth-v2: vertical CER 0.42 -> 0.27).
// A vertical model trained in the lab reads segmentation boxes as they are; it comes with recognize-vertical.json,
// {"segCrop": [0, 0]}, which replaces these fractions (readSegCrop).
const VREC_SEG_CROP: readonly [number, number] = [-0.07, -0.17];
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
  /** det is a segmentation detector (one output, a text map) instead of the original 960x544 box detector. */
  segDet: boolean;
  /** How a segmentation detector's columns are cropped for the vertical recognizer (VREC_SEG_CROP, or readSegCrop's). */
  vrecSegCrop: readonly [number, number];
  rec: OrtSession;
  /** The vertical recognizer, loaded only with vertical text on. */
  recV: OrtSession | null;
  device: OcrDevice;
}

class GpuStall extends Error {}

type Models = Pick<Sessions, 'det' | 'segDet' | 'vrecSegCrop' | 'rec' | 'recV'>;

/** The vertical model's own column crop from recognize-vertical.json beside it ({"segCrop": [x1, x2]}), else VREC_SEG_CROP. */
function readSegCrop(dir: string): readonly [number, number] {
  try {
    const crop: unknown = (
      JSON.parse(
        fs.readFileSync(path.join(dir, 'recognize-vertical.json'), 'utf8'),
      ) as { segCrop?: unknown }
    ).segCrop;
    if (
      Array.isArray(crop) &&
      crop.length === 2 &&
      crop.every(v => typeof v === 'number' && Number.isFinite(v))
    )
      return [crop[0] as number, crop[1] as number];
  } catch {
    // no file (the shipped model) or not JSON: the default
  }
  return VREC_SEG_CROP;
}

/** Load the models with these session options. If one fails, the others are released (on the GPU each holds hundreds of MB). */
async function createSessions(
  ort: OrtModule,
  dir: string,
  options: Record<string, unknown>,
  vertical: boolean,
): Promise<Models> {
  const files = [
    MEIKI_MODELS.detect.file,
    MEIKI_MODELS.recognize.file,
    ...(vertical ? [MEIKI_MODELS.recognizeVertical.file] : []),
  ];
  const loaded = await Promise.allSettled(
    files.map(f => ort.InferenceSession.create(path.join(dir, f), options)),
  );
  const failed = loaded.find(s => s.status === 'rejected');
  if (!failed) {
    const [det, rec, recV] = loaded.map(
      s => (s as PromiseFulfilledResult<OrtSession>).value,
    );
    return {
      det: det!,
      segDet: det!.outputNames.length === 1,
      vrecSegCrop: readSegCrop(dir),
      rec: rec!,
      recV: recV ?? null,
    };
  }
  for (const s of loaded)
    if (s.status === 'fulfilled') void s.value.release().catch(() => undefined);
  throw failed.reason as Error;
}

async function release({ det, rec, recV }: Sessions): Promise<void> {
  await Promise.allSettled([det.release(), rec.release(), recV?.release()]);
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
  /** Read as a column, top to bottom (only with vertical text on). */
  vertical?: boolean;
}

/**
 * Run a MeikiOCR model on `n` CHW float32 images of w x h (batches work). The original models also take the images' size; a
 * segmentation detector takes only the images.
 */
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
  const images = new ort.Tensor('float32', image, [n, 3, h, w]);
  if (session.inputNames.length === 1)
    return session.run({ [session.inputNames[0] ?? 'images']: images });
  return session.run({
    [session.inputNames[0] ?? 'images']: images,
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
        : 'The MeikiOCR runtime (onnxruntime-node) is missing. Reinstall Firefly, or run "npm install" in a source checkout.',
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

/** OpenCV's bicubic kernel (A = -0.75): the weights of the samples at floor(f) - 1 .. floor(f) + 2, where t = f - floor(f). */
function cubicWeights(t: number): [number, number, number, number] {
  const A = -0.75,
    u = t + 1,
    v = 1 - t;
  const w0 = ((A * u - 5 * A) * u + 8 * A) * u - 4 * A;
  const w1 = ((A + 2) * t - (A + 3)) * t * t + 1;
  const w2 = ((A + 2) * v - (A + 3)) * v * v + 1;
  return [w0, w1, w2, 1 - w0 - w1 - w2];
}

/**
 * Bicubic resample of a source rectangle into a CHW float32 tensor, like OpenCV's INTER_CUBIC on the cropped rectangle (its
 * edges repeat, and values are rounded to 0..255 as an 8-bit image's are). Used to enlarge recognizer pieces: small text keeps
 * sharper strokes than with bilinear (meikiocr benchmark, synth-v2: line CER 0.191 -> 0.183, small text 0.270 -> 0.257).
 */
function resizeCubicInto(img: Raster, src: Rect, to: Target): void {
  const { width: sw, data, channels: n } = img;
  const { x: rx, y: ry, w: rw, h: rh } = src;
  const { out, outW, outH, base = 0, x: ox = 0, y: oy = 0, w: dw, h: dh } = to;
  const plane = outW * outH,
    nc = n === 1 ? 1 : 3;
  // The 4 source indices (inside the rectangle) and weights of each output column or row.
  const taps = (size: number, r: number): [Int32Array, Float64Array] => {
    const idx = new Int32Array(size * 4),
      wt = new Float64Array(size * 4);
    for (let d = 0; d < size; d++) {
      const f = ((d + 0.5) * r) / size - 0.5,
        i = Math.floor(f),
        w = cubicWeights(f - i);
      for (let k = 0; k < 4; k++) {
        idx[d * 4 + k] = Math.min(r - 1, Math.max(0, i - 1 + k));
        wt[d * 4 + k] = w[k] ?? 0;
      }
    }
    return [idx, wt];
  };
  const [xi, xw] = taps(dw, rw),
    [yi, yw] = taps(dh, rh);
  // Pass 1: each source row of the rectangle resampled across (B, G, R; an enlarged piece has few source rows).
  const mid = new Float64Array(rh * dw * nc);
  for (let y = 0; y < rh; y++) {
    const row = (ry + y) * sw + rx;
    for (let x = 0; x < dw; x++) {
      const t = x * 4;
      const p0 = (row + (xi[t] ?? 0)) * n,
        p1 = (row + (xi[t + 1] ?? 0)) * n,
        p2 = (row + (xi[t + 2] ?? 0)) * n,
        p3 = (row + (xi[t + 3] ?? 0)) * n;
      const w0 = xw[t] ?? 0,
        w1 = xw[t + 1] ?? 0,
        w2 = xw[t + 2] ?? 0,
        w3 = xw[t + 3] ?? 0;
      for (let c = 0; c < nc; c++) {
        const ch = n === 1 ? 0 : 2 - c;
        mid[(y * dw + x) * nc + c] =
          (data[p0 + ch] ?? 0) * w0 +
          (data[p1 + ch] ?? 0) * w1 +
          (data[p2 + ch] ?? 0) * w2 +
          (data[p3 + ch] ?? 0) * w3;
      }
    }
  }
  // Pass 2: down, rounded to 0..255 as an 8-bit image is.
  for (let y = 0; y < dh; y++) {
    const t = y * 4;
    const r0 = (yi[t] ?? 0) * dw,
      r1 = (yi[t + 1] ?? 0) * dw,
      r2 = (yi[t + 2] ?? 0) * dw,
      r3 = (yi[t + 3] ?? 0) * dw;
    const w0 = yw[t] ?? 0,
      w1 = yw[t + 1] ?? 0,
      w2 = yw[t + 2] ?? 0,
      w3 = yw[t + 3] ?? 0;
    for (let x = 0; x < dw; x++) {
      const o = base + (y + oy) * outW + x + ox;
      for (let c = 0; c < nc; c++) {
        const v =
          (mid[(r0 + x) * nc + c] ?? 0) * w0 +
          (mid[(r1 + x) * nc + c] ?? 0) * w1 +
          (mid[(r2 + x) * nc + c] ?? 0) * w2 +
          (mid[(r3 + x) * nc + c] ?? 0) * w3;
        const q = Math.min(255, Math.max(0, Math.round(v))) / 255;
        if (nc === 1) out[o] = out[o + plane] = out[o + 2 * plane] = q;
        else out[o + c * plane] = q;
      }
    }
  }
}

/**
 * Area-average downscale of a source rectangle into a CHW float32 tensor, like OpenCV's INTER_AREA: each output pixel is the
 * mean of the source pixels it covers (partly covered ones by their share). For the segmentation detector's input, where
 * bilinear would alias the thin strokes of small text.
 */
function resizeAreaInto(img: Raster, src: Rect, to: Target): void {
  const { width: sw, data, channels: n } = img;
  const { x: rx, y: ry, w: rw, h: rh } = src;
  const { out, outW, outH, base = 0, x: ox = 0, y: oy = 0, w: dw, h: dh } = to;
  const plane = outW * outH,
    nc = n === 1 ? 1 : 3;
  // the source cells each output column or row covers, and their shares
  const spans = (size: number, r: number): [number, number][][] =>
    Array.from({ length: size }, (_, d) => {
      const a = (d * r) / size,
        b = ((d + 1) * r) / size,
        cells: [number, number][] = [];
      for (let k = Math.floor(a); k < Math.min(r, Math.ceil(b)); k++)
        cells.push([k, (Math.min(b, k + 1) - Math.max(a, k)) / (b - a)]);
      return cells;
    });
  const xs = spans(dw, rw),
    ys = spans(dh, rh);
  const row = new Float64Array(dw * nc);
  for (let y = 0; y < dh; y++) {
    row.fill(0);
    for (const [sy, wy] of ys[y] ?? []) {
      const line = (ry + sy) * sw + rx;
      for (let x = 0; x < dw; x++)
        for (const [sx, wx] of xs[x] ?? []) {
          const p = (line + sx) * n,
            w = wx * wy;
          for (let c = 0; c < nc; c++)
            row[x * nc + c] =
              (row[x * nc + c] ?? 0) +
              (data[p + (n === 1 ? 0 : 2 - c)] ?? 0) * w;
        }
    }
    for (let x = 0; x < dw; x++) {
      const o = base + (y + oy) * outW + x + ox;
      for (let c = 0; c < nc; c++) {
        const q = (row[x * nc + c] ?? 0) / 255;
        if (nc === 1) out[o] = out[o + plane] = out[o + 2 * plane] = q;
        else out[o + c * plane] = q;
      }
    }
  }
}

/** A character the recognizer read: where it starts and ends along its line (x, or y in a column), in image pixels. */
interface ReadChar {
  c: string;
  from: number;
  to: number;
  conf: number;
}

export class MeikiOcr implements OcrEngine {
  ready = false;
  error: string | null = 'Not started';
  maxDim = DEFAULT_MAX_DIM;
  onChange: (() => void) | null = null;
  /** Set to the GPU but running on the CPU: why. */
  gpuFallback: string | null = null;

  readonly #dirs: Readonly<Record<OcrModels, string>>;
  #device: OcrDevice;
  #vertical: boolean;
  #models: OcrModels;
  #sessions: Promise<Sessions> | null = null;
  #queue: Promise<unknown> = Promise.resolve(); // one read at a time; warm-up and releasing models queue here too
  /** The runtime failed to load: the next read tries again (start), instead of failing until a restart. */
  #retryLoad = false;

  /** `modelDirs`: where each model set lives (models/meiki/, models/meiki-desktop/); `models` is the one to load. */
  constructor(
    modelDirs: Readonly<Record<OcrModels, string>>,
    device: OcrDevice = 'cpu',
    vertical = false,
    models: OcrModels = 'desktop',
  ) {
    this.#dirs = modelDirs;
    this.#device = device;
    this.#vertical = vertical;
    this.#models = models;
  }

  get device(): OcrDevice {
    return this.#device;
  }
  get vertical(): boolean {
    return this.#vertical;
  }
  get models(): OcrModels {
    return this.#models;
  }
  /** The chosen model set's folder: models/meiki/ or models/meiki-desktop/. */
  get modelDir(): string {
    return this.#dirs[this.#models];
  }
  /** Are the models it needs there? (The vertical one only with vertical text on.) */
  get installed(): boolean {
    const needed = [
      MEIKI_MODELS.detect,
      MEIKI_MODELS.recognize,
      ...(this.#vertical ? [MEIKI_MODELS.recognizeVertical] : []),
    ];
    return needed.every(m => fs.existsSync(path.join(this.modelDir, m.file)));
  }

  /** Run on the CPU or the GPU from now on. `active` (MeikiOCR is the engine in use) moves the models there now. */
  setDevice(device: OcrDevice, active: boolean): void {
    if (device === this.#device) return;
    this.#device = device;
    if (active) this.start();
  }

  /** Read vertical text from now on, or not. `active` (MeikiOCR is the engine in use) loads or frees its model now. */
  setVertical(vertical: boolean, active: boolean): void {
    if (vertical === this.#vertical) return;
    this.#vertical = vertical;
    if (active) this.start();
  }

  /** Use the other model set from now on. `active` (MeikiOCR is the engine in use) frees the old set and loads it now. */
  setModels(models: OcrModels, active: boolean): void {
    if (models === this.#models) return;
    this.#models = models;
    if (active) this.start();
  }

  start(): void {
    this.stop();
    this.gpuFallback = null;
    if (!this.installed)
      return this.#set(
        false,
        this.#models === 'games'
          ? 'MeikiOCR models are not downloaded yet (Settings > Text reader).'
          : "MeikiOCR's desktop models are missing from models/meiki-desktop/. Reinstall Firefly, or set Models to Games.",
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
      if (s.recV)
        await this.#run(
          s,
          s.recV,
          new Float32Array(n * 3 * VREC_H * VREC_W),
          VREC_W,
          VREC_H,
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
    const vertical = this.#vertical;
    const dir = this.modelDir;
    if (device === 'gpu') {
      try {
        return {
          ort,
          device,
          ...(await createSessions(ort, dir, GPU_OPTIONS, vertical)),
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
      ...(await createSessions(ort, dir, CPU_OPTIONS, vertical)),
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
      const detected = await this.#detect(s, img);
      const lines = s.recV ? layoutLines(detected) : detected;
      // a segmentation detector's columns are read where the vertical recognizer reads best (VREC_SEG_CROP)
      const crop = s.vrecSegCrop;
      const reading =
        s.segDet && (crop[0] || crop[1])
          ? lines.map(l => (l.vertical ? vrecCropBox(l, crop) : l))
          : lines;
      const found = await this.#readLines(s, img, reading, signal);
      if (!found) return { error: CANCELLED };
      const result: OcrLine[] = [];
      lines.forEach((l, li) => {
        const chars = lineChars(l, found[li] ?? []);
        if (chars.length)
          result.push({
            text: chars.map(c => c.c).join(''),
            chars,
            ...(l.vertical ? { vertical: true } : {}),
          });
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
    if (s.segDet) return this.#detectSeg(s, img);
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
    const lines: ScoredLine[] = [];
    for (let i = 0; i < scores.length; i++) {
      const conf = Number(scores[i]);
      if (conf <= DET_THRESHOLD) continue;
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
      if (x2 - x1 > 2 && y2 - y1 > 2) lines.push({ x1, y1, x2, y2, conf });
    }
    return dropDuplicateLines(lines).sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
  }

  /**
   * The text lines found by a segmentation detector: the screen scaled to at most SEG_MAX_SIDE, or enlarged to SEG_MIN_SIDE
   * (`segInputSize`), its text map turned into lines (`linesFromTextMap`), pieces of a line rejoined (`mergeRowFragments`),
   * duplicates dropped, top to bottom.
   */
  async #detectSeg(s: Sessions, img: Raster): Promise<LineBox[]> {
    const [w, h] = segInputSize(img.width, img.height);
    const input = new Float32Array(3 * w * h);
    const full = { x: 0, y: 0, w: img.width, h: img.height };
    const target = { out: input, outW: w, outH: h, w, h };
    if (w < img.width) resizeAreaInto(img, full, target);
    else resizeInto(img, full, target);
    const out = await this.#run(s, s.det, input, w, h);
    const map = out[s.det.outputNames[0] ?? 'prob'];
    if (!map) return [];
    const [mh, mw] = map.dims.slice(-2) as [number, number];
    const lines = linesFromTextMap(
      map.data,
      mw,
      mh,
      img.width / mw,
      img.height / mh,
      img.width,
      img.height,
    );
    return dropDuplicateLines(mergeRowFragments(lines)).sort(
      (a, b) => a.y1 - b.y1 || a.x1 - b.x1,
    );
  }

  /**
   * The characters of every line (by line). Each line's pieces go through its recognizer REC_BATCH at a time (much cheaper per
   * line than one by one): rows first, then columns. A released key (`signal`) stops the read between batches, and then this
   * answers null.
   */
  async #readLines(
    s: Sessions,
    img: Raster,
    lines: LineBox[],
    signal?: AbortSignal,
  ): Promise<ReadChar[][] | null> {
    const found: ReadChar[][] = lines.map(() => []);
    const rows = lines.flatMap((l, li) =>
      l.vertical ? [] : planPieces(l, li),
    );
    const columns = lines.flatMap((l, li) =>
      l.vertical ? planVerticalPieces(l, li) : [],
    );
    const read = (
      session: OrtSession,
      w: number,
      h: number,
      pieces: Piece[],
      vertical: boolean,
    ): Promise<boolean> =>
      this.#readPieces(
        s,
        session,
        w,
        h,
        img,
        lines,
        pieces,
        vertical,
        found,
        signal,
      );
    if (!(await read(s.rec, REC_W, REC_H, rows, false))) return null;
    if (s.recV && !(await read(s.recV, VREC_W, VREC_H, columns, true)))
      return null;
    return found;
  }

  /** Run `pieces` through one recognizer (w x h input) in batches, adding what it reads to `found`. False: stopped by `signal`. */
  async #readPieces(
    s: Sessions,
    session: OrtSession,
    w: number,
    h: number,
    img: Raster,
    lines: LineBox[],
    pieces: Piece[],
    vertical: boolean,
    found: ReadChar[][],
    signal?: AbortSignal,
  ): Promise<boolean> {
    const size = 3 * h * w,
      perRun = REC_BATCH[s.device];
    for (let b = 0; b < pieces.length; b += perRun) {
      if (signal?.aborted) return false;
      const batch = pieces.slice(b, b + perRun);
      const input = new Float32Array(batch.length * size);
      batch.forEach((p, i) => {
        const l = lines[p.line] as LineBox;
        const src = vertical
          ? { x: l.x1, y: p.from, w: l.x2 - l.x1, h: p.len }
          : { x: p.from, y: l.y1, w: p.len, h: l.y2 - l.y1 };
        // enlarged (small text): bicubic; shrunk: bilinear
        (p.nh > src.h ? resizeCubicInto : resizeInto)(img, src, {
          out: input,
          outW: w,
          outH: h,
          base: i * size,
          w: p.nw,
          h: p.nh,
        });
      });
      const out = await this.#run(s, session, input, w, h, batch.length);
      const labels = out[session.outputNames[0] ?? 'char_codes'];
      const boxes = out[session.outputNames[1] ?? 'boxes']?.data ?? [];
      const scores = out[session.outputNames[2] ?? 'scores']?.data ?? [];
      const per = labels?.dims[1] ?? 0; // characters the recognizer reports per image (48 across, 24 down)
      batch.forEach((p, i) => {
        for (let k = 0; k < per; k++) {
          const j = i * per + k,
            conf = Number(scores[j]);
          if (!(conf >= REC_THRESHOLD)) continue;
          let a: number, z: number;
          if (vertical) {
            // Along y; a character starting in the padding below the column is not there.
            const top = Number(boxes[j * 4 + 1]);
            if (top >= p.nh) continue;
            a = (top / p.nh) * p.len;
            z = (Math.min(Number(boxes[j * 4 + 3]), p.nh) / p.nh) * p.len;
            if (z <= a) continue;
          } else {
            a = (Math.min(Number(boxes[j * 4]), p.nw) / p.nw) * p.len;
            z = (Math.min(Number(boxes[j * 4 + 2]), p.nw) / p.nw) * p.len;
          }
          found[p.line]?.push({
            c: String.fromCodePoint(Number(labels?.data[j])),
            from: p.from + a,
            to: p.from + z,
            conf,
          });
        }
      });
    }
    return true;
  }
}

/**
 * The segmentation detector's input size for a w x h image: scaled to at most SEG_MAX_SIDE, or enlarged to SEG_MIN_SIDE when its
 * long side is shorter (lab, real screenshots: desktop line error rate 0.356 -> 0.288), sides rounded to multiples of 32.
 */
export function segInputSize(w: number, h: number): [number, number] {
  const long = Math.max(w, h),
    s =
      long < SEG_MIN_SIDE
        ? SEG_MIN_SIDE / long
        : Math.min(1, SEG_MAX_SIDE / long);
  return [
    Math.max(32, Math.round((w * s) / 32) * 32),
    Math.max(32, Math.round((h * s) / 32) * 32),
  ];
}

/**
 * Text lines from a segmentation detector's map (`mw` x `mh` probabilities, row by row). Cells above SEG_BIN form 4-connected
 * regions. A region of at least SEG_MIN_AREA cells whose mean is at least SEG_THRESHOLD is cut into its rows or columns where
 * they touch (`splitBands`); each piece that again passes both is a line's kernel, grown back on every side by its thickness x
 * SEG_SHRINK / (1 - 2 x SEG_SHRINK), then scaled to image pixels (`sx`, `sy` per cell) and clamped.
 */
export function linesFromTextMap(
  map: ArrayLike<number | bigint>,
  mw: number,
  mh: number,
  sx: number,
  sy: number,
  width: number,
  height: number,
): ScoredLine[] {
  const label = new Int32Array(mw * mh),
    stack = new Int32Array(mw * mh);
  const on = (i: number): boolean => Number(map[i]) > SEG_BIN;
  const lines: ScoredLine[] = [];
  let k = 0;
  for (let start = 0; start < mw * mh; start++) {
    if (label[start] || !on(start)) continue;
    k++;
    let top = 0,
      area = 0,
      sum = 0,
      x1 = mw,
      y1 = mh,
      x2 = 0,
      y2 = 0;
    stack[top++] = start;
    label[start] = k;
    while (top) {
      const i = stack[--top] ?? 0,
        x = i % mw,
        y = (i - x) / mw;
      area++;
      sum += Number(map[i]);
      x1 = Math.min(x1, x);
      x2 = Math.max(x2, x);
      y1 = Math.min(y1, y);
      y2 = Math.max(y2, y);
      const next = [
        x > 0 ? i - 1 : -1,
        x < mw - 1 ? i + 1 : -1,
        y > 0 ? i - mw : -1,
        y < mh - 1 ? i + mw : -1,
      ];
      for (const j of next)
        if (j >= 0 && !label[j] && on(j)) {
          label[j] = k;
          stack[top++] = j;
        }
    }
    if (area < SEG_MIN_AREA || sum / area < SEG_THRESHOLD) continue;
    const w = x2 + 1 - x1,
      h = y2 + 1 - y1;
    const pieces: [number, number, number, number][] =
      Math.min(w, h) > 2
        ? splitBands(map, label, k, mw, x1, y1, w, h)
        : [[0, h, 0, w]];
    for (const [r0, r1, c0, c1] of pieces) {
      let cells = 0,
        psum = 0;
      for (let r = r0; r < r1; r++)
        for (let c = c0; c < c1; c++) {
          const i = (y1 + r) * mw + x1 + c;
          if (label[i] !== k) continue;
          cells++;
          psum += Number(map[i]);
        }
      if (cells < SEG_MIN_AREA || psum / cells < SEG_THRESHOLD) continue;
      // cell k covers [k, k + 1)
      const d =
        (Math.min(c1 - c0, r1 - r0) * SEG_SHRINK) / (1 - 2 * SEG_SHRINK);
      const line = {
        x1: Math.max(0, Math.floor((x1 + c0 - d) * sx)),
        y1: Math.max(0, Math.floor((y1 + r0 - d) * sy)),
        x2: Math.min(width, Math.ceil((x1 + c1 + d) * sx)),
        y2: Math.min(height, Math.ceil((y1 + r1 + d) * sy)),
        conf: psum / cells,
      };
      if (line.x2 > line.x1 && line.y2 > line.y1) lines.push(line);
    }
  }
  return lines;
}

/**
 * Region `k` of the map (its `w` x `h` bounding box at `x0`, `y0`; `label` gives each cell's region) cut into the rows of a block
 * whose lines touch: across its rows if it is at least as wide as tall, else across its columns. A row (column) is a gap when
 * its summed probability is under SEG_SPLIT of the fullest one on each side of it. Bands under a third of the thickest one's
 * thickness are edge noise and dropped. Answers [r0, r1, c0, c1] boxes in the region's cells (the whole region if uncut).
 */
function splitBands(
  map: ArrayLike<number | bigint>,
  label: Int32Array,
  k: number,
  mw: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
): [number, number, number, number][] {
  const across = w >= h,
    n = across ? h : w;
  const profile = new Float64Array(n);
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const i = (y0 + r) * mw + x0 + c;
      const p = across ? r : c;
      if (label[i] === k) profile[p] = (profile[p] ?? 0) + Number(map[i]);
    }
  const left = new Float64Array(n),
    right = new Float64Array(n);
  for (let i = 0; i < n; i++)
    left[i] = Math.max(i > 0 ? (left[i - 1] ?? 0) : 0, profile[i] ?? 0);
  for (let i = n - 1; i >= 0; i--)
    right[i] = Math.max(i < n - 1 ? (right[i + 1] ?? 0) : 0, profile[i] ?? 0);
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const p = profile[i] ?? 0;
    const full =
      i < n &&
      (i === 0 || i === n - 1
        ? p > 0
        : p >= SEG_SPLIT * Math.min(left[i - 1] ?? 0, right[i + 1] ?? 0));
    if (full && start < 0) start = i;
    else if (!full && start >= 0) {
      runs.push([start, i]);
      start = -1;
    }
  }
  if (runs.length < 2) return [[0, h, 0, w]];
  const thickest = Math.max(...runs.map(([a, b]) => b - a));
  const out: [number, number, number, number][] = [];
  for (const [a, b] of runs) {
    if (3 * (b - a) < thickest) continue;
    // the band's extent along the other axis
    let lo = Infinity,
      hi = -1;
    for (let r = across ? a : 0; r < (across ? b : h); r++)
      for (let c = across ? 0 : a; c < (across ? w : b); c++)
        if (label[(y0 + r) * mw + x0 + c] === k) {
          const o = across ? c : r;
          lo = Math.min(lo, o);
          hi = Math.max(hi, o);
        }
    if (hi >= 0) out.push(across ? [a, b, lo, hi + 1] : [lo, hi + 1, a, b]);
  }
  return out;
}

/**
 * The lines with the pieces of one line joined back: faint or dithered glyphs leave holes in the map. Two rows (w >= h) that
 * share at least SEG_MERGE_OVERLAP of the thinner one's height and lie at most SEG_MERGE_GAP of the thicker one's height apart
 * become one line, and two columns likewise along their length; the joined line's confidence is the area-weighted mean.
 */
export function mergeRowFragments(lines: ScoredLine[]): ScoredLine[] {
  const out = lines.map(l => ({ ...l }));
  for (let merged = true; merged;) {
    merged = false;
    search: for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i],
          b = out[j];
        if (!a || !b) continue;
        const va = a.y2 - a.y1 > a.x2 - a.x1,
          vb = b.y2 - b.y1 > b.x2 - b.x1;
        if (va !== vb) continue;
        // along the reading axis (x for rows, y for columns) and across it
        const [a0, a1, b0, b1, ac0, ac1, bc0, bc1] = va
          ? [a.y1, a.y2, b.y1, b.y2, a.x1, a.x2, b.x1, b.x2]
          : [a.x1, a.x2, b.x1, b.x2, a.y1, a.y2, b.y1, b.y2];
        const thickA = ac1 - ac0,
          thickB = bc1 - bc0,
          shared = Math.min(ac1, bc1) - Math.max(ac0, bc0),
          space = Math.max(a0, b0) - Math.min(a1, b1);
        if (
          shared < SEG_MERGE_OVERLAP * Math.min(thickA, thickB) ||
          space > SEG_MERGE_GAP * Math.max(thickA, thickB)
        )
          continue;
        const areaA = (a.x2 - a.x1) * (a.y2 - a.y1),
          areaB = (b.x2 - b.x1) * (b.y2 - b.y1);
        out[i] = {
          x1: Math.min(a.x1, b.x1),
          y1: Math.min(a.y1, b.y1),
          x2: Math.max(a.x2, b.x2),
          y2: Math.max(a.y2, b.y2),
          conf: (a.conf * areaA + b.conf * areaB) / Math.max(1, areaA + areaB),
        };
        out.splice(j, 1);
        merged = true;
        break search;
      }
  }
  return out;
}

/** The strip of a segmentation detector's column that the vertical recognizer reads (x1, x2 moved by crop x width). */
export function vrecCropBox(
  l: LineBox,
  crop: readonly [number, number] = VREC_SEG_CROP,
): LineBox {
  const w = l.x2 - l.x1,
    x1 = Math.max(0, Math.round(l.x1 + crop[0] * w)),
    x2 = Math.round(l.x2 + crop[1] * w);
  return x2 > x1 ? { ...l, x1, x2 } : l;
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

/**
 * One recognizer input: part of a detected line (`line` indexes the lines), `len` pixels from `from` along it (x, or y in a
 * column), and the size it is scaled to inside the recognizer's input (960x32, or 32x480 for a column).
 */
interface Piece {
  line: number;
  from: number;
  len: number;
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
      from: x1,
      len: cw,
      nw: Math.max(1, nw),
      nh: Math.max(1, Math.min(REC_H, nh)),
    });
  }
  return out;
}

/**
 * Cut a column into the pieces the vertical recognizer reads: scaled to 32 wide, whole if it is then at most VREC_SEGMENT high, else in
 * segments of VREC_SEGMENT overlapping by VREC_OVERLAP (in the scaled size), the last one ending at the column's bottom.
 */
export function planVerticalPieces(l: LineBox, line: number): Piece[] {
  const w = l.x2 - l.x1,
    h = l.y2 - l.y1,
    scale = VREC_W / w;
  if (h * scale <= VREC_SEGMENT)
    return [
      {
        line,
        from: l.y1,
        len: h,
        nw: VREC_W,
        nh: Math.max(1, Math.min(VREC_H, Math.round(h * scale))),
      },
    ];
  const segment = VREC_SEGMENT / scale,
    stride = (VREC_SEGMENT - VREC_OVERLAP) / scale;
  const starts: number[] = [];
  for (let y = l.y1; y + segment < l.y2; y += stride) starts.push(y);
  const last = l.y2 - segment;
  if (!starts.length || last > (starts.at(-1) ?? 0) + 1) starts.push(last);
  const out: Piece[] = [];
  for (const start of starts) {
    const y1 = Math.round(start),
      y2 = Math.min(l.y2, Math.round(start + segment));
    if (y2 - y1 < 2) continue;
    out.push({
      line,
      from: y1,
      len: y2 - y1,
      nw: VREC_W,
      nh: Math.max(1, Math.min(VREC_SEGMENT, Math.round((y2 - y1) * scale))),
    });
  }
  return out;
}

type ScoredLine = LineBox & { conf: number };

/**
 * The detected lines without the ones found twice: the detector sometimes returns a line again, as a near copy or as a piece of
 * it. Largest (then most confident) first, a line mostly inside one already kept and about as thick is dropped.
 */
export function dropDuplicateLines(lines: ScoredLine[]): LineBox[] {
  const area = (l: LineBox): number =>
    Math.max(0, l.x2 - l.x1) * Math.max(0, l.y2 - l.y1);
  const thickness = (l: LineBox): number =>
    Math.max(1, Math.min(l.x2 - l.x1, l.y2 - l.y1));
  const kept: LineBox[] = [];
  for (const l of [...lines].sort(
    (a, b) => area(b) - area(a) || b.conf - a.conf,
  )) {
    const inside = (k: LineBox): boolean => {
      const w = Math.min(l.x2, k.x2) - Math.max(l.x1, k.x1),
        h = Math.min(l.y2, k.y2) - Math.max(l.y1, k.y1);
      return (
        w > 0 &&
        h > 0 &&
        (w * h) / area(l) > DUPLICATE_INSIDE &&
        thickness(k) < DUPLICATE_THICKNESS * thickness(l)
      );
    };
    if (!kept.some(inside))
      kept.push({ x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 });
  }
  return kept;
}

/** A box this close to square (1 or 2 characters) could be a row or a column: its neighbours decide. */
const NEAR_SQUARE = 1.5;

/**
 * The detected lines as rows and columns, in reading order (with vertical text on). A line taller than it is wide is a column;
 * a nearly square one takes the shape of the closest clearly shaped line of about the same text size, or is a row.
 */
export function layoutLines(lines: LineBox[]): LineBox[] {
  const shape = lines.map(l => {
    const w = l.x2 - l.x1,
      h = l.y2 - l.y1;
    return Math.max(w, h) / Math.max(1, Math.min(w, h)) < NEAR_SQUARE
      ? null
      : h > w;
  });
  const size = (l: LineBox): number => Math.min(l.x2 - l.x1, l.y2 - l.y1);
  const gap = (a: LineBox, b: LineBox): number =>
    Math.hypot(
      Math.max(0, a.x1 - b.x2, b.x1 - a.x2),
      Math.max(0, a.y1 - b.y2, b.y1 - a.y2),
    );
  const laid = lines.map((l, i): LineBox => {
    let vertical = shape[i];
    if (vertical === null || vertical === undefined) {
      vertical = false;
      let best = Infinity;
      lines.forEach((o, j) => {
        const s = shape[j];
        if (s === null || s === undefined) return;
        const ratio = size(o) / Math.max(1, size(l));
        const d = gap(l, o);
        if (ratio > 1 / 1.5 && ratio < 1.5 && d < 3 * size(l) && d < best) {
          best = d;
          vertical = s;
        }
      });
    }
    return { ...l, vertical };
  });
  return orderLines(laid);
}

/**
 * Reading order: rows top to bottom (then left to right, as without vertical text); columns side by side (overlapping in y, at
 * most 1.5 column widths apart) form a block read right to left, placed by its top-left corner among the rows.
 */
export function orderLines(lines: LineBox[]): LineBox[] {
  const cols = lines.filter(l => l.vertical);
  const block = cols.map((_, i) => i);
  const find = (i: number): number =>
    block[i] === i ? i : (block[i] = find(block[i] ?? i));
  cols.forEach((a, i) =>
    cols.forEach((b, j) => {
      if (j <= i) return;
      const width = Math.max(a.x2 - a.x1, b.x2 - b.x1);
      const xGap = Math.max(0, a.x1 - b.x2, b.x1 - a.x2);
      const yOverlap = Math.min(a.y2, b.y2) > Math.max(a.y1, b.y1);
      if (yOverlap && xGap < 1.5 * width) block[find(i)] = find(j);
    }),
  );
  const groups = new Map<number, LineBox[]>();
  cols.forEach((c, i) => {
    const k = find(i);
    groups.set(k, [...(groups.get(k) ?? []), c]);
  });
  const units = [
    ...lines.filter(l => !l.vertical).map(l => [l]),
    ...[...groups.values()].map(g => g.sort((a, b) => b.x2 - a.x2)),
  ];
  const top = (u: LineBox[]): number => Math.min(...u.map(l => l.y1));
  const left = (u: LineBox[]): number => Math.min(...u.map(l => l.x1));
  return units.sort((a, b) => top(a) - top(b) || left(a) - left(b)).flat();
}

/** A line's characters from what its pieces found, in image coordinates. */
function lineChars(l: LineBox, found: ReadChar[]): OcrChar[] {
  // The same character can be read twice where two pieces overlap, or twice inside one piece: keep the most confident.
  found.sort((a, b) => b.conf - a.conf);
  const kept: ReadChar[] = [];
  for (const c of found) {
    const width = c.to - c.from + 1e-6;
    if (
      !kept.some(
        k =>
          Math.max(0, Math.min(c.to, k.to) - Math.max(c.from, k.from)) / width >
          X_OVERLAP,
      )
    )
      kept.push(c);
  }
  kept.sort((a, b) => a.from - b.from);
  // Same shape as the Windows engine's boxes: one box per character, all with the line's top and height (a column's left and
  // width).
  const h = l.y2 - l.y1,
    w = l.x2 - l.x1;
  return kept
    .filter(c => c.c.trim())
    .map(c =>
      l.vertical
        ? {
            c: c.c,
            x: l.x1,
            y: Math.round(c.from),
            w,
            h: Math.max(1, Math.round(c.to - c.from)),
          }
        : {
            c: c.c,
            x: Math.round(c.from),
            y: l.y1,
            w: Math.max(1, Math.round(c.to - c.from)),
            h,
          },
    );
}
