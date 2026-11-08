// The interface every OCR engine implements (windows.ts, meiki.ts); OcrManager (manager.ts) switches between them.
import type { OcrResponse } from '../../shared/api.ts';

/** Largest image side an engine accepts unless it says otherwise. */
export const DEFAULT_MAX_DIM = 10000;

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
