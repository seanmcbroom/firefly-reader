// MeikiOCR (https://github.com/rtr46/meikiocr): a detector that finds text lines plus a recognizer that reads each line
// as a row of *detected characters*, trained on Japanese video game text. Runs on ONNX Runtime, on the CPU or (Settings) the GPU.
//
// Why it is here: Windows' built-in OCR misses large outlined dialogue on busy backgrounds. The recognizer also yields a
// box per character, which is exactly what the hover overlay needs.
//
// onnxruntime-node is loaded only when this engine starts (and the server still runs without it). The models (LGPL-3.0)
// ship with the repo and the packaged app, in models/meiki-desktop/: trained in the meikiocr lab
// (https://github.com/seanmcbroom/meikiocr) with rtr46's own as teachers. They can't be downloaded.
//
// A read: the detector finds the text lines on the whole image, then the recognizer reads every line, in pieces of at most
// MAX_CHARS characters and REC_BATCH pieces of about the same length per run (#readLines); each character comes with its box. The detector is a
// segmentation one (#detect) that reads the screen at up to SEG_MAX_SIDE with no limit on lines.
//
// Vertical text (Settings, off by default): a third model reads columns top to bottom. Only then is it loaded, a line taller
// than it is wide is read as a column (layoutLines), and columns side by side are put in reading order, right to left.
//
// The numbers are elsewhere: resample.ts scales pixels into the models' inputs, layout.ts turns the detector's map into lines,
// pieces and characters.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  DEFAULT_MAX_DIM,
  errorMessage,
  type OcrDevice,
  type OcrLine,
} from '../../shared/api.ts';
import { CANCELLED, type OcrEngine, type OcrResponse } from './engine.ts';
import { decodeImage, isRaster, type Raster } from './image.ts';
import {
  REC_H,
  REC_WIDTHS,
  VREC_HEIGHTS,
  VREC_W,
  layoutLines,
  lineChars,
  linesFromTextMap,
  mergeRowFragments,
  planBatches,
  planPieces,
  planVerticalPieces,
  segInputSize,
  type LineBox,
  type Piece,
  type ReadChar,
} from './layout.ts';
import { resizeAreaInto, resizeCubicInto, resizeInto } from './resample.ts';

/** The model files in the model folder: detector, recognizer, and the vertical recognizer with vertical text on. */
const modelFiles = (vertical: boolean): string[] => [
  'detect.onnx',
  'recognize.onnx',
  ...(vertical ? ['recognize-vertical.onnx'] : []),
];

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

const REC_THRESHOLD = 0.1; // the confidence to keep a character
// Line pieces per recognizer run. CPU: 36 ms for one alone, about 23 ms each in batches of 8 (larger batches gain little).
// GPU: batches of 32 read a 60-line page in ~410 ms instead of ~550 ms at 8, for ~90 MB more GPU memory (64: 1.3 GB, no faster).
const REC_BATCH: Record<OcrDevice, number> = { cpu: 8, gpu: 32 };
// What starting one more recognizer run costs, in pixels of input length (`planBatches`). A GPU run takes ~8 ms however small it
// is, as long as 4800 more pixels do (GTX 1070); on the CPU the padding saved is worth more.
const REC_RUN_COST: Record<OcrDevice, number> = { cpu: 0, gpu: 4800 };

// CPU: a few threads, so a read doesn't starve a game.
const CPU_OPTIONS = {
  executionProviders: ['cpu'],
  graphOptimizationLevel: 'all',
  intraOpNumThreads: 4,
  logSeverityLevel: 3,
};
// GPU: ONNX Runtime's WebGPU provider (Dawn on Direct3D 12; needs dxcompiler.dll beside onnxruntime.dll). On a GTX 1070, with
// rtr46's original models, it read three test screens exactly like the CPU: detection 58 ms instead of 115, a 60-line page
// 0.47 s instead of 1.2 s, 630–670 MB of GPU memory. Not DirectML: with those models it found no lines and misread characters,
// at every optimization level.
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
  /** The vertical recognizer, loaded only with vertical text on. */
  recV: OrtSession | null;
  device: OcrDevice;
}

class GpuStall extends Error {}

type Models = Pick<Sessions, 'det' | 'rec' | 'recV'>;

/** Load the models with these session options. If one fails, the others are released (on the GPU each holds hundreds of MB). */
async function createSessions(
  ort: OrtModule,
  dir: string,
  options: Record<string, unknown>,
  vertical: boolean,
): Promise<Models> {
  const loaded = await Promise.allSettled(
    modelFiles(vertical).map(f =>
      ort.InferenceSession.create(path.join(dir, f), options),
    ),
  );
  const failed = loaded.find(s => s.status === 'rejected');
  if (!failed) {
    const [det, rec, recV] = loaded.map(
      s => (s as PromiseFulfilledResult<OrtSession>).value,
    );
    return { det: det!, rec: rec!, recV: recV ?? null };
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

/** One read in progress: its lines, and the characters found on each so far. */
interface Read {
  s: Sessions;
  img: Raster;
  lines: LineBox[];
  found: ReadChar[][];
  signal: AbortSignal | undefined;
}

export class MeikiOcr implements OcrEngine {
  ready = false;
  error: string | null = 'Not started';
  maxDim = DEFAULT_MAX_DIM;
  onChange: (() => void) | null = null;
  /** Set to the GPU but running on the CPU: why. */
  gpuFallback: string | null = null;

  /** Where the models are: models/meiki-desktop/. */
  readonly #modelDir: string;
  #device: OcrDevice;
  #vertical: boolean;
  #sessions: Promise<Sessions> | null = null;
  #queue: Promise<unknown> = Promise.resolve(); // one read at a time; warm-up and releasing models queue here too
  /** The runtime failed to load: the next read tries again (start), instead of failing until a restart. */
  #retryLoad = false;
  /** The detector's input, kept between reads of the same size (it is all overwritten each time). */
  #detInput = new Float32Array(0);

  constructor(modelDir: string, device: OcrDevice = 'cpu', vertical = false) {
    this.#modelDir = modelDir;
    this.#device = device;
    this.#vertical = vertical;
  }

  get device(): OcrDevice {
    return this.#device;
  }
  get vertical(): boolean {
    return this.#vertical;
  }
  /** Are the models it needs there? (The vertical one only with vertical text on.) */
  get installed(): boolean {
    return modelFiles(this.#vertical).every(f =>
      fs.existsSync(path.join(this.#modelDir, f)),
    );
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

  start(): void {
    this.stop();
    this.gpuFallback = null;
    if (!this.installed)
      return this.#set(
        false,
        "MeikiOCR's models are missing from models/meiki-desktop/. Reinstall Firefly.",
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

  /**
   * The first inference is slow (one-time setup; shader compiles on the GPU, for each input size). Do it at load time, at the
   * sizes a 1080p screen and full recognizer batches of every length use, so the first read is as fast as the rest.
   */
  async #warm(sessions: Promise<Sessions>): Promise<void> {
    let s: Sessions | undefined;
    try {
      s = await sessions;
      const n = REC_BATCH[s.device];
      const [dw, dh] = segInputSize(1920, 1080);
      type Run = [OrtSession | null, number, number, number];
      const runs: Run[] = [
        [s.det, dw, dh, 1],
        ...REC_WIDTHS.map((w): Run => [s?.rec ?? null, w, REC_H, n]),
        ...VREC_HEIGHTS.map((h): Run => [s?.recV ?? null, VREC_W, h, n]),
      ];
      for (const [session, w, h, count] of runs)
        if (session)
          await this.#run(
            s,
            session,
            new Float32Array(count * 3 * w * h),
            w,
            h,
            count,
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
    const dir = this.#modelDir;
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
      const found = await this.#readLines(s, img, lines, signal);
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
   * The text lines on the image, in image pixels: the screen scaled to at most SEG_MAX_SIDE, or enlarged to SEG_MIN_SIDE
   * (`segInputSize`), the detector's text map turned into lines (`linesFromTextMap`), pieces of a line rejoined
   * (`mergeRowFragments`), top to bottom.
   */
  async #detect(s: Sessions, img: Raster): Promise<LineBox[]> {
    const [w, h] = segInputSize(img.width, img.height);
    if (this.#detInput.length !== 3 * w * h)
      this.#detInput = new Float32Array(3 * w * h);
    const input = this.#detInput;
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
    return mergeRowFragments(lines).sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
  }

  /**
   * The characters of every line (by line). Each line's pieces go through its recognizer with others of about their length,
   * REC_BATCH at a time (much cheaper per line than one by one): rows first, then columns. A released key (`signal`) stops the read between batches, and then this
   * answers null.
   */
  async #readLines(
    s: Sessions,
    img: Raster,
    lines: LineBox[],
    signal?: AbortSignal,
  ): Promise<ReadChar[][] | null> {
    const read: Read = { s, img, lines, found: lines.map(() => []), signal };
    const rows = lines.flatMap((l, li) =>
      l.vertical ? [] : planPieces(l, li),
    );
    const columns = lines.flatMap((l, li) =>
      l.vertical ? planVerticalPieces(l, li) : [],
    );
    if (!(await this.#readPieces(read, s.rec, rows, false))) return null;
    if (s.recV && !(await this.#readPieces(read, s.recV, columns, true)))
      return null;
    return read.found;
  }

  /** Run `pieces` through one recognizer in batches (`planBatches`), adding what it reads to `found`. False: stopped by `signal`. */
  async #readPieces(
    { s, img, lines, found, signal }: Read,
    session: OrtSession,
    pieces: Piece[],
    vertical: boolean,
  ): Promise<boolean> {
    const batches = planBatches(
      pieces,
      vertical ? VREC_HEIGHTS : REC_WIDTHS,
      REC_BATCH[s.device],
      vertical,
      REC_RUN_COST[s.device],
    );
    for (const { length, pieces: batch } of batches) {
      if (signal?.aborted) return false;
      const w = vertical ? VREC_W : length,
        h = vertical ? length : REC_H,
        size = 3 * h * w;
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
      const per = labels?.dims[1] ?? 0; // characters the recognizer reports per image (more for a longer input)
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
