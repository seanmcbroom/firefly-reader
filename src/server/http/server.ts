// The HTTP server: one route table merged from each feature's routes.ts, static files for everything else.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { errorMessage } from '../../shared/api.ts';
import type { AppContext, Routes } from './context.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.map': 'application/json',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

export function readBody(
  req: http.IncomingMessage,
  limit = 25 * 1024 * 1024,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Parse the request body as JSON. The shape is not checked: handlers validate what they use. */
export async function readJson<T>(req: http.IncomingMessage): Promise<T> {
  return JSON.parse((await readBody(req)).toString('utf8')) as T;
}

export function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/** `prefixes` is the keys of `dirs`, longest first, so the longest matching prefix wins. */
function serveStatic(
  res: http.ServerResponse,
  pathname: string,
  dirs: Record<string, string>,
  prefixes: string[],
): void {
  const prefix = prefixes.find(p => pathname.startsWith(p));
  const dir = prefix === undefined ? undefined : dirs[prefix];
  if (prefix !== undefined && dir) {
    const rel =
      pathname === '/'
        ? 'index.html'
        : decodeURIComponent(pathname.slice(prefix.length));
    const file = path.normalize(path.join(dir, rel));
    if (
      file.startsWith(dir + path.sep) &&
      fs.statSync(file, { throwIfNoEntry: false })?.isFile()
    ) {
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      });
      fs.createReadStream(file).pipe(res);
      return;
    }
  }
  res.writeHead(404);
  res.end('not found');
}

export function createServer(
  ctx: AppContext,
  ...tables: Routes[]
): http.Server {
  const routes: Routes = {};
  for (const table of tables) {
    for (const [key, handler] of Object.entries(table)) {
      if (key in routes) throw new Error(`route ${key} is defined twice`);
      routes[key] = handler;
    }
  }
  const prefixes = Object.keys(ctx.staticDirs).sort(
    (a, b) => b.length - a.length,
  );

  async function handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const handler = routes[`${req.method} ${url.pathname}`];
    if (handler) return handler(ctx, req, res, url);
    if (req.method === 'GET')
      return serveStatic(res, url.pathname, ctx.staticDirs, prefixes);
    return json(res, 404, { error: 'not found' });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      console.error('[http]', e);
      if (!res.headersSent) json(res, 500, { error: errorMessage(e) });
    });
  });
}
