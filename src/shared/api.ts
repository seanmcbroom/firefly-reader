// Request/response shapes shared by the server and the web client.

export interface StatusResponse {
  ocr: { ready: boolean; error: string | null; maxDim: number };
  dict: { loaded: boolean; titles: string[]; entries: number };
  describe: { available: boolean; model: string };
  overlay: { running: boolean };
}

/** Key combos like "F8" or "Ctrl+Shift+F8": modifiers (Ctrl, Alt, Shift) first, then a KeyboardEvent.code name. */
export interface Hotkeys {
  ocr: string;
  describe: string;
  toggleOverlay: string;
  selectRegion: string;
  autoOcr: string;
}

export const DEFAULT_HOTKEYS: Hotkeys = {
  ocr: 'Alt+Q',
  describe: 'Alt+W',
  toggleOverlay: 'Alt+E',
  selectRegion: 'Alt+R',
  autoOcr: 'Alt+A',
};

/** Screen rectangle (physical pixels) the desktop overlay OCRs. */
export interface OverlayRegion { x: number; y: number; w: number; h: number }

/** Pushed to the page over /api/events. */
export type ServerEvent =
  | { type: 'ocr'; text: string; ms: number }
  | { type: 'scene'; text: string }
  | { type: 'overlay'; running: boolean };

export interface ErrorResponse {
  error: string;
}

/** One recognized character with its box in pixels of the submitted image. */
export interface OcrChar { c: string; x: number; y: number; w: number; h: number }
export interface OcrLine { text: string; chars: OcrChar[] }

export interface OcrResult {
  lines: string[];
  text: string;
  /** Per-character geometry, one entry per line (same order as `lines`). */
  boxes: OcrLine[];
  /** Size of the image that was OCR'd; `boxes` coordinates are in these pixels. */
  width: number;
  height: number;
  ms: number;
}
export type OcrResponse = OcrResult | ErrorResponse;

export interface DictEntry {
  term: string;
  reading: string;
  glosses: string[];
  dict: string;
}

export interface LookupResponse {
  matched: string;
  length: number;
  entries: DictEntry[];
}

export interface DescribeRequest {
  image: string; // base64, no data: prefix
  mediaType: 'image/jpeg' | 'image/png';
  context: string;
}

export interface DescribeResult {
  text: string;
  model: string;
  truncated: boolean;
  ms: number;
}
export type DescribeResponse = DescribeResult | ErrorResponse;

export function isError(r: object): r is ErrorResponse {
  return 'error' in r && typeof r.error === 'string';
}
