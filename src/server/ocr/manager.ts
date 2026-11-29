// Holds the available OCR engines and the one in use, so the engine can be switched from Settings without a restart.
// It looks like an engine itself, so the rest of the server just calls `ocr.recognize(...)`.
import type {
  MeikiStatus,
  OcrDevice,
  OcrEngineName,
  StatusResponse,
} from '../../shared/api.ts';
import type { OcrEngine, OcrResponse } from './engine.ts';
import type { Raster } from './image.ts';
import { meikiRuntimeInstalled, type MeikiOcr } from './meiki.ts';

export class OcrManager implements OcrEngine {
  readonly #windows: OcrEngine;
  readonly #meiki: MeikiOcr;
  #engine: OcrEngineName;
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

  /** Can MeikiOCR run: its runtime and its models are there. */
  meikiStatus(): MeikiStatus {
    return {
      runtime: meikiRuntimeInstalled(),
      installed: this.#meiki.installed,
    };
  }
}
