// Request/response shapes shared by the server and the web client.

export interface StatusResponse {
  ocr: {
    ready: boolean;
    error: string | null;
    maxDim: number;
    engine: OcrEngineName;
  };
  dict: { loaded: boolean; titles: string[]; entries: number } & DictsResponse;
  tutor: TutorState;
  overlay: { running: boolean };
  anki: AnkiState;
}

/**
 * Tutor mode is turned on and a Claude API key is set (`on`): only then does anything about it show. `screenshot`: whether a
 * question sends the screen.
 */
export interface TutorState {
  on: boolean;
  screenshot: boolean;
}

/** Add buttons show (`configured`); a card field uses {sentence-audio}, so game audio is kept for clips (`clip`). */
export interface AnkiState {
  configured: boolean;
  clip: boolean;
}

/**
 * An installed dictionary. `id` is its zip file name inside dict/. `revision` and `attribution` come from the zip's index.json;
 * `updatable` is true when it names a URL to check for a newer revision (Jitendex does). `enabled` is false when it is turned
 * off: then it is not loaded and lookups skip it.
 */
export interface DictInfo {
  id: string;
  title: string;
  entries: number;
  revision?: string;
  attribution?: string;
  updatable: boolean;
  enabled: boolean;
}
/** One dictionary's place in the Dictionaries panel's order (config.json `dicts`), and whether it is on. */
export interface DictPref {
  id: string;
  enabled: boolean;
}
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

/** The zip name Jitendex is saved under, so the page can tell whether the default dictionary is installed. */
export const JITENDEX_ID = 'jitendex-yomitan.zip';

/** What a check for a newer revision found: already the latest, or an update is now downloading. */
export interface DictUpdateResponse {
  status: 'current' | 'updating';
  revision: string;
  latest: string;
}

/** How wide the popup is: 0.8×, 1× or 1.3× its usual width. */
export type PopupWidth = 'narrow' | 'normal' | 'wide';

/**
 * The dictionary popups (page and desktop). `examples` and `forms`: what they show of a structured (Jitendex) entry besides
 * its senses; off parts are left out of lookups. `textSize`: a percentage the whole popup is scaled by. `maxHeight`: the
 * percentage of the screen (or window) it may take before it scrolls. `entries`: how many words a lookup lists at most.
 */
export interface DictSettings {
  examples: boolean;
  forms: boolean;
  /** Readings over the kanji of the headword, instead of one over the whole word. */
  furigana: boolean;
  /** Pitch accent from the installed pitch dictionaries. */
  pitch: boolean;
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
  textSize: 100,
  width: 'normal',
  maxHeight: 60,
  entries: 10,
};

/**
 * The themes, in the order the theme button steps through them: Auto (Light or Dark, following Windows), Light, Cocoa, Dark,
 * Hanami. index.html's pre-paint script and the native palettes (Theme.cs, AppWindow.PageColor) list them too.
 */
export const THEME_MODES = [
  'auto',
  'light',
  'cocoa',
  'dark',
  'hanami',
] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

/** Free cursor for games that capture the mouse: only when the game hides it, always while reading, or never. */
export type FreeCursorMode = 'auto' | 'always' | 'off';

/**
 * Key combos like "Alt+Q" or "Ctrl+Shift+F8": modifiers (Ctrl, Alt, Shift) first, then the key's KeyboardEvent.code with "Key"
 * and "Digit" dropped (Q, 1, F8, Backquote). The overlay helper turns them into virtual-key codes (Program.ParseCombo).
 */
export interface Hotkeys {
  ocr: string;
  /** The tutor key (it kept the scene description's name, so saved hotkeys still apply). */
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
  /** A tutor answer started, grew (at most every 150 ms while Claude writes it) or finished. */
  | ({ type: 'tutor' } & TutorAnswer)
  | ({ type: 'tutor-state' } & TutorState)
  | { type: 'overlay'; running: boolean }
  | ({ type: 'anki' } & AnkiState)
  | { type: 'ocr-engine'; engine: OcrEngineName }
  | { type: 'ocr-models'; downloading: boolean; pct: number; error?: string }
  | { type: 'lookup'; item: LookupItem }
  /** One history entry removed, or all of them when `key` is absent. */
  | { type: 'lookups-removed'; key?: string }
  | ({ type: 'anki-backfill' } & AnkiBackfillProgress)
  | ({ type: 'dict'; error?: string } & DictsResponse)
  /** What the popups show or how big they are changed: cached lookups are out of date. */
  | ({ type: 'dict-settings' } & DictSettings);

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

/** Where cards go and what goes in them. `fields` maps each note field to a template such as "{expression}" or "{sentence}". */
export interface AnkiConfig {
  url: string;
  deck: string;
  model: string;
  fields: Record<string, string>;
  tags: string[];
  allowDuplicates: boolean;
}
export interface AnkiSettingsResponse extends AnkiState {
  config: AnkiConfig;
}
export interface AnkiStatusResponse {
  connected: boolean;
  version?: number;
  decks: string[];
  models: string[];
  error?: string;
}
/** What a glossary backfill would do, counted over the notes that carry the card tags and use the card note type. */
export interface AnkiBackfillPreview {
  /** Notes with all the tags and the note type. */
  notes: number;
  /** Their expression and reading match a loaded dictionary entry: these get a new glossary. */
  matched: number;
  /** The word is in no loaded dictionary. */
  notFound: number;
  /** The word is there, but with other readings. */
  readingMismatch: number;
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

/** One card to add: the looked-up entry, the sentence it appeared in (with where the match is), a screenshot and a clip. */
export interface AnkiCardRequest {
  entry: Omit<DictEntry, 'seen'>;
  sentence?: string;
  start?: number;
  len?: number;
  /** base64 JPEG, no data: prefix */
  image?: string;
  /** The game's audio for the line ({sentence-audio}): base64 WAV (src/shared/wav.ts), no data: prefix. */
  audio?: string;
}
/** A card was added. `warning`: what it is missing (the translation failed), when something is. */
export interface AnkiAddResponse {
  noteId: number;
  warning?: string;
}

/** Largest image side a text reader accepts unless it says otherwise. */
export const DEFAULT_MAX_DIM = 10000;

/** The text readers: Windows' built-in OCR or MeikiOCR. */
export type OcrEngineName = 'windows' | 'meiki';

/** Where MeikiOCR runs: the CPU, or the GPU (ONNX Runtime's WebGPU provider, on Direct3D 12). */
export type OcrDevice = 'cpu' | 'gpu';

/** Whether MeikiOCR can run (ONNX Runtime present, models installed) and how a model download is going. */
export interface MeikiStatus {
  runtime: boolean;
  installed: boolean;
  downloading: boolean;
  pct: number;
  error?: string;
}

/** Which text reader is in use, and the state of the optional MeikiOCR engine. */
export interface OcrSettingsResponse {
  engine: OcrEngineName;
  /** Where MeikiOCR is set to run. */
  device: OcrDevice;
  /** Set to GPU but running on the CPU: why (no usable GPU, or it stopped responding). */
  gpuFallback?: string;
  ready: boolean;
  error: string | null;
  meiki: MeikiStatus;
}

/** Desktop mode settings: freeing the cursor in games that capture it, and the height of the strip that is read. */
export interface OverlaySettingsResponse {
  freeCursor: FreeCursorMode;
  readHeight: number;
}

/** The Credits sheet: the app's version (from package.json). */
export interface AboutResponse {
  version: string;
}

/**
 * Start with Windows. `available` is false when Yomiberry runs from a source checkout (there is no Yomiberry.exe to start);
 * `enabled` is whether Windows starts it at sign-in.
 */
export interface StartupSettingsResponse {
  available: boolean;
  enabled: boolean;
}

/**
 * Where the Claude API key (the tutor, card translations) comes from: saved in Settings, the ANTHROPIC_API_KEY (or
 * ANTHROPIC_AUTH_TOKEN) environment variable, or nowhere. `hint` is the key's last four characters (the key itself never
 * leaves the server).
 */
export interface ApiKeyResponse {
  source: 'settings' | 'environment' | null;
  hint: string;
}

export interface ErrorResponse {
  error: string;
}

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
  chars: OcrChar[];
}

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

/** One dictionary's pitch accent for a word: `positions` are mora numbers after which the pitch drops (0 = never). */
export interface DictPitch {
  dict: string;
  positions: number[];
}

export interface DictEntry {
  term: string;
  reading: string;
  /**
   * One line per sense, tags first in square brackets ("[noun, m:colloquial] pistol"; see src/web/text/pos.ts). A structured
   * entry has them too (derived from `senses`), for Anki, the lookup history and dictionaries without structure.
   */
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
  furigana?: { text: string; reading: string }[];
  /** Pitch accent of the headword's reading: the downstep position (0 = flat) of each pattern, from the pitch dictionaries. */
  pitch?: DictPitch[];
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

export interface LookupResponse {
  matched: string;
  length: number;
  entries: DictEntry[];
}

/** How hard Claude thinks before answering. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** A tutor master prompt: `id` stays put, `name` shows in Settings and over the answer. */
export interface TutorPrompt {
  id: string;
  name: string;
  text: string;
}

/**
 * Tutor mode (config.json `tutor`): off unless turned on. What a question sends (the screen, the last `lines` lines read), the
 * master prompt in use (`prompt`, an id from `prompts`), the model, its effort and the longest answer (`maxTokens`).
 */
export interface TutorSettings {
  enabled: boolean;
  model: string;
  effort: Effort;
  maxTokens: number;
  screenshot: boolean;
  lines: number;
  prompt: string;
  prompts: TutorPrompt[];
}

/** Ask the tutor about the screen: a JPEG of it (base64, no data: prefix; left out when the setting is off) and recent lines. */
export interface TutorRequest {
  image?: string;
  lines: string[];
}
export interface TutorAskResponse {
  id: number;
}

/**
 * One tutor answer, as it is written: `text` so far, `done` once finished. `stopped`: closed before it was finished. `error`:
 * why there is no (complete) answer. `at` is epoch ms; `prompt` the master prompt's name.
 */
export interface TutorAnswer {
  id: number;
  at: number;
  prompt: string;
  model: string;
  text: string;
  done: boolean;
  stopped?: true;
  error?: string;
}
export interface TutorAnswersResponse {
  answers: TutorAnswer[];
}
/** Settings > Claude's tutor form: the settings, and the built-in prompts (for Reset). */
export interface TutorSettingsResponse {
  settings: TutorSettings;
  builtIn: TutorPrompt[];
}

/** True when a response is an error rather than the result. */
export function isError(r: object): r is ErrorResponse {
  return 'error' in r && typeof r.error === 'string';
}
