// What every route handler gets: the app's services, plus the route table type each feature exports.
import type http from 'node:http';
import type { Anki } from '../anki/anki.ts';
import type { Config } from '../config.ts';
import type { ApiKeyStore } from '../describe/api-key.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import type { Events } from '../events.ts';
import type { LookupStore } from '../lookups/store.ts';
import type { OcrManager } from '../ocr/manager.ts';
import type { Overlay } from '../overlay/overlay.ts';
import type { Startup } from '../startup.ts';

export interface AppContext {
  /** The app's version, from package.json. */
  version: string;
  /** The running config. Change it only through saveConfig. */
  config: Config;
  /** Apply a change to the config and save it in config.json (only the keys in `patch` are written). */
  saveConfig: (patch: Partial<Config>) => void;
  ocr: OcrManager;
  dict: Dictionary;
  overlay: Overlay;
  events: Events;
  lookups: LookupStore;
  anki: Anki;
  /** The Claude API key for scene descriptions. */
  apiKey: ApiKeyStore;
  /** Start with Windows. */
  startup: Startup;
  /** URL prefix -> directory for static files, e.g. { '/': 'static', '/dist/': 'dist' } */
  staticDirs: Record<string, string>;
}

type Handler = (
  ctx: AppContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
) => Promise<void> | void;

/** Handlers keyed by "METHOD /path", e.g. "POST /api/ocr". */
export type Routes = Record<string, Handler>;
