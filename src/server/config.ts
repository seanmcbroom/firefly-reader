// config.json in the data folder: defaults, loading (the user's values merged over the defaults, impossible values replaced by

// the default) and saving changes. Every key is described in docs/config.md.
import path from 'node:path';
import {
  DEFAULT_ANKI,
  DEFAULT_DICT_SETTINGS,
  DEFAULT_HOTKEYS,
  DESKTOP_KEYS,
  DICT_NUMBER_RANGES,
  FREE_CURSOR_MODES,
  OCR_DEVICES,
  OCR_ENGINES,
  POPUP_WIDTHS,
  READ_HEIGHT_MAX,
  THEME_MODES,
  errorMessage,
  type AnkiConfig,
  type DesktopKey,
  type DictPref,
  type DictSettings,
  type FreeCursorMode,
  type Hotkeys,
  type OcrDevice,
  type OcrEngineName,
  type ThemeMode,
} from '../shared/api.ts';
import { readJsonFile, writeJsonFile } from './files.ts';

export interface DescribeConfig {
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxTokens: number;
  prompt: string;
}

export interface Config {
  port: number;
  openBrowser: boolean;
  ocrLanguage: string;
  hotkeys: Hotkeys;
  describe: DescribeConfig;
  anki: AnkiConfig;
  /** Which OCR engine reads text. */
  ocrEngine: OcrEngineName;
  /** Where MeikiOCR runs (the CPU unless GPU is chosen in Settings). */
  ocrDevice: OcrDevice;
  /** Whether MeikiOCR also reads vertical text (off: its model isn't loaded). */
  ocrVertical: boolean;
  /** The page's theme; the native overlay popup follows it. */
  theme: ThemeMode;
  /** Whether holding the read key frees the cursor in games that capture the mouse. */
  freeCursor: FreeCursorMode;
  /**
   * On the desktop (never in a game), Desktop mode reads a strip this many pixels high through the cursor (full width), and with
   * vertical text on a column as wide too; 0 reads the whole screen.
   */
  readHeight: number;
  /** A second hold key for desktop apps, held on its own (Shift, Ctrl), or off. */
  desktopKey: DesktopKey;
  /** Programs the desktop key does nothing in ("game.exe"), besides games it recognises. */
  desktopKeyIgnore: string[];
  /** The dictionary popups: what they show of a Jitendex entry (examples, forms), their size and how many words they list. */
  dictionary: DictSettings;
  /** The installed dictionaries' order (zip names, first shown first) and which are on. A zip not listed is on and comes last. */
  dicts: DictPref[];
}

const DEFAULTS: Config = {
  port: 7272,
  openBrowser: true,
  ocrLanguage: 'ja',
  hotkeys: DEFAULT_HOTKEYS,
  anki: DEFAULT_ANKI,
  ocrEngine: 'meiki',
  ocrDevice: 'cpu',
  ocrVertical: false,
  theme: 'auto',
  freeCursor: 'auto',
  readHeight: 120,
  desktopKey: 'off',
  desktopKeyIgnore: [],
  dictionary: DEFAULT_DICT_SETTINGS,
  dicts: [],
  describe: {
    model: 'claude-opus-5-5',
    effort: 'low',
    maxTokens: 4000,
    prompt:
      'Describe what is happening in this video game scene for a Japanese learner.',
  },
};

const configFile = (dataDir: string): string =>
  path.join(dataDir, 'config.json');

const among = (list: readonly string[], v: unknown): boolean =>
  typeof v === 'string' && list.includes(v);
const wholeIn = (v: unknown, min: number, max: number): boolean =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Puts back the default of every value config.json can't hold (a typo, a hand edit), with a warning in the log. */
function sanitize(c: Config): Config {
  const fix = <T extends object, K extends keyof T>(
    where: string,
    obj: T,
    defaults: T,
    key: K,
    ok: boolean,
  ): void => {
    if (ok) return;
    console.warn(
      `[config] ${where}${String(key)} = ${JSON.stringify(obj[key])} is not allowed: using ${JSON.stringify(defaults[key])}`,
    );
    obj[key] = defaults[key];
  };
  const top = <K extends keyof Config>(key: K, ok: boolean): void =>
    fix('', c, DEFAULTS, key, ok);
  top('port', wholeIn(c.port, 1, 65535));
  top('theme', among(THEME_MODES, c.theme));
  top('ocrEngine', among(OCR_ENGINES, c.ocrEngine));
  top('ocrDevice', among(OCR_DEVICES, c.ocrDevice));
  top('ocrVertical', typeof c.ocrVertical === 'boolean');
  top('freeCursor', among(FREE_CURSOR_MODES, c.freeCursor));
  top('desktopKey', among(DESKTOP_KEYS, c.desktopKey));
  top('readHeight', wholeIn(c.readHeight, 0, READ_HEIGHT_MAX));
  top(
    'desktopKeyIgnore',
    Array.isArray(c.desktopKeyIgnore) &&
      c.desktopKeyIgnore.every(s => typeof s === 'string'),
  );
  const d = c.dictionary;
  const popup = <K extends keyof DictSettings>(key: K, ok: boolean): void =>
    fix('dictionary.', d, DEFAULT_DICT_SETTINGS, key, ok);
  for (const key of ['examples', 'forms', 'furigana', 'pitch'] as const)
    popup(key, typeof d[key] === 'boolean');
  for (const [key, [min, max]] of Object.entries(DICT_NUMBER_RANGES))
    popup(
      key as keyof DictSettings,
      wholeIn(d[key as keyof DictSettings], min, max),
    );
  popup('width', among(POPUP_WIDTHS, d.width));
  return c;
}

/** Keys that were renamed or removed since they were saved. */
function migrate(user: Partial<Config>): void {
  // The hold-to-read hotkey used to be saved as "toggleOverlay".
  const hotkeys = user.hotkeys as
    (Partial<Hotkeys> & { toggleOverlay?: string }) | undefined;
  if (hotkeys?.toggleOverlay !== undefined) {
    hotkeys.hold ??= hotkeys.toggleOverlay;
    delete hotkeys.toggleOverlay;
  }
  // MeikiOCR's model set ("games" or "desktop"): removed with the Games models.
  delete (user as { ocrModels?: unknown }).ocrModels;
}

/** The config of the data folder. Malformed JSON stops the server: overwriting it with defaults would lose the user's file. */
export function loadConfig(dataDir: string): Config {
  const file = configFile(dataDir);
  let user: Partial<Config>;
  try {
    user = readJsonFile<Partial<Config>>(file) ?? {};
  } catch (e) {
    throw new Error(
      `${file} is not valid JSON (${errorMessage(e)}). Fix it, or delete it to start from the defaults.`,
    );
  }
  migrate(user);
  return sanitize({
    ...DEFAULTS,
    ...user,
    hotkeys: { ...DEFAULTS.hotkeys, ...user.hotkeys },
    describe: { ...DEFAULTS.describe, ...user.describe },
    anki: { ...DEFAULTS.anki, ...user.anki },
    dictionary: { ...DEFAULTS.dictionary, ...user.dictionary },
  });
}

/** Apply `patch` to the running config and merge it into config.json, leaving every other saved key untouched. */
export function updateConfig(
  config: Config,
  dataDir: string,
  patch: Partial<Config>,
): void {
  Object.assign(config, patch);
  const file = configFile(dataDir);
  const saved = readJsonFile<Record<string, unknown>>(file) ?? {};
  writeJsonFile(file, { ...saved, ...patch }, 2);
}
