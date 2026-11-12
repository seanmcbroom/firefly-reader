// The interface every OCR engine implements (windows.ts, meiki.ts); OcrManager (manager.ts) switches between them.
import type { OcrResponse } from '../../shared/api.ts';
import type { Raster } from './image.ts';

/** The error a read stopped through its AbortSignal answers with (not a failure: the key was released). */
export const CANCELLED = 'cancelled';

/** What the server needs from an OCR engine. Windows' built-in OCR and MeikiOCR both provide it. */
export interface OcrEngine {
  readonly name: string;
  ready: boolean;
  error: string | null;
  maxDim: number;
  start(): void;
  stop(): void;
  /**
   * `image` is the file bytes (a PNG from the page), the same bytes base64-encoded, or pixels already decoded (the Desktop helper's
   * grayscale frame). An engine that can stop part way (MeikiOCR, between batches) answers CANCELLED once `signal` aborts.
   */
  recognize(
    image: Buffer | string | Raster,
    signal?: AbortSignal,
  ): Promise<OcrResponse>;
}
