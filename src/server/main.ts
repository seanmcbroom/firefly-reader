// Composition root: builds the services, hands them and the route tables to the HTTP server, opens the app window.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Anki } from './anki/anki.ts';
import { ankiRoutes } from './anki/routes.ts';
import { ApiKeyStore } from './claude/api-key.ts';
import { claudeRoutes } from './claude/routes.ts';
import { Translator } from './claude/translate.ts';
import { loadConfig, updateConfig } from './config.ts';
import { Dictionary } from './dictionary/dictionary.ts';
import { dictionaryRoutes } from './dictionary/routes.ts';
import { Events } from './events.ts';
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
import { tutorRoutes } from './tutor/routes.ts';
import { Tutor } from './tutor/tutor.ts';

// ROOT holds the app files; DATA holds the user's config.json, data/ and dict/. They are the same folder in a dev
// checkout; the packaged launcher passes --data %APPDATA%\Yomiberry.
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const dataArg = process.argv.indexOf('--data');
const DATA =
  dataArg >= 0 && process.argv[dataArg + 1]
    ? path.resolve(process.argv[dataArg + 1]!)
    : ROOT;
fs.mkdirSync(path.join(DATA, 'dict'), { recursive: true });
const config = loadConfig(DATA);
const { version } = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'),
) as { version: string };
// Started by the tray launcher, which quits the server by closing our stdin (see the end of this file).
const MANAGED = process.argv.includes('--managed');

const modelDir = path.join(ROOT, 'models', 'meiki');
const ocr = new OcrManager(
  new WindowsOcr(path.join(ROOT, 'native', 'ocr.ps1'), config.ocrLanguage),
  new MeikiOcr(modelDir, config.ocrDevice),
  modelDir,
  config.ocrEngine,
);
ocr.start();

const events = new Events();

const dict = new Dictionary(path.join(DATA, 'dict'));
dict.onChange = error =>
  events.emit({ type: 'dict', ...dict.list(), ...(error ? { error } : {}) });
dict.onPrefs = dicts => updateConfig(config, DATA, { dicts });
void dict.loadDir(config.dicts).then(() => {
  if (!dict.installedCount)
    console.log(
      '[dict] no dictionary installed: download Jitendex or add a Yomitan .zip from the Dictionaries panel in the app',
    );
  else if (!dict.loaded)
    console.log(
      '[dict] every dictionary is turned off: turn one on in the Dictionaries panel',
    );
});
const lookups = new LookupStore(path.join(DATA, 'data', 'lookups.json'));
const apiKey = new ApiKeyStore(path.join(DATA, 'data', 'anthropic-key'));
const translator = new Translator(() => config.translate, apiKey);
const tutor = new Tutor(() => config.tutor, apiKey, events);
const anki = new Anki(
  () => config.anki,
  dict,
  sentence => translator.translate(sentence),
);
const startup = new Startup(ROOT, MANAGED);
const overlay = new Overlay({
  root: ROOT,
  config,
  ocr,
  dict,
  events,
  lookups,
  anki,
  tutor,
});

const server = createServer(
  {
    dataDir: DATA,
    version,
    config,
    ocr,
    dict,
    overlay,
    events,
    lookups,
    anki,
    apiKey,
    tutor,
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
  claudeRoutes,
  tutorRoutes,
);

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(
    e.code === 'EADDRINUSE'
      ? `Port ${config.port} is in use. Is Yomiberry already running?`
      : e,
  );
  shutdown(1);
});

server.listen(config.port, '127.0.0.1', () => {
  const appUrl = `http://localhost:${config.port}`;
  console.log(`Yomiberry running at ${appUrl}`);
  // Started by the tray launcher (maybe --background, so no window): the page would normally start the overlay,
  // but without a window nothing would, and the hotkeys and popups would stay dead.
  if (MANAGED) {
    try {
      overlay.start();
    } catch (e) {
      console.error('[overlay] could not start:', (e as Error).message);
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
// Run by the tray launcher: it quits the server by closing our stdin, and if the launcher dies the pipe closes too.
if (MANAGED) {
  process.stdin.on('end', () => shutdown());
  process.stdin.on('error', () => shutdown());
  process.stdin.resume();
}
