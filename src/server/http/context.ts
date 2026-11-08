// What every route handler gets: the app's services, plus the route table type each feature exports.
import type http from 'node:http';
import type { Anki } from '../anki/anki.ts';
import type { Config } from '../config.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import type { Events } from '../events.ts';
import type { LookupStore } from '../lookups/store.ts';
import type { OcrManager } from '../ocr/manager.ts';
import type { Overlay } from '../overlay/overlay.ts';

export interface AppContext {
  /** The app files: static/, dist/, native/, bin/, models/. */
  root: string;
  /** User data: config.json, data/, dict/. The repo root in dev, %APPDATA%\Blueberry when packaged. */
  dataDir: string;
  config: Config;
  ocr: OcrManager;
  dict: Dictionary;
  overlay: Overlay;
  events: Events;
  lookups: LookupStore;
  anki: Anki;
  /** URL prefix -> directory for static files, e.g. { '/': 'static', '/dist/': 'dist' } */
  staticDirs: Record<string, string>;
}

export type Handler = (ctx: AppContext, req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<void> | void;

/** Handlers keyed by "METHOD /path", e.g. "POST /api/ocr". */
export type Routes = Record<string, Handler>;
