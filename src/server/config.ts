import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_HOTKEYS, type Hotkeys, type OverlayRegion } from '../shared/api.ts';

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
  /** Last region picked for the desktop overlay; saved automatically. */
  overlayRegion: OverlayRegion | null;
  /** Desktop overlay re-reads the region whenever its text changes. Toggled with the autoOcr hotkey. */
  autoOcr: boolean;
  describe: DescribeConfig;
}

const DEFAULTS: Config = {
  port: 7272,
  openBrowser: true,
  ocrLanguage: 'ja',
  hotkeys: DEFAULT_HOTKEYS,
  overlayRegion: null,
  autoOcr: false,
  describe: {
    model: 'claude-opus-5-5',
    effort: 'low',
    maxTokens: 4000,
    prompt: 'Describe what is happening in this video game scene for a Japanese learner.',
  },
};

export function loadConfig(root: string): Config {
  const file = path.join(root, 'config.json');
  if (!fs.existsSync(file)) return DEFAULTS;
  const user = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Config>;
  // Hotkeys saved while they were still the old defaults would hide the new defaults; treat them as unset.
  const old = user.hotkeys as Partial<Hotkeys> | undefined;
  if (old?.ocr === 'F8' && old.describe === 'F9' && old.toggleOverlay === 'F7' && old.selectRegion === 'Ctrl+F8') delete user.hotkeys;
  return {
    ...DEFAULTS,
    ...user,
    hotkeys: { ...DEFAULTS.hotkeys, ...user.hotkeys },
    describe: { ...DEFAULTS.describe, ...user.describe },
  };
}

/** Merge `patch` into config.json, leaving every other key untouched. */
export function saveConfig(root: string, patch: Partial<Config>): void {
  const file = path.join(root, 'config.json');
  const current = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  fs.writeFileSync(file, JSON.stringify({ ...current, ...patch }, null, 2) + '\n');
}
