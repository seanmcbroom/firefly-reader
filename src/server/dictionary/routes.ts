// Dictionaries: list, add (upload a Yomitan zip), remove, and look a word up.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { DictsResponse } from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { json } from '../http/server.ts';

/**
 * The uploaded zip's name if it can be saved as dict/<name> and cached as dict/.cache/<stem>/: any Windows-legal file name ending
 * in .zip. Yomitan dictionaries are often named like "[JA-EN] 研究社新和英大辞典 第５版 (GG5).zip", so brackets, Japanese and other
 * punctuation must pass. Returns null for anything that could leave dict/ or that Windows cannot store.
 */
export function zipFileName(raw: string): string | null {
  const name = path.basename(raw.replace(/\\/g, '/')).trim();
  const stem = name.slice(0, -'.zip'.length);
  if (!/\.zip$/i.test(name) || !stem.trim() || stem.startsWith('.')) return null; // ".zip" alone would name the cache folder itself
  if (/[<>:"/\\|?*]/.test(name) || [...name].some((c) => c.charCodeAt(0) < 32)) return null; // Windows-illegal or control characters
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(stem)) return null; // reserved device names
  return name.length <= 200 ? name : null;
}

export const dictionaryRoutes: Routes = {
  'GET /api/dicts': ({ dict }, _req, res) => {
    const list: DictsResponse = { items: dict.items(), building: dict.building() };
    json(res, 200, list);
  },

  'POST /api/dicts': async ({ dict }, req, res, url) => {
    // The zip is streamed to disk (Jitendex is far bigger than readBody's limit); the cache then builds in a worker.
    const raw = url.searchParams.get('name') ?? '';
    if (!/\.zip$/i.test(raw.trim())) return json(res, 400, { error: 'Pick a Yomitan dictionary .zip file.' });
    const name = zipFileName(raw);
    if (!name) return json(res, 400, { error: 'That file name cannot be saved on Windows. Rename the .zip and try again.' });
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
  },

  'DELETE /api/dicts': ({ dict }, _req, res, url) => {
    const id = path.basename(url.searchParams.get('id') ?? '');
    if (!dict.items().some((d) => d.id === id)) return json(res, 404, { error: 'not installed' });
    dict.remove(id);
    json(res, 200, { items: dict.items(), building: dict.building() } satisfies DictsResponse);
  },

  'GET /api/lookup': ({ dict, lookups }, _req, res, url) => {
    const found = dict.lookup(url.searchParams.get('q') ?? '');
    found.entries = lookups.annotate(found.entries);
    json(res, 200, found);
  },
};
