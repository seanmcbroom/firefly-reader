// Composition root: builds the services, hands them and the route tables to the HTTP server, opens the app window.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Anki } from './anki/anki.ts';
import { ankiRoutes } from './anki/routes.ts';
import { loadConfig } from './config.ts';
import { describeRoutes } from './describe/routes.ts';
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
import { OcrWorker } from './ocr/windows.ts';
import { Overlay } from './overlay/overlay.ts';
import { overlayRoutes } from './overlay/routes.ts';

// ROOT holds the app files; DATA holds the user's config.json, data/ and dict/. They are the same folder in a dev
// checkout; the packaged launcher passes --data %APPDATA%\Blueberry.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dataArg = process.argv.indexOf('--data');
const DATA = dataArg >= 0 && process.argv[dataArg + 1] ? path.resolve(process.argv[dataArg + 1]!) : ROOT;
fs.mkdirSync(path.join(DATA, 'dict'), { recursive: true });
const config = loadConfig(DATA);

const modelDir = path.join(ROOT, 'models', 'meiki');
const ocr = new OcrManager(new OcrWorker(path.join(ROOT, 'native', 'ocr.ps1'), config.ocrLanguage), new MeikiOcr(modelDir), modelDir, config.ocrEngine);
ocr.start();

const events = new Events();

const dict = new Dictionary(path.join(DATA, 'dict'));
dict.onChange = (error) => events.emit({ type: 'dict', items: dict.items(), building: dict.building(), ...(error ? { error } : {}) });
void dict.loadDir().then(() => {
  if (!dict.loaded) console.log('[dict] no dictionary installed: add a Yomitan .zip from the Dictionaries panel in the app');
});
const lookups = new LookupStore(path.join(DATA, 'data', 'lookups.json'));
const anki = new Anki(() => config.anki);
const overlay = new Overlay({ root: ROOT, config, ocr, dict, events, lookups, anki });

const server = createServer({
  root: ROOT,
  dataDir: DATA,
  config,
  ocr,
  dict,
  overlay,
  events,
  lookups,
  anki,
  staticDirs: {
    '/': path.join(ROOT, 'static'),
    '/dist/': path.join(ROOT, 'dist'),
  },
}, appRoutes, ocrRoutes, dictionaryRoutes, lookupRoutes, ankiRoutes, overlayRoutes, describeRoutes);

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${config.port} is in use. Is Blueberry already running?` : e);
  overlay.stop();
  ocr.stop();
  process.exit(1);
});

server.listen(config.port, '127.0.0.1', () => {
  const appUrl = `http://localhost:${config.port}`;
  console.log(`Blueberry running at ${appUrl}`);
  if (config.openBrowser && !process.argv.includes('--no-browser')) {
    spawn('cmd.exe', ['/c', 'start', '', 'msedge', `--app=${appUrl}`], {
      detached: true, stdio: 'ignore', windowsHide: true,
    }).unref();
  }
});

function shutdown(): void {
  lookups.flush();
  overlay.stop();
  ocr.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Run by the tray launcher: it quits the server by closing our stdin, and if the launcher dies the pipe closes too.
if (process.argv.includes('--managed')) {
  process.stdin.on('end', shutdown);
  process.stdin.on('error', shutdown);
  process.stdin.resume();
}
