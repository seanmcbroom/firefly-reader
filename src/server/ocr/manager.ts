// Holds the available OCR engines and the one in use, so the engine can be switched from Settings without a restart.
// It looks like an engine itself, so the rest of the server just calls `ocr.recognize(...)`.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { MeikiStatus, OcrEngineName, OcrResponse } from '../../shared/api.ts';
import type { OcrEngine } from './engine.ts';
import { MEIKI_FILES, meikiInstalled, meikiRuntime, type MeikiOcr } from './meiki.ts';

const HF = 'https://huggingface.co/rtr46';
/** Where the two models (LGPL-3.0) come from when models/meiki/ lacks them. */
const MODEL_SOURCES = [
  { file: MEIKI_FILES.detect, url: `${HF}/meiki.text.detect.v0/resolve/main/meiki.text.detect.v0.1.960x544.onnx` },
  { file: MEIKI_FILES.recognize, url: `${HF}/meiki.txt.recognition.v0/resolve/main/meiki.text.rec.v0.960x32.onnx` },
];

export class OcrManager implements OcrEngine {
  readonly #windows: OcrEngine;
  readonly #meiki: MeikiOcr;
  readonly #modelDir: string;
  #engine: OcrEngineName;
  #downloading = false;
  #pct = 0;
  #downloadError: string | undefined;

  constructor(windows: OcrEngine, meiki: MeikiOcr, modelDir: string, initial: OcrEngineName) {
    this.#windows = windows;
    this.#meiki = meiki;
    this.#modelDir = modelDir;
    this.#engine = initial;
  }

  get #current(): OcrEngine { return this.#engine === 'meiki' ? this.#meiki : this.#windows; }
  get name(): string { return this.#engine; }
  get engine(): OcrEngineName { return this.#engine; }
  get ready(): boolean { return this.#current.ready; }
  get error(): string | null { return this.#current.error; }
  get maxDim(): number { return this.#current.maxDim; }

  start(): void { this.#current.start(); }
  stop(): void { this.#windows.stop(); this.#meiki.stop(); }
  recognize(image: Buffer | string): Promise<OcrResponse> { return this.#current.recognize(image); }

  /** Switch engine: stop the old one (frees its memory) and start the new one. */
  use(engine: OcrEngineName): void {
    if (engine === this.#engine) return;
    this.#current.stop();
    this.#engine = engine;
    this.#current.start();
  }

  async meikiStatus(): Promise<MeikiStatus> {
    return {
      runtime: (await meikiRuntime()) !== null, installed: meikiInstalled(this.#modelDir),
      downloading: this.#downloading, pct: this.#pct, ...(this.#downloadError ? { error: this.#downloadError } : {}),
    };
  }

  /** Download the MeikiOCR models into models/meiki/, reporting percent done. Safe to call again after a failure. */
  async downloadMeikiModels(onChange: () => void): Promise<void> {
    if (this.#downloading) return;
    this.#downloading = true; this.#pct = 0; this.#downloadError = undefined;
    onChange();
    try {
      fs.mkdirSync(this.#modelDir, { recursive: true });
      for (const [n, src] of MODEL_SOURCES.entries()) {
        const res = await fetch(src.url, { redirect: 'follow' });
        if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${src.file}`);
        const total = Number(res.headers.get('content-length')) || 0;
        const part = path.join(this.#modelDir, `${src.file}.part`);
        const report = (got: number): void => {
          const pct = Math.round(((n + (total ? got / total : 0)) / MODEL_SOURCES.length) * 100);
          if (pct !== this.#pct) { this.#pct = pct; onChange(); }
        };
        await pipeline(Readable.fromWeb(res.body), async function* (chunks: AsyncIterable<Buffer>) {
          let got = 0;
          for await (const chunk of chunks) { got += chunk.length; report(got); yield chunk; }
        }, fs.createWriteStream(part));
        fs.renameSync(part, path.join(this.#modelDir, src.file));
      }
      this.#pct = 100;
      if (this.#engine === 'meiki') this.#meiki.start(); // load them now
    } catch (e) {
      this.#downloadError = (e as Error).message;
    } finally {
      this.#downloading = false;
      onChange();
    }
  }
}
