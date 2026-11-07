import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import { Dictionary } from './dictionary.ts';
import { Events } from './events.ts';
import { createServer } from './http.ts';
import { OcrWorker } from './ocr.ts';
import { Overlay } from './overlay.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const config = loadConfig(ROOT);

const dict = new Dictionary();
dict.loadDir(path.join(ROOT, 'dict'));
if (!dict.loaded) console.log('[dict] no dictionary loaded (put a Yomitan .zip in ./dict)');

const ocr = new OcrWorker(path.join(ROOT, 'scripts', 'ocr.ps1'), config.ocrLanguage);
ocr.start();

const events = new Events();
const overlay = new Overlay({ root: ROOT, config, ocr, dict, events });

const server = createServer({
  root: ROOT,
  config,
  ocr,
  dict,
  overlay,
  events,
  staticDirs: {
    '/': path.join(ROOT, 'static'),
    '/dist/': path.join(ROOT, 'dist'),
  },
});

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
  overlay.stop();
  ocr.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
