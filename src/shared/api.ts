// Request/response shapes shared by the server and the web client.

export interface StatusResponse {
  ocr: { ready: boolean; error: string | null; maxDim: number; engine: OcrEngineName };
  dict: { loaded: boolean; titles: string[]; entries: number } & DictsResponse;
  describe: { available: boolean; model: string };
  overlay: { running: boolean };
  anki: { configured: boolean };
}

/** An installed dictionary. `id` is its zip file name inside dict/. */
export interface DictInfo { id: string; title: string; entries: number }
/** A dictionary whose cache is being built from a freshly added zip. */
export interface DictBuild { id: string; pct: number }
export interface DictsResponse { items: DictInfo[]; building: DictBuild[] }

/** Light, dark, or follow Windows. */
export type ThemeMode = 'auto' | 'light' | 'dark';

/** Free cursor for games that capture the mouse: only when the game hides it, always while reading, or never. */
export type FreeCursorMode = 'auto' | 'always' | 'off';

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

/** Pushed to the page over /api/events. */
export type ServerEvent =
  | { type: 'scene'; text: string }
  | { type: 'overlay'; running: boolean }
  | { type: 'anki'; configured: boolean }
  | { type: 'ocr-engine'; engine: OcrEngineName }
  | { type: 'ocr-models'; downloading: boolean; pct: number; error?: string }
  | { type: 'lookup'; item: LookupItem }
  /** One history entry removed, or all of them when `key` is absent. */
  | { type: 'lookups-removed'; key?: string }
  | ({ type: 'dict'; error?: string } & DictsResponse);

/** A word you have looked up, and how many times. `key` is term|reading; times are epoch ms. */
export interface LookupItem { key: string; term: string; reading: string; gloss: string; count: number; first: number; last: number }

/** Where cards go and what goes in them. `fields` maps each note field to a template such as "{expression}" or "{sentence}". */
export interface AnkiConfig {
  url: string;
  deck: string;
  model: string;
  fields: Record<string, string>;
  tags: string[];
  allowDuplicates: boolean;
}
export interface AnkiSettingsResponse { config: AnkiConfig; configured: boolean }
export interface AnkiStatusResponse { connected: boolean; version?: number; decks: string[]; models: string[]; error?: string }
/** One card to add: the looked-up entry, the sentence it appeared in (with where the match is) and a screenshot. */
export interface AnkiCardRequest {
  entry: Omit<DictEntry, 'seen'>;
  sentence?: string;
  start?: number;
  len?: number;
  /** base64 JPEG, no data: prefix */
  image?: string;
}

/** Largest image side a text reader accepts unless it says otherwise. */
export const DEFAULT_MAX_DIM = 10000;

/** The text readers: Windows' built-in OCR or MeikiOCR. */
export type OcrEngineName = 'windows' | 'meiki';

/** Whether MeikiOCR can run (ONNX Runtime present, models installed) and how a model download is going. */
export interface MeikiStatus { runtime: boolean; installed: boolean; downloading: boolean; pct: number; error?: string }

/** Which text reader is in use, and the state of the optional MeikiOCR engine. */
export interface OcrSettingsResponse {
  engine: OcrEngineName;
  ready: boolean;
  error: string | null;
  meiki: MeikiStatus;
}

/** Desktop mode settings: freeing the cursor in games that capture it, and the height of the strip that is read. */
export interface OverlaySettingsResponse { freeCursor: FreeCursorMode; readHeight: number }

/**
 * Start with Windows. `available` is false when Yomiberry runs from a source checkout (there is no Yomiberry.exe to start);
 * `enabled` is whether Windows starts it at sign-in.
 */
export interface StartupSettingsResponse { available: boolean; enabled: boolean }

/**
 * Where the Claude API key for scene descriptions comes from: saved in Settings, the ANTHROPIC_API_KEY environment variable,
 * or nowhere. `hint` is the key's last four characters (the key itself never leaves the server).
 */
export interface ApiKeyResponse { source: 'settings' | 'environment' | null; hint: string }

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
  /** Time inside the OCR worker (decode + recognize), when the worker reports it. */
  engineMs?: number;
}
export type OcrResponse = OcrResult | ErrorResponse;

export interface DictEntry {
  term: string;
  reading: string;
  glosses: string[];
  dict: string;
  /** Inflections undone to reach this entry from the text, outermost first (e.g. ["past", "polite"]). Absent when exact. */
  reasons?: string[];
  /** How many times this word has been looked up before (0/absent when never). */
  seen?: number;
  /**
   * Set when entries with the same headword and reading from several dictionaries were merged into this one: the glosses of
   * each dictionary, in order. `glosses` then holds all of them and `dict` the dictionary names joined.
   */
  sections?: DictSection[];
}

/** One dictionary's part of a merged entry. */
export interface DictSection { dict: string; glosses: string[] }

export interface LookupResponse {
  matched: string;
  length: number;
  entries: DictEntry[];
}

export interface DescribeRequest {
  /** base64, no data: prefix */
  image: string;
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

/** True when a response is an error rather than the result. */
export function isError(r: object): r is ErrorResponse {
  return 'error' in r && typeof r.error === 'string';
}
