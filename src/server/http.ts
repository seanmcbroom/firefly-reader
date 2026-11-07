import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { DescribeRequest, Hotkeys, StatusResponse } from '../shared/api.ts';
import { saveConfig, type Config } from './config.ts';
import { describeAvailable, describeScene } from './describe.ts';
import type { Dictionary } from './dictionary.ts';
import type { Events } from './events.ts';
import type { OcrWorker } from './ocr.ts';
import type { Overlay } from './overlay.ts';

export interface AppContext {
  /** Repo root, where config.json lives. */
  root: string;
  config: Config;
  ocr: OcrWorker;
  dict: Dictionary;
  overlay: Overlay;
  events: Events;
  /** URL prefix -> directory for static files, e.g. { '/': 'static', '/dist/': 'dist' } */
  staticDirs: Record<string, string>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.map': 'application/json',
};

function readBody(req: http.IncomingMessage, limit = 25 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function serveStatic(res: http.ServerResponse, pathname: string, dirs: Record<string, string>): void {
  // Longest matching prefix wins.
  const prefix = Object.keys(dirs).sort((a, b) => b.length - a.length).find((p) => pathname.startsWith(p));
  const dir = prefix && dirs[prefix];
  if (dir && prefix) {
    const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(prefix.length));
    const file = path.normalize(path.join(dir, rel));
    if (file.startsWith(dir + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
      return;
    }
  }
  res.writeHead(404);
  res.end('not found');
}

export function createServer(ctx: AppContext): http.Server {
  const { config, ocr, dict, overlay } = ctx;

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const route = `${req.method} ${url.pathname}`;

    switch (route) {
      case 'GET /api/status': {
        const status: StatusResponse = {
          ocr: { ready: ocr.ready, error: ocr.error, maxDim: ocr.maxDim },
          dict: { loaded: dict.loaded, titles: dict.titles, entries: dict.entryCount },
          describe: { available: describeAvailable(), model: config.describe.model },
          overlay: { running: overlay.running },
        };
        return json(res, 200, status);
      }
      case 'GET /api/events':
        return ctx.events.subscribe(res);
      case 'POST /api/overlay': {
        const { enabled } = JSON.parse((await readBody(req)).toString('utf8')) as { enabled?: boolean };
        try {
          if (enabled) overlay.start();
          else overlay.stop();
        } catch (e) {
          return json(res, 500, { error: (e as Error).message });
        }
        return json(res, 200, { running: overlay.running });
      }
      case 'POST /api/ocr': {
        const result = await ocr.recognize(await readBody(req));
        return json(res, 'error' in result ? 500 : 200, result);
      }
      case 'GET /api/hotkeys':
        return json(res, 200, config.hotkeys);
      case 'POST /api/hotkeys': {
        const body = JSON.parse((await readBody(req)).toString('utf8')) as Partial<Hotkeys>;
        const next = { ...config.hotkeys };
        for (const k of Object.keys(next) as (keyof Hotkeys)[]) {
          const v = body[k];
          if (typeof v === 'string' && /^((Ctrl|Alt|Shift)\+)*[A-Za-z0-9]+$/.test(v)) next[k] = v;
        }
        if (new Set(Object.values(next)).size !== Object.keys(next).length) {
          return json(res, 400, { error: 'Each action needs a different key.' });
        }
        config.hotkeys = next;
        saveConfig(ctx.root, { hotkeys: next });
        overlay.setHotkeys(next);
        return json(res, 200, next);
      }
      case 'GET /api/lookup':
        return json(res, 200, dict.lookup(url.searchParams.get('q') ?? ''));
      case 'POST /api/describe': {
        const body = JSON.parse((await readBody(req)).toString('utf8')) as DescribeRequest;
        try {
          return json(res, 200, await describeScene(body, config.describe));
        } catch (e) {
          const message = (e as Error).message;
          console.error('[describe]', message);
          return json(res, 500, { error: message });
        }
      }
      default:
        if (req.method === 'GET') return serveStatic(res, url.pathname, ctx.staticDirs);
        return json(res, 404, { error: 'not found' });
    }
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: (e as Error).message });
    });
  });
}
