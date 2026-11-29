// Composition root: builds the services, wires what they report to the page's event stream, hands them and the route tables
// to the HTTP server, and opens the app window (a plain `npm start`). See docs/architecture.md.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from '../shared/api.ts';
import { Anki } from './anki/anki.ts';
import { ankiRoutes } from './anki/routes.ts';
import { loadConfig, updateConfig, type Config } from './config.ts';
import { ApiKeyStore } from './describe/api-key.ts';
import { describeRoutes } from './describe/routes.ts';
import { Dictionary } from './dictionary/dictionary.ts';
import { dictionaryRoutes } from './dictionary/routes.ts';
import { Events } from './events.ts';
import { readJsonFile } from './files.ts';
import { appRoutes } from './http/app-routes.ts';
import { createServer } from './http/server.ts';
import { lookupRoutes } from './lookups/routes.ts';
import { LookupStore } from './lookups/store.ts';
import { OcrManager } from './ocr/manager.ts';
import { MeikiOcr } from './ocr/meiki.ts';
import { ocrRoutes } from './ocr/routes.ts';
import { WindowsOcr } from './ocr/windows.ts';
import { Overlay } from './overlay/overlay.ts';
import { overlayRoutes } from './overlay/routes.ts';
import { Startup } from './startup.ts';

// ROOT holds the app files; DATA holds the user's config.json, data/ and dict/. They are the same folder in a dev
// checkout; the packaged launcher passes --data %APPDATA%\Firefly.
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const dataArg = process.argv.indexOf('--data');
const DATA =
  dataArg >= 0 && process.argv[dataArg + 1]
    ? path.resolve(process.argv[dataArg + 1]!)
    : ROOT;
fs.mkdirSync(path.join(DATA, 'dict'), { recursive: true });
const config = loadConfig(DATA);
const saveConfig = (patch: Partial<Config>): void =>
  updateConfig(config, DATA, patch);
const { version } = readJsonFile<{ version: string }>(
  path.join(ROOT, 'package.json'),
) ?? { version: '?' };
// Started by the tray launcher, which quits the server by closing our stdin (see the end of this file).
const MANAGED = process.argv.includes('--managed');

const events = new Events();

const ocr = new OcrManager(
  new WindowsOcr(path.join(ROOT, 'native', 'ocr.ps1'), config.ocrLanguage),
  new MeikiOcr(
    {
      games: path.join(ROOT, 'models', 'meiki'),
      desktop: path.join(ROOT, 'models', 'meiki-desktop'),
    },
    config.ocrDevice,
    config.ocrVertical,
    config.ocrModels,
  ),
  config.ocrEngine,
);
ocr.onChange = () => events.emit({ type: 'ocr', ...ocr.status() });
ocr.start();

const dict = new Dictionary(path.join(DATA, 'dict'));
dict.onChange = error =>
  events.emit({ type: 'dict', ...dict.list(), ...(error ? { error } : {}) });
dict.onPrefs = dicts => saveConfig({ dicts });
void dict.loadDir(config.dicts).then(() => {
  const empty = dict.whyEmpty();
  if (empty) console.log(`[dict] ${empty}`);
});

const lookups = new LookupStore(path.join(DATA, 'data', 'lookups.json'));
lookups.onRecord = item => events.emit({ type: 'lookup', item });
const anki = new Anki(config, dict);
const apiKey = new ApiKeyStore(path.join(DATA, 'data', 'anthropic-key'));
const startup = new Startup(ROOT, MANAGED);
const overlay = new Overlay({
  root: ROOT,
  config,
  ocr,
  dict,
  events,
  lookups,
  anki,
  apiKey,
});

const server = createServer(
  {
    version,
    config,
    saveConfig,
    ocr,
    dict,
    overlay,
    events,
    lookups,
    anki,
    apiKey,
    startup,
    staticDirs: {
      '/': path.join(ROOT, 'static'),
      '/dist/': path.join(ROOT, 'dist'),
    },
  },
  appRoutes,
  ocrRoutes,
  dictionaryRoutes,
  lookupRoutes,
  ankiRoutes,
  overlayRoutes,
  describeRoutes,
);

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(
    e.code === 'EADDRINUSE'
      ? `Port ${config.port} is in use. Is Firefly already running?`
      : e,
  );
  shutdown(1);
});

server.listen(config.port, '127.0.0.1', () => {
  const appUrl = `http://localhost:${config.port}`;
  // The tray launcher waits for this exact line before it opens the window (TrayApp.ReadyPrefix in native/launcher).
  console.log(`Firefly running at ${appUrl}`);
  // Started by the tray launcher (maybe --background, so no window): the page would normally start the overlay,
  // but without a window nothing would, and the hotkeys and popups would stay dead.
  if (MANAGED) {
    try {
      overlay.start();
    } catch (e) {
      console.error('[overlay] could not start:', errorMessage(e));
    }
  }
  if (config.openBrowser && !process.argv.includes('--no-browser')) {
    spawn('cmd.exe', ['/c', 'start', '', 'msedge', `--app=${appUrl}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  }
});

function shutdown(code = 0): void {
  lookups.flush();
  overlay.stop();
  ocr.stop();
  process.exit(code);
}
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());
// The tray launcher quits the server by closing our stdin; if the launcher dies, the pipe closes too.
if (MANAGED) {
  process.stdin.on('end', () => shutdown());
  process.stdin.on('error', () => shutdown());
  process.stdin.resume();
}
