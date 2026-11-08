import fs from 'node:fs';
import http from 'node:http';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import type { AnkiCardRequest, AnkiConfig, AnkiSettingsResponse, DescribeRequest, OcrSettingsResponse, DictsResponse, Hotkeys, LookupItem, StatusResponse } from '../../shared/api.ts';
import { ankiConfigured, type Anki } from '../anki/anki.ts';
import { saveConfig, type Config } from '../config.ts';
import { describeAvailable, describeScene } from '../describe/describe.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import type { Events } from '../events.ts';
import type { LookupStore } from '../lookups/store.ts';
import type { OcrManager } from '../ocr/manager.ts';
import type { Overlay } from '../overlay/overlay.ts';

export interface AppContext {
  /** Repo root, where config.json lives. */
  root: string;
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

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.map': 'application/json',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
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
  const { config, ocr, dict, overlay, lookups, anki } = ctx;

  async function ocrSettings(): Promise<OcrSettingsResponse> {
    return { engine: ocr.name === 'meiki' ? 'meiki' : 'windows', ready: ocr.ready, error: ocr.error, meiki: await ocr.meikiStatus() };
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const route = `${req.method} ${url.pathname}`;

    switch (route) {
      case 'GET /api/status': {
        const status: StatusResponse = {
          ocr: { ready: ocr.ready, error: ocr.error, maxDim: ocr.maxDim, engine: ocr.name },
          dict: { loaded: dict.loaded, titles: dict.titles, entries: dict.entryCount, items: dict.items(), building: dict.building() },
          describe: { available: describeAvailable(), model: config.describe.model },
          overlay: { running: overlay.running },
          anki: { configured: ankiConfigured(config.anki) },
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
      case 'GET /api/dicts': {
        const list: DictsResponse = { items: dict.items(), building: dict.building() };
        return json(res, 200, list);
      }
      case 'POST /api/dicts': {
        // The zip is streamed to disk (Jitendex is far bigger than readBody's limit); the cache then builds in a worker.
        const name = path.basename(url.searchParams.get('name') ?? '');
        if (!/^[\w .()-]+\.zip$/i.test(name)) return json(res, 400, { error: 'Pick a Yomitan dictionary .zip file.' });
        if (dict.isBuilding(name)) return json(res, 409, { error: `${name} is already being added.` });
        const dest = path.join(dict.dir, name);
        fs.mkdirSync(dict.dir, { recursive: true });
        await pipeline(req, fs.createWriteStream(dest));
        res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ id: name }));
        dict.add(name).catch((e: unknown) => {
          console.error(`[dict] failed to add ${name}: ${(e as Error).message}`);
          fs.rmSync(dest, { force: true }); // don't leave a broken zip to fail again on every start
        });
        return;
      }
      case 'DELETE /api/dicts': {
        const id = path.basename(url.searchParams.get('id') ?? '');
        if (!dict.items().some((d) => d.id === id)) return json(res, 404, { error: 'not installed' });
        dict.remove(id);
        return json(res, 200, { items: dict.items(), building: dict.building() } satisfies DictsResponse);
      }
      case 'GET /api/overlay/settings':
        return json(res, 200, { freeCursor: config.freeCursor, readHeight: config.readHeight });
      case 'POST /api/overlay/settings': {
        const b = JSON.parse((await readBody(req)).toString('utf8')) as { freeCursor?: unknown; readHeight?: unknown };
        if (b.freeCursor !== undefined) {
          if (b.freeCursor !== 'auto' && b.freeCursor !== 'always' && b.freeCursor !== 'off') return json(res, 400, { error: 'freeCursor must be "auto", "always" or "off"' });
          config.freeCursor = b.freeCursor;
          saveConfig(ctx.root, { freeCursor: b.freeCursor });
          overlay.setFreeCursor(b.freeCursor);
        }
        if (b.readHeight !== undefined) {
          if (typeof b.readHeight !== 'number' || !Number.isInteger(b.readHeight) || b.readHeight < 0 || b.readHeight > 2000) return json(res, 400, { error: 'readHeight must be a whole number of pixels, 0 to 2000' });
          config.readHeight = b.readHeight;
          saveConfig(ctx.root, { readHeight: b.readHeight });
          overlay.setReadHeight(b.readHeight);
        }
        return json(res, 200, { freeCursor: config.freeCursor, readHeight: config.readHeight });
      }
      case 'POST /api/theme': {
        const b = JSON.parse((await readBody(req)).toString('utf8')) as { theme?: unknown };
        if (b.theme !== 'auto' && b.theme !== 'light' && b.theme !== 'dark') return json(res, 400, { error: 'theme must be "auto", "light" or "dark"' });
        config.theme = b.theme;
        saveConfig(ctx.root, { theme: b.theme });
        overlay.setTheme(b.theme);
        return json(res, 200, { theme: b.theme });
      }
      case 'GET /api/ocr/settings':
        return json(res, 200, await ocrSettings());
      case 'POST /api/ocr/settings': {
        const b = JSON.parse((await readBody(req)).toString('utf8')) as { engine?: unknown };
        if (b.engine !== 'windows' && b.engine !== 'meiki') return json(res, 400, { error: 'engine must be "windows" or "meiki"' });
        ocr.use(b.engine);
        config.ocrEngine = b.engine;
        saveConfig(ctx.root, { ocrEngine: b.engine });
        ctx.events.emit({ type: 'ocr-engine', engine: b.engine });
        return json(res, 200, await ocrSettings());
      }
      case 'POST /api/ocr/models': {
        // Download in the background; progress arrives as ocr-models events.
        const emit = (): void => {
          void ocr.meikiStatus().then((m) => ctx.events.emit({ type: 'ocr-models', downloading: m.downloading, pct: m.pct, ...(m.error ? { error: m.error } : {}) }));
        };
        void ocr.downloadMeikiModels(emit);
        res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
        return void res.end('{}');
      }
      case 'GET /api/anki/settings':
        return json(res, 200, { config: config.anki, configured: ankiConfigured(config.anki) } satisfies AnkiSettingsResponse);
      case 'POST /api/anki/settings': {
        const b = JSON.parse((await readBody(req)).toString('utf8')) as Partial<AnkiConfig>;
        const next: AnkiConfig = { ...config.anki };
        if (typeof b.url === 'string' && /^https?:\/\//.test(b.url)) next.url = b.url;
        if (typeof b.deck === 'string') next.deck = b.deck;
        if (typeof b.model === 'string') next.model = b.model;
        if (typeof b.allowDuplicates === 'boolean') next.allowDuplicates = b.allowDuplicates;
        if (Array.isArray(b.tags)) next.tags = b.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim());
        if (b.fields && typeof b.fields === 'object') {
          next.fields = Object.fromEntries(Object.entries(b.fields).filter((kv): kv is [string, string] => typeof kv[1] === 'string'));
        }
        config.anki = next;
        saveConfig(ctx.root, { anki: next });
        overlay.refreshAnki();
        ctx.events.emit({ type: 'anki', configured: ankiConfigured(next) });
        return json(res, 200, { config: next, configured: ankiConfigured(next) } satisfies AnkiSettingsResponse);
      }
      case 'GET /api/anki/status':
        return json(res, 200, await anki.status());
      case 'GET /api/anki/fields': {
        try {
          return json(res, 200, { fields: await anki.fields(url.searchParams.get('model') ?? '') });
        } catch (e) {
          return json(res, 502, { error: (e as Error).message });
        }
      }
      case 'POST /api/anki/check': {
        const b = JSON.parse((await readBody(req)).toString('utf8')) as { entries?: { term: string; reading: string }[] };
        try {
          return json(res, 200, { canAdd: await anki.canAdd(b.entries ?? []) });
        } catch (e) {
          return json(res, 502, { error: (e as Error).message });
        }
      }
      case 'POST /api/anki/add': {
        const card = JSON.parse((await readBody(req)).toString('utf8')) as AnkiCardRequest;
        try {
          return json(res, 200, { noteId: await anki.add(card) });
        } catch (e) {
          return json(res, 502, { error: (e as Error).message });
        }
      }
      case 'GET /api/lookup': {
        const found = dict.lookup(url.searchParams.get('q') ?? '');
        found.entries = lookups.annotate(found.entries);
        return json(res, 200, found);
      }
      case 'GET /api/lookups':
        return json(res, 200, { items: lookups.list() } satisfies { items: LookupItem[] });
      case 'POST /api/lookups': {
        const w = JSON.parse((await readBody(req)).toString('utf8')) as { term?: unknown; reading?: unknown; gloss?: unknown };
        if (typeof w.term !== 'string' || !w.term) return json(res, 400, { error: 'term is required' });
        const item = lookups.record({ term: w.term, reading: typeof w.reading === 'string' ? w.reading : '', gloss: typeof w.gloss === 'string' ? w.gloss : '' });
        if (item) ctx.events.emit({ type: 'lookup', item });
        return json(res, 200, { recorded: item !== null });
      }
      case 'DELETE /api/lookups': {
        const key = url.searchParams.get('key');
        if (key) lookups.remove(key); else lookups.clear();
        ctx.events.emit(key ? { type: 'lookups-removed', key } : { type: 'lookups-removed' });
        return json(res, 200, { items: lookups.list() } satisfies { items: LookupItem[] });
      }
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
