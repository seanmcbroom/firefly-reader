// The HTTP server: one route table merged from each feature's routes.ts, static files for everything else. Also the helpers
// every handler uses: reading a JSON body, answering JSON or a file, and the error a handler throws to answer 4xx.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { errorMessage } from '../../shared/api.ts';
import type { AppContext, Routes } from './context.ts';

/** Content types of the files the server sends: the page's own, and dictionary pictures. */
export const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** Thrown by a handler (or the validators in validate.ts) to answer `status` with `{ error: message }`. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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
        reject(new HttpError(413, 'The request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * The request body as a JSON object (400 if it is anything else). Its fields are not checked: handlers validate what they use,
 * so `T` describes what may be there (usually `Partial<Record<keyof Request, unknown>>`).
 */
export async function readJson<T extends object>(
  req: http.IncomingMessage,
): Promise<T> {
  let body: unknown;
  try {
    body = JSON.parse((await readBody(req)).toString('utf8'));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'The request is not valid JSON.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new HttpError(400, 'The request must be a JSON object.');
  return body as T;
}

/**
 * Refuse a request another website's page sent (browsers name the page's address in Origin on every POST). Ours, and programs
 * that aren't browsers, pass.
 */
export function requireOwnPage(req: http.IncomingMessage): void {
  const { origin, host } = req.headers;
  if (origin !== undefined && origin !== `http://${host}`)
    throw new HttpError(403, 'Only the Firefly window can do this.');
}

export function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/** Answer with what `call` returns, or a 502 with its error: for calls to another service (AnkiConnect, a website). */
export async function upstream(
  res: http.ServerResponse,
  call: () => Promise<object>,
): Promise<void> {
  let out: object;
  try {
    out = await call();
  } catch (e) {
    return json(res, 502, { error: errorMessage(e) });
  }
  json(res, 200, out);
}

/** Send a file (404 if it can't be opened). A client that goes away half way is not an error. */
export async function sendFile(
  res: http.ServerResponse,
  file: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<void> {
  const stream = fs.createReadStream(file);
  try {
    await new Promise((resolve, reject) => {
      stream.once('open', resolve);
      stream.once('error', reject);
    });
  } catch {
    return json(res, 404, { error: 'not found' });
  }
  res.writeHead(200, {
    'Content-Type':
      MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    ...headers,
  });
  await pipeline(stream, res).catch(() => undefined);
}

/** The file for `pathname` under the longest matching prefix of `dirs` (index.html for "/"), or null. */
function staticFile(
  pathname: string,
  dirs: Record<string, string>,
  prefixes: string[],
): string | null {
  const prefix = prefixes.find(p => pathname.startsWith(p));
  const dir = prefix === undefined ? undefined : dirs[prefix];
  if (prefix === undefined || !dir) return null;
  const rel =
    pathname === '/'
      ? 'index.html'
      : decodeURIComponent(pathname.slice(prefix.length));
  const file = path.normalize(path.join(dir, rel));
  return file.startsWith(dir + path.sep) &&
    fs.statSync(file, { throwIfNoEntry: false })?.isFile()
    ? file
    : null;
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
  // Longest first, so the longest matching prefix wins.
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
    const file =
      req.method === 'GET'
        ? staticFile(url.pathname, ctx.staticDirs, prefixes)
        : null;
    if (file) return sendFile(res, file);
    json(res, 404, { error: 'not found' });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (e instanceof HttpError) {
        if (!res.headersSent) json(res, e.status, { error: e.message });
        return;
      }
      console.error('[http]', e);
      if (!res.headersSent) json(res, 500, { error: errorMessage(e) });
    });
  });
}
