// What the server and the page say to each other: the request and response of every route (each section names its routes),
// the server-sent events, and the constants both sides need (themes, hotkeys, the settings' allowed values and defaults).
// Response types never include ErrorResponse: a failed request answers { error } with a 4xx/5xx status instead.
import type { FuriganaSegment } from './furigana.ts';

// ---- errors ----

export interface ErrorResponse {
  error: string;
}

/** True when a response is an error rather than the result. */
export function isError(r: object): r is ErrorResponse {
  return 'error' in r && typeof r.error === 'string';
}

/** The message of anything thrown. */
export const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** The answer to a request that starts work in the background (202); its progress arrives as events. */
export type Accepted = Record<string, never>;

// ---- the app: GET /api/status, /api/about, /api/events, /api/hotkeys, POST /api/theme, /api/startup ----

export interface StatusResponse {
  ocr: {
    ready: boolean;
    error: string | null;
    maxDim: number;
    engine: OcrEngineName;
  };
  dict: { loaded: boolean; titles: string[] } & DictsResponse;
  anki: { configured: boolean };
}

/** The Credits sheet: the app's version (from package.json). */
export interface AboutResponse {
  version: string;
}

/** GET /api/update: the latest release on GitHub, looked up when asked. POST /api/update downloads and installs it. */
export interface UpdateResponse {
  /** The latest release's version. */
  latest: string;
  /** Whether it is another version than this one. */
  available: boolean;
  /** Whether Firefly can install it itself: only the installed app can (not the portable one or a source checkout). */
  canInstall: boolean;
  /** The release's page. */
  url: string;
}

/** How an update is going: downloading, handed to its installer (which restarts Firefly), or failed. */
export type UpdateProgress =
  | { stage: 'download'; pct: number }
  | { stage: 'install' }
  | { stage: 'failed'; error: string };

/**
 * The themes, in the order the theme button steps through them: Auto (Light or Dark, following Windows), Light, Cocoa, Dark,
 * Hanami. index.html's pre-paint script and the native palettes (Theme.cs) list them too.
 */
export const THEME_MODES = [
  'auto',
  'light',
  'cocoa',
  'dark',
  'hanami',
] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export interface ThemeRequest {
  theme: ThemeMode;
}

/**
 * Key combos like "Alt+Q" or "Ctrl+Shift+F8": modifiers (Ctrl, Alt, Shift) first, then the key's KeyboardEvent.code with "Key"
 * and "Digit" dropped (Q, 1, F8, Backquote). The overlay helper turns them into virtual-key codes (Program.ParseCombo). Or a
 * mouse side button on its own (Mouse4, Mouse5); or, for `hold` in Desktop mode, a controller's (Pad and its number, Pad1).
 */
export interface Hotkeys {
  /** Read the capture card's text region. */
  ocr: string;
  /** Hold to read: the hover boxes (and nested lookups in a popup) while it is down. Global in Desktop mode. */
  hold: string;
  selectRegion: string;
  autoOcr: string;
}

export const DEFAULT_HOTKEYS: Hotkeys = {
  ocr: 'Alt+Q',
  hold: 'Alt+E',
  selectRegion: 'Alt+R',
  autoOcr: 'Alt+A',
};

/**
 * Start with Windows. `available` is false when Firefly runs from a source checkout (there is no Firefly.exe to start);
 * `enabled` is whether Windows starts it at sign-in.
 */
export interface StartupSettingsResponse {
  available: boolean;
  enabled: boolean;
}
export interface StartupRequest {
  enabled: boolean;
}

/** Pushed to the page over GET /api/events (server-sent events). */
export type ServerEvent =
  | { type: 'anki'; configured: boolean }
  /** The text reader changed, or became ready, or failed. */
  | ({ type: 'ocr' } & StatusResponse['ocr'])
  | { type: 'lookup'; item: LookupItem }
  /** One history entry removed, or all of them when `key` is absent. */
  | { type: 'lookups-removed'; key?: string }
  | ({ type: 'anki-backfill' } & AnkiBackfillProgress)
  | ({ type: 'update' } & UpdateProgress)
  /** A controller button was pressed while the Hotkeys sheet listens for one (POST /api/overlay/listen). */
  | { type: 'pad-button'; button: string }
  | ({ type: 'dict'; error?: string } & DictsResponse)
  /** What the popups show or how big they are changed: cached lookups are out of date. */
  | ({ type: 'dict-settings' } & DictSettings);

// ---- OCR: POST /api/ocr (a PNG), GET/POST /api/ocr/settings ----

/** The text readers: Windows' built-in OCR or MeikiOCR. */
export const OCR_ENGINES = ['windows', 'meiki'] as const;
export type OcrEngineName = (typeof OCR_ENGINES)[number];

/** Where MeikiOCR runs: the CPU, or the GPU (ONNX Runtime's WebGPU provider, on Direct3D 12). */
export const OCR_DEVICES = ['cpu', 'gpu'] as const;
export type OcrDevice = (typeof OCR_DEVICES)[number];

/** Largest image side a text reader accepts unless it says otherwise. */
export const DEFAULT_MAX_DIM = 10000;

/** One recognized character with its box in pixels of the submitted image. */
export interface OcrChar {
  c: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface OcrLine {
  text: string;
  /** In reading order: left to right, or top to bottom in a column. */
  chars: OcrChar[];
  /** A column of vertical text (MeikiOCR with vertical text on); absent for a row. */
  vertical?: boolean;
}

export interface OcrResult {
  /** The lines read, joined with newlines. */
  text: string;
  /** Per-character geometry, one entry per line of `text`. */
  boxes: OcrLine[];
  /** Size of the image that was OCR'd; `boxes` coordinates are in these pixels. */
  width: number;
  height: number;
  ms: number;
  /** Time inside the OCR worker (decode + recognize), when the worker reports it. */
  engineMs?: number;
}

/** Whether MeikiOCR can run: ONNX Runtime present, its models (models/meiki-desktop/) there. */
export interface MeikiStatus {
  runtime: boolean;
  installed: boolean;
}

/** Which text reader is in use, and the state of MeikiOCR. */
export interface OcrSettingsResponse {
  engine: OcrEngineName;
  /** Where MeikiOCR is set to run. */
  device: OcrDevice;
  /** Whether MeikiOCR also reads vertical text (loads a third model). */
  vertical: boolean;
  /** Set to GPU but running on the CPU: why (no usable GPU, or it stopped responding). */
  gpuFallback?: string;
  ready: boolean;
  error: string | null;
  meiki: MeikiStatus;
}
export type OcrSettingsRequest = Partial<
  Pick<OcrSettingsResponse, 'engine' | 'device' | 'vertical'>
>;

// ---- Desktop mode: POST /api/overlay, GET/POST /api/overlay/settings ----

/** Free cursor for games that capture the mouse: only when the game hides it, always while reading, or never. */
export const FREE_CURSOR_MODES = ['auto', 'always', 'off'] as const;
export type FreeCursorMode = (typeof FREE_CURSOR_MODES)[number];

/**
 * A second hold-to-read key for desktop apps, held on its own like Yomitan's Shift: it is watched, not registered, so it still
 * types. Off, or the modifier it is.
 */
export const DESKTOP_KEYS = ['off', 'shift', 'ctrl'] as const;
export type DesktopKey = (typeof DESKTOP_KEYS)[number];

/** The tallest strip that can be read. */
export const READ_HEIGHT_MAX = 2000;

/**
 * Desktop mode settings: freeing the cursor in games that capture it, the height of the strip read on the desktop (games are
 * always read whole; with vertical text on, a column as wide is read too; 0: the whole screen), and the desktop hold key with
 * the programs it is ignored in (lower case, e.g. "game.exe").
 */
export interface OverlaySettings {
  freeCursor: FreeCursorMode;
  readHeight: number;
  desktopKey: DesktopKey;
  desktopKeyIgnore: string[];
}

/** The Hotkeys sheet waits for a new hold key: controller buttons come as `pad-button` events instead of reading. */
export interface OverlayListenRequest {
  on: boolean;
}

/** Start (Desktop mode) or stop the overlay helper. */
export interface OverlayRequest {
  enabled: boolean;
}
export interface OverlayResponse {
  running: boolean;
}

// ---- dictionaries: POST/DELETE /api/dicts, POST /api/dicts/default, /update, /order, GET /api/dicts/media,
// GET/POST /api/dicts/settings, GET /api/lookup ----

/**
 * An installed dictionary. `id` is its zip file name inside dict/. `revision` and `attribution` come from the zip's index.json;
 * `updatable` is true when it names a URL to check for a newer revision (Jitendex does). `enabled` is false when it is turned
 * off: then it is not loaded and lookups skip it. `words` is false for one with only kanji, frequencies or pitch accents:
 * lookups find no words with those alone.
 */
export interface DictInfo {
  id: string;
  title: string;
  entries: number;
  revision?: string;
  attribution?: string;
  updatable: boolean;
  enabled: boolean;
  words: boolean;
}
/** One dictionary's place in the Dictionaries panel's order (config.json `dicts`), and whether it is on. */
export interface DictPref {
  id: string;
  enabled: boolean;
}
export const isDictPref = (p: unknown): p is DictPref =>
  typeof (p as DictPref | null)?.id === 'string' &&
  typeof (p as DictPref).enabled === 'boolean';
/** A dictionary being downloaded, or having its cache built from a freshly added zip. */
export interface DictBuild {
  id: string;
  pct: number;
  stage: 'download' | 'build';
}
export interface DictsResponse {
  items: DictInfo[];
  building: DictBuild[];
}
/** A dictionary is being added (an upload, or a default one's download): its progress arrives as `dict` events. */
export interface DictAddResponse {
  id: string;
}
/** The panel's order and on/off switches, first shown first. */
export interface DictOrderRequest {
  dicts: DictPref[];
}

/** What a check for a newer revision found: already the latest, or an update is now downloading. */
export interface DictUpdateResponse {
  status: 'current' | 'updating';
  revision: string;
  latest: string;
}

/** How wide the popup is: 0.8×, 1× or 1.3× its usual width. */
export const POPUP_WIDTHS = ['narrow', 'normal', 'wide'] as const;
export type PopupWidth = (typeof POPUP_WIDTHS)[number];

/**
 * The dictionary popups (page and desktop), and Anki cards' {glossary}, which is drawn like them. `examples` and `forms`: what
 * they show of a structured (Jitendex) entry besides its senses; off parts are left out of lookups. `textSize`: a percentage
 * the whole popup is scaled by. `maxHeight`: the percentage of the screen (or window) it may take before it scrolls.
 * `entries`: how many words a lookup lists at most.
 */
export interface DictSettings {
  examples: boolean;
  forms: boolean;
  /** Readings over the kanji of the headword, instead of one over the whole word. */
  furigana: boolean;
  /** Pitch accent from the installed pitch dictionaries. */
  pitch: boolean;
  /** The frequency tags from the installed frequency dictionaries (words are sorted by frequency either way). */
  frequency: boolean;
  textSize: number;
  width: PopupWidth;
  maxHeight: number;
  entries: number;
}

export const DEFAULT_DICT_SETTINGS: DictSettings = {
  examples: true,
  forms: true,
  furigana: true,
  pitch: true,
  frequency: true,
  textSize: 100,
  width: 'normal',
  maxHeight: 60,
  entries: 10,
};

/** The popups' on/off settings. */
export const DICT_SWITCHES = [
  'examples',
  'forms',
  'furigana',
  'pitch',
  'frequency',
] as const;

/** The allowed range of each number setting of the popups (the page offers a few steps inside them). */
export const DICT_NUMBER_RANGES = {
  textSize: [50, 200],
  maxHeight: [20, 95],
  entries: [1, 10],
} as const;

/**
 * GET /api/lookup?q=text: the longest word at the start of `q`, and the entries for it (`length` characters of `q`). When no
 * word starts there but a kanji dictionary has the first character, `kanji` holds it (`length` 1), as Yomitan falls back to
 * its kanji. `kanjiLinks`: a kanji dictionary is loaded, so the headword's kanji can be clicked to show them.
 */
export interface LookupResponse {
  matched: string;
  length: number;
  entries: DictEntry[];
  kanji?: KanjiEntry[];
  kanjiLinks?: true;
}

/**
 * One frequency dictionary's ranks for a word: every row it has for the word's spelling and reading (Jiten has two, the second
 * for the word written in kana, "2571㋕"), with the dictionary's own text for each. `occurrence`: the values are counts, so
 * higher is more frequent (most frequency dictionaries give ranks: 1 is the most frequent).
 */
export interface DictFreq {
  dict: string;
  values: { value: number; text: string }[];
  occurrence?: true;
}

/** A kanji's statistic, classification, code or dictionary index: its name from the tag bank ("Stroke count") and value. */
export interface KanjiStat {
  label: string;
  value: string;
}

/**
 * A character from a kanji dictionary (KANJIDIC), laid out as Yomitan does: tags, meanings, on and kun readings, then its
 * numbers grouped by their tag bank category (misc: statistics; class: classifications; code: codepoints; index: dictionary
 * indices).
 */
export interface KanjiEntry {
  char: string;
  dict: string;
  onyomi: string[];
  kunyomi: string[];
  tags: DictBadge[];
  meanings: string[];
  stats: {
    statistics: KanjiStat[];
    classifications: KanjiStat[];
    codepoints: KanjiStat[];
    indices: KanjiStat[];
  };
}

/** GET /api/kanji?c=食: the character in every loaded kanji dictionary (none: not in any). */
export interface KanjiResponse {
  entries: KanjiEntry[];
}

/** One dictionary's pitch accent for a word: `positions` are mora numbers after which the pitch drops (0 = never). */
export interface DictPitch {
  dict: string;
  positions: number[];
}

export interface DictEntry {
  term: string;
  reading: string;
  /**
   * One line per sense, tags first in square brackets ("[noun, m:colloquial] pistol"; see src/shared/tags.ts). A structured
   * entry has them too (derived from `senses`), for Anki, the lookup history and dictionaries without structure.
   */
  glosses: string[];
  dict: string;
  /** Inflections undone to reach this entry from the text, outermost first (e.g. ["past", "polite"]). Absent when exact. */
  reasons?: string[];
  /**
   * Set when entries with the same headword and reading from several dictionaries were merged into this one (the native popup
   * only): each dictionary's part, in order. `glosses` then holds all of them and `dict` the dictionary names joined.
   */
  sections?: DictSection[];
  /** Jitendex's structure: what the popups draw instead of `glosses` when present. */
  senses?: DictSense[];
  /** Drop-downs (`<details>`) of a dictionary without Jitendex's structure, e.g. Bunpro; `glosses` holds the rest of the row. */
  blocks?: DictBlock[];
  /** Spelling and reading variants (Jitendex's "forms"). */
  forms?: DictForms;
  /** The JMdict entry number, for a link to its page. */
  seq?: number;
  /** Tags on the headword itself, from the dictionary's tag bank: "★" (high priority entry), "rarely used form"… */
  badges?: DictBadge[];
  /** Reached through a search-only, old or irregular spelling: that form and its tags ("old kanji form"). */
  via?: { form: string; tags: string[] };
  /** The headword split around its kana, each kanji run with its reading (src/shared/furigana.ts). Absent for kana words. */
  furigana?: FuriganaSegment[];
  /** Pitch accent of the headword's reading: the downstep position (0 = flat) of each pattern, from the pitch dictionaries. */
  pitch?: DictPitch[];
  /** How frequent the word is, from each loaded frequency dictionary that has it, in dictionary order. */
  freq?: DictFreq[];
  /**
   * Where the entry's rows are in the dictionary zips (several for a merged entry), so an Anki card can show them as Yomitan
   * does. Opaque: made and read by the server's Dictionary.
   */
  src?: string[];
}

/** A drop-down: a title that opens to some lines of text. Shown closed. */
export interface DictBlock {
  summary: string;
  lines: string[];
}

/** One dictionary's part of a merged entry. */
export interface DictSection {
  dict: string;
  glosses: string[];
  senses?: DictSense[];
  blocks?: DictBlock[];
  forms?: DictForms;
  src?: string[];
}

/** Jitendex's kinds of tag, each drawn in its own colour: part of speech, misc, field, dialect, and "kana" (JMdict uk). */
export type TagKind = 'pos' | 'misc' | 'field' | 'dialect' | 'kana';

/** A tag chip. `title` spells out an abbreviation ("noun (common) (futsuumeishi)"). */
export interface DictTag {
  kind: TagKind;
  label: string;
  title?: string;
}

/** A headword tag. `cat` is its tag-bank category: popular, frequent, archaism, expression… */
export interface DictBadge {
  label: string;
  cat: string;
  title?: string;
}

/** A run of Japanese text, with its furigana (`r`) and whether it is the looked-up word (`k`). */
export interface RubyRun {
  t: string;
  r?: string;
  k?: true;
}

/** An example sentence. `src` is its Tatoeba sentence number. */
export interface DictExample {
  ja: RubyRun[];
  en: string;
  src?: string;
}

/** A cross-reference: "See also" or "Antonym", with the target's reading when the dictionary names one and its gloss. */
export interface DictRef {
  kind: 'see' | 'antonym';
  term: string;
  reading?: string;
  gloss?: string;
}

/** A picture (served by GET /api/dicts/media) and its credit line. */
export interface DictImage {
  src: string;
  w: number;
  h: number;
  credit: string;
  href?: string;
}

/**
 * One sense of a structured entry. `group` is set on the first sense of a group of senses sharing those tags (usually the part
 * of speech); `only` restricts the group to some spellings ("駆り出す only"). `tags` belong to this sense alone.
 */
export interface DictSense {
  group?: DictTag[];
  only?: string;
  tags?: DictTag[];
  glosses: string[];
  /** Explanation, Literally, Figuratively. */
  info?: { label: string; text: string }[];
  notes?: string[];
  /** Language of origin ("Portuguese", 'English: "par play"'); `wasei` marks a loanword coined in Japan. */
  origin?: { text: string; wasei?: true }[];
  refs?: DictRef[];
  examples?: DictExample[];
  images?: DictImage[];
}

/** How a spelling and a reading go together in the forms table. */
export type FormMark = '' | 'pri' | 'valid' | 'irr' | 'rare' | 'out' | 'old';

/**
 * Spelling and reading variants: a plain list (words without kanji), or a table with a column per kanji spelling and a row per
 * reading. `senses` is "＊" when the reading applies to every sense, else their numbers ("①②"). "∅" heads a column of readings
 * with no kanji spelling.
 */
export interface DictForms {
  list?: string[];
  kanji?: string[];
  rows?: { reading: string; senses: string; cells: FormMark[] }[];
}

// ---- the lookup history: GET/POST/DELETE /api/lookups ----

/** A word you have looked up, and how many times. `key` is term|reading; times are epoch ms. */
export interface LookupItem {
  key: string;
  term: string;
  reading: string;
  gloss: string;
  count: number;
  first: number;
  last: number;
}
export interface LookupsResponse {
  items: LookupItem[];
}
/** Count a lookup (a page popup that stayed up). */
export interface LookupRecordRequest {
  term: string;
  reading?: string;
  gloss?: string;
}
/** False when it was the same word again within a few seconds (hover jitter). */
export interface LookupRecordResponse {
  recorded: boolean;
}

// ---- Anki: GET/POST /api/anki/settings, GET /api/anki/status, /fields, POST /api/anki/check, /add, /open,
// /backfill(/preview) ----

/** Where cards go and what goes in them. `fields` maps each note field to a template such as "{expression}" or "{sentence}". */
export interface AnkiConfig {
  url: string;
  deck: string;
  model: string;
  fields: Record<string, string>;
  tags: string[];
  allowDuplicates: boolean;
}

export const DEFAULT_ANKI: AnkiConfig = {
  url: 'http://127.0.0.1:8765',
  deck: '',
  model: '',
  fields: {},
  tags: ['firefly'],
  allowDuplicates: false,
};

/** An add button is only shown once a deck, a note type and at least one field template are set. */
export function ankiConfigured(c: AnkiConfig): boolean {
  return Boolean(
    c.deck && c.model && Object.values(c.fields).some(t => t.trim()),
  );
}

export interface AnkiSettingsResponse {
  config: AnkiConfig;
  configured: boolean;
}
export interface AnkiStatusResponse {
  connected: boolean;
  version?: number;
  decks: string[];
  models: string[];
  error?: string;
}
/** The fields of a note type (GET /api/anki/fields?model=…). */
export interface AnkiFieldsResponse {
  fields: string[];
}
/** A word as Anki's duplicate check sees it. */
export interface AnkiWord {
  term: string;
  reading: string;
}
export interface AnkiCheckRequest {
  entries: AnkiWord[];
}
/** For each word: can a card be added (true), or is it in the deck already (false)? */
export interface AnkiCheckResponse {
  canAdd: boolean[];
}

/** One card to add: the looked-up entry, the sentence it appeared in (with where the match is) and a screenshot. */
export interface AnkiCardRequest {
  entry: DictEntry;
  sentence?: string;
  start?: number;
  len?: number;
  /** base64 JPEG, no data: prefix */
  image?: string;
}
export interface AnkiAddResponse {
  noteId: number;
}

/** Show a word's card in Anki's browser: the note added from the popup (`noteId`) while it exists, else the word's note in
 * the deck (the one Anki's duplicate check finds). */
export interface AnkiOpenRequest extends AnkiWord {
  noteId?: number;
}
/** How many notes the browser shows (several when duplicates are allowed). */
export interface AnkiOpenResponse {
  notes: number;
}

/** What a glossary backfill would do, counted over the notes that carry the card tags and use the card note type. */
export interface AnkiBackfillPreview {
  /** Notes with all the tags and the note type. */
  notes: number;
  /**
   * Their expression and reading match a loaded dictionary entry (a kana-only expression: an entry read that way) and get a
   * new glossary.
   */
  matched: number;
  /** The word is in no loaded dictionary. */
  notFound: number;
  /** The word is there, but with other readings. */
  readingMismatch: number;
  /** A kana-only expression read like several words, and no {kanji} field to choose: left alone rather than guessed. */
  ambiguous: number;
  /** An expression or reading field is empty, so the note can't be matched. */
  unreadable: number;
  tags: string[];
  model: string;
  /** Why nothing can be backfilled (a field template is missing, no tag set…). */
  problem?: string;
}
/** A running backfill, pushed as the `anki-backfill` event. */
export interface AnkiBackfillProgress {
  done: number;
  total: number;
  updated: number;
  skipped: number;
  finished?: boolean;
  error?: string;
}
