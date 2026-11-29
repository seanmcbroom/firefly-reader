// Holds the available OCR engines and the one in use, so the engine can be switched from Settings without a restart.
// It looks like an engine itself, so the rest of the server just calls `ocr.recognize(...)`.
import fs from 'node:fs';
import path from 'node:path';
import {
  errorMessage,
  type MeikiStatus,
  type OcrDevice,
  type OcrEngineName,
  type OcrModels,
  type StatusResponse,
} from '../../shared/api.ts';
import { downloadFile } from '../download.ts';
import type { OcrEngine, OcrResponse } from './engine.ts';
import type { Raster } from './image.ts';
import { MEIKI_MODELS, meikiRuntimeInstalled, type MeikiOcr } from './meiki.ts';

/** How a download of the MeikiOCR models is going (the `ocr-models` event). */
type ModelDownload = Pick<MeikiStatus, 'downloading' | 'pct' | 'error'>;

export class OcrManager implements OcrEngine {
  readonly #windows: OcrEngine;
  readonly #meiki: MeikiOcr;
  #engine: OcrEngineName;
  #downloading = false;
  #pct = 0;
  #downloadError: string | undefined;
  /** Called when the engine changes, or the one in use becomes ready or fails. */
  onChange: (() => void) | null = null;

  constructor(windows: OcrEngine, meiki: MeikiOcr, initial: OcrEngineName) {
    this.#windows = windows;
    this.#meiki = meiki;
    this.#engine = initial;
    windows.onChange = () => {
      if (this.#engine === 'windows') this.onChange?.();
    };
    meiki.onChange = () => {
      if (this.#engine === 'meiki') this.onChange?.();
    };
  }

  get #current(): OcrEngine {
    return this.#engine === 'meiki' ? this.#meiki : this.#windows;
  }
  get engine(): OcrEngineName {
    return this.#engine;
  }
  get ready(): boolean {
    return this.#current.ready;
  }
  get error(): string | null {
    return this.#current.error;
  }
  get maxDim(): number {
    return this.#current.maxDim;
  }
  /** The text reader in use and its state, as /api/status and the `ocr` event give it. */
  status(): StatusResponse['ocr'] {
    return {
      ready: this.ready,
      error: this.error,
      maxDim: this.maxDim,
      engine: this.#engine,
    };
  }
  /** Where MeikiOCR is set to run, and (set to the GPU but on the CPU) why not on the GPU. */
  get device(): OcrDevice {
    return this.#meiki.device;
  }
  get gpuFallback(): string | null {
    return this.#meiki.gpuFallback;
  }
  /** Whether MeikiOCR also reads vertical text. */
  get vertical(): boolean {
    return this.#meiki.vertical;
  }
  /** MeikiOCR's model set. */
  get models(): OcrModels {
    return this.#meiki.models;
  }

  start(): void {
    this.#current.start();
  }
  stop(): void {
    this.#windows.stop();
    this.#meiki.stop();
  }
  recognize(
    image: Buffer | Raster,
    signal?: AbortSignal,
  ): Promise<OcrResponse> {
    return this.#current.recognize(image, signal);
  }

  /** Switch engine: stop the old one (frees its memory) and start the new one. */
  use(engine: OcrEngineName): void {
    if (engine === this.#engine) return;
    this.#current.stop();
    this.#engine = engine;
    this.#current.start();
    this.onChange?.();
  }

  /** Run MeikiOCR on the CPU or the GPU; when it is the engine in use, its models move now. */
  useDevice(device: OcrDevice): void {
    this.#meiki.setDevice(device, this.#engine === 'meiki');
  }

  /** Read vertical text with MeikiOCR, or not; when it is the engine in use, its vertical model loads or is freed now. */
  useVertical(vertical: boolean): void {
    this.#meiki.setVertical(vertical, this.#engine === 'meiki');
  }

  /** Switch MeikiOCR's model set; when it is the engine in use, the old set is freed and the new one loads now. */
  useModels(models: OcrModels): void {
    this.#meiki.setModels(models, this.#engine === 'meiki');
  }

  async meikiStatus(): Promise<MeikiStatus> {
    return {
      runtime: meikiRuntimeInstalled(),
      installed: this.#meiki.installed,
      ...this.#download(),
    };
  }

  /** How a model download is going. */
  #download(): ModelDownload {
    return {
      downloading: this.#downloading,
      pct: this.#pct,
      ...(this.#downloadError ? { error: this.#downloadError } : {}),
    };
  }

  /**
   * Download rtr46's MeikiOCR models (the games set) into models/meiki/, reporting percent done. Safe to call again after a
   * failure. The desktop set comes only with Firefly.
   */
  async downloadMeikiModels(
    onProgress: (p: ModelDownload) => void,
  ): Promise<void> {
    if (this.#downloading) return;
    this.#downloading = true;
    this.#pct = 0;
    this.#downloadError = undefined;
    const report = (): void => onProgress(this.#download());
    report();
    try {
      if (this.#meiki.models !== 'games')
        throw new Error(
          "The desktop models come with Firefly and can't be downloaded: reinstall Firefly, or set Models to Games.",
        );
      const dir = this.#meiki.modelDir;
      // Only the missing ones (a download is renamed into place only when complete, so a file that is there is whole).
      const models = Object.values(MEIKI_MODELS).filter(
        m => !fs.existsSync(path.join(dir, m.file)),
      );
      fs.mkdirSync(dir, { recursive: true });
      for (const [n, src] of models.entries()) {
        try {
          await downloadFile(src.url, path.join(dir, src.file), filePct => {
            const pct = Math.round((n * 100 + filePct) / models.length);
            if (pct !== this.#pct) {
              this.#pct = pct;
              report();
            }
          });
        } catch (e) {
          throw new Error(`${src.file}: ${errorMessage(e)}`);
        }
      }
      this.#pct = 100;
      if (this.#engine === 'meiki') this.#meiki.start(); // load them now
    } catch (e) {
      this.#downloadError = errorMessage(e);
    } finally {
      this.#downloading = false;
      report();
    }
  }
}
