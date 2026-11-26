// The interface every OCR engine implements (windows.ts, meiki.ts); OcrManager (manager.ts) switches between them.
import type { ErrorResponse, OcrResult } from '../../shared/api.ts';
import type { Raster } from './image.ts';

/** The error a read stopped through its AbortSignal answers with (not a failure: the key was released). */
export const CANCELLED = 'cancelled';

/** What a read gives: the text and its boxes, or why not. */
export type OcrResponse = OcrResult | ErrorResponse;

/** What the server needs from an OCR engine. Windows' built-in OCR and MeikiOCR both provide it. */
export interface OcrEngine {
  ready: boolean;
  error: string | null;
  maxDim: number;
  /** Called when `ready` or `error` changes (the engine started, failed, or moved to the CPU). */
  onChange: (() => void) | null;
  start(): void;
  stop(): void;
  /**
   * `image` is a PNG file (from the page) or pixels already decoded (the Desktop helper's grayscale frame). An engine that can
   * stop part way (MeikiOCR, between batches) answers CANCELLED once `signal` aborts.
   */
  recognize(image: Buffer | Raster, signal?: AbortSignal): Promise<OcrResponse>;
}
