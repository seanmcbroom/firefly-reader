// config.json in the data folder: defaults, loading (the user's values merged over the defaults) and saving changes.
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_DICT_SETTINGS,
  DEFAULT_HOTKEYS,
  type AnkiConfig,
  type DictPref,
  type DictSettings,
  type Effort,
  type FreeCursorMode,
  type Hotkeys,
  type OcrDevice,
  type OcrEngineName,
  type ThemeMode,
  type TutorSettings,
} from '../shared/api.ts';
import { DEFAULT_ANKI } from './anki/anki.ts';
import { DEFAULT_TUTOR, tutorSettings } from './tutor/defaults.ts';

/** Translating a card's sentence ({sentence-translation}): the model, its effort and the instruction it is given. */
export interface TranslateConfig {
  model: string;
  effort: Effort;
  prompt: string;
}

export interface Config {
  port: number;
  openBrowser: boolean;
  ocrLanguage: string;
  hotkeys: Hotkeys;
  /** Tutor mode: off unless turned on in Settings > Claude. */
  tutor: TutorSettings;
  translate: TranslateConfig;
  anki: AnkiConfig;
  /** Which OCR engine reads text. */
  ocrEngine: OcrEngineName;
  /** Where MeikiOCR runs (the CPU unless GPU is chosen in Settings). */
  ocrDevice: OcrDevice;
  /** The page's theme; the native overlay popup follows it. */
  theme: ThemeMode;
  /** Whether holding the read key frees the cursor in games that capture the mouse. */
  freeCursor: FreeCursorMode;
  /** Desktop mode reads a strip this many pixels high around the cursor (full width); 0 reads the whole screen. */
  readHeight: number;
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
  ocrEngine: 'windows',
  ocrDevice: 'cpu',
  theme: 'auto',
  freeCursor: 'auto',
  readHeight: 0,
  dictionary: DEFAULT_DICT_SETTINGS,
  dicts: [],
  tutor: DEFAULT_TUTOR,
  translate: {
    model: 'claude-opus-5-5',
    effort: 'low',
    prompt:
      'Translate the Japanese sentence into natural English. Reply with the translation only.',
  },
};

const configFile = (dataDir: string): string =>
  path.join(dataDir, 'config.json');

export function loadConfig(dataDir: string): Config {
  const file = configFile(dataDir);
  // `describe`: the scene description's settings, before tutor mode replaced it (read once, to carry them over).
  const { describe, ...user } = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Config> & {
        describe?: Parameters<typeof tutorSettings>[1];
      })
    : {};
  // Hotkeys saved while they were still the old defaults would hide the new defaults; treat them as unset.
  const old = user.hotkeys as Partial<Hotkeys> | undefined;
  if (
    old?.ocr === 'F8' &&
    old.describe === 'F9' &&
    old.toggleOverlay === 'F7' &&
    old.selectRegion === 'Ctrl+F8'
  )
    delete user.hotkeys;
  return {
    ...DEFAULTS,
    ...user,
    hotkeys: { ...DEFAULTS.hotkeys, ...user.hotkeys },
    tutor: tutorSettings(user.tutor, describe),
    translate: { ...DEFAULTS.translate, ...user.translate },
    anki: { ...DEFAULTS.anki, ...user.anki },
    dictionary: { ...DEFAULTS.dictionary, ...user.dictionary },
  };
}

/** Apply `patch` to the running config and merge it into config.json, leaving every other saved key untouched. */
export function updateConfig(
  config: Config,
  dataDir: string,
  patch: Partial<Config>,
): void {
  Object.assign(config, patch);
  const file = configFile(dataDir);
  const current = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)
    : {};
  fs.writeFileSync(
    file,
    JSON.stringify({ ...current, ...patch }, null, 2) + '\n',
  );
}
