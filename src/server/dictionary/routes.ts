// Dictionaries: list, add (upload a Yomitan zip, or download Jitendex), update, order and turn on/off, remove, the popups'
// settings (what they show, their size), and lookups.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  JITENDEX_ID,
  type DictPref,
  type DictSettings,
  type DictUpdateResponse,
  type PopupWidth,
} from '../../shared/api.ts';
import { updateConfig } from '../config.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';
import { trimForDisplay } from './jitendex.ts';
import { fetchIndex, isNewer, jitendexDownloadUrl } from './remote.ts';

/** Content types of the pictures a dictionary can show. */
const MEDIA_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/**
 * The uploaded zip's name if it can be saved as dict/<name> and cached as dict/.cache/<stem>/: any Windows-legal file name ending
 * in .zip. Yomitan dictionaries are often named like "[JA-EN] 研究社新和英大辞典 第５版 (GG5).zip", so brackets, Japanese and other
 * punctuation must pass. Returns null for anything that could leave dict/ or that Windows cannot store.
 */
function zipFileName(raw: string): string | null {
  const name = path.basename(raw.replace(/\\/g, '/')).trim();
  const stem = name.slice(0, -'.zip'.length);
  if (!/\.zip$/i.test(name) || !stem.trim() || stem.startsWith('.'))
    return null; // ".zip" alone would name the cache folder itself
  if (/[<>:"/\\|?*]/.test(name) || [...name].some(c => c.charCodeAt(0) < 32))
    return null; // Windows-illegal or control characters
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(stem)) return null; // reserved device names
  return name.length <= 200 ? name : null;
}

/** The popup's number settings and their allowed ranges (the page offers a few steps inside them). */
const NUMBER_SETTINGS = [
  ['textSize', 50, 200],
  ['maxHeight', 20, 95],
  ['entries', 1, 10],
] as const;
const POPUP_WIDTHS: PopupWidth[] = ['narrow', 'normal', 'wide'];

const isPref = (p: unknown): p is DictPref =>
  typeof p === 'object' &&
  p !== null &&
  typeof (p as DictPref).id === 'string' &&
  typeof (p as DictPref).enabled === 'boolean';

export const dictionaryRoutes: Routes = {
  'GET /api/dicts': ({ dict }, _req, res) => json(res, 200, dict.list()),

  'POST /api/dicts': async ({ dict }, req, res, url) => {
    // The zip is streamed to disk (Jitendex is far bigger than readBody's limit); the cache then builds in a worker.
    const raw = url.searchParams.get('name') ?? '';
    if (!/\.zip$/i.test(raw.trim()))
      return json(res, 400, { error: 'Pick a Yomitan dictionary .zip file.' });
    const name = zipFileName(raw);
    if (!name)
      return json(res, 400, {
        error:
          'That file name cannot be saved on Windows. Rename the .zip and try again.',
      });
    if (dict.isBuilding(name))
      return json(res, 409, { error: `${name} is already being added.` });
    const dest = path.join(dict.dir, name);
    fs.mkdirSync(dict.dir, { recursive: true });
    await pipeline(req, fs.createWriteStream(dest));
    json(res, 202, { id: name });
    dict.add(name).catch((e: unknown) => {
      console.error(`[dict] failed to add ${name}: ${(e as Error).message}`);
      fs.rmSync(dest, { force: true }); // don't leave a broken zip to fail again on every start
    });
  },

  // The default dictionary: download the latest Jitendex and install it. Progress arrives as `dict` events.
  'POST /api/dicts/jitendex': ({ dict }, _req, res) => {
    if (dict.isBuilding(JITENDEX_ID))
      return json(res, 409, { error: 'Jitendex is already being downloaded.' });
    json(res, 202, { id: JITENDEX_ID });
    void jitendexDownloadUrl()
      .then(url => dict.download(JITENDEX_ID, url))
      .catch((e: unknown) =>
        console.error(
          `[dict] Jitendex download failed: ${(e as Error).message}`,
        ),
      );
  },

  // Is there a newer revision of this dictionary? If so, it starts downloading (progress as `dict` events).
  'POST /api/dicts/update': async ({ dict }, _req, res, url) => {
    const id = path.basename(url.searchParams.get('id') ?? '');
    const source = dict.updateSource(id);
    if (!source)
      return json(res, 404, {
        error: 'This dictionary has no address to check for updates.',
      });
    if (dict.isBuilding(id))
      return json(res, 409, {
        error: 'This dictionary is already being updated.',
      });
    let latest;
    try {
      latest = await fetchIndex(source.indexUrl);
    } catch (e) {
      return json(res, 502, {
        error: `Could not check for updates: ${(e as Error).message}`,
      });
    }
    const download = latest.downloadUrl ?? source.downloadUrl;
    const newer = Boolean(
      latest.revision && isNewer(latest.revision, source.revision) && download,
    );
    json(res, 200, {
      status: newer ? 'updating' : 'current',
      revision: source.revision,
      latest: latest.revision,
    } satisfies DictUpdateResponse);
    if (newer && download) {
      console.log(
        `[dict] updating ${id} from ${source.revision} to ${latest.revision}`,
      );
      dict
        .download(id, download)
        .catch((e: unknown) =>
          console.error(
            `[dict] update of ${id} failed: ${(e as Error).message}`,
          ),
        );
    }
  },

  // The panel's order and on/off switches: { dicts: [{ id, enabled }, …] }, first shown first. A dictionary turned off is
  // unloaded; one turned on loads again (progress as `dict` events).
  'POST /api/dicts/order': async ({ dict }, req, res) => {
    const b = await readJson<{ dicts?: unknown }>(req);
    if (!Array.isArray(b.dicts) || !b.dicts.every((p: unknown) => isPref(p))) {
      return json(res, 400, {
        error: 'dicts must be a list of { id, enabled }',
      });
    }
    const wanted = b.dicts;
    const current = new Map(dict.items().map(d => [d.id, d.enabled]));
    const busy = wanted.find(
      p =>
        current.has(p.id) &&
        current.get(p.id) !== p.enabled &&
        dict.isBuilding(p.id),
    );
    if (busy)
      return json(res, 409, {
        error: `${busy.id} is still loading. Try again when it is done.`,
      });
    dict.arrange(wanted);
    json(res, 200, dict.list());
  },

  'DELETE /api/dicts': ({ dict }, _req, res, url) => {
    const id = path.basename(url.searchParams.get('id') ?? '');
    if (!dict.items().some(d => d.id === id))
      return json(res, 404, { error: 'not installed' });
    // Like turning it on or off: a download or load in progress would bring it back, or fail half way.
    if (dict.isBuilding(id))
      return json(res, 409, {
        error: `${id} is still loading. Try again when it is done.`,
      });
    dict.remove(id);
    json(res, 200, dict.list());
  },

  // A picture an entry shows (Jitendex's are AVIF), from the dictionary's cache.
  'GET /api/dicts/media': ({ dict }, _req, res, url) => {
    const file = dict.mediaFile(
      path.basename(url.searchParams.get('id') ?? ''),
      url.searchParams.get('f') ?? '',
    );
    const type = file && MEDIA_TYPES[path.extname(file).toLowerCase()];
    if (!file || !type) return json(res, 404, { error: 'not found' });
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'max-age=86400',
    });
    fs.createReadStream(file).pipe(res);
  },

  'GET /api/dicts/settings': ({ config }, _req, res) =>
    json(res, 200, config.dictionary),

  'POST /api/dicts/settings': async (
    { config, dataDir, events, overlay },
    req,
    res,
  ) => {
    const b = await readJson<Partial<Record<keyof DictSettings, unknown>>>(req);
    const next: DictSettings = { ...config.dictionary };
    for (const key of ['examples', 'forms', 'furigana', 'pitch'] as const) {
      if (b[key] === undefined) continue;
      if (typeof b[key] !== 'boolean')
        return json(res, 400, { error: `${key} must be true or false` });
      next[key] = b[key];
    }
    for (const [key, min, max] of NUMBER_SETTINGS) {
      const v = b[key];
      if (v === undefined) continue;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
        return json(res, 400, {
          error: `${key} must be a whole number from ${min} to ${max}`,
        });
      }
      next[key] = v;
    }
    if (b.width !== undefined) {
      if (!POPUP_WIDTHS.includes(b.width as PopupWidth))
        return json(res, 400, {
          error: `width must be ${POPUP_WIDTHS.join(', ')}`,
        });
      next.width = b.width as PopupWidth;
    }
    updateConfig(config, dataDir, { dictionary: next });
    events.emit({ type: 'dict-settings', ...next });
    overlay.setPopupStyle(next);
    json(res, 200, next);
  },

  // ?q=text (longest match, deinflected), or ?q=term&exact=1[&r=reading] for a cross-reference's target.
  'GET /api/lookup': ({ config, dict, lookups }, _req, res, url) => {
    const q = url.searchParams.get('q') ?? '';
    const found = url.searchParams.get('exact')
      ? dict.lookupExact(q, url.searchParams.get('r') || undefined)
      : dict.lookup(q);
    found.entries = trimForDisplay(
      lookups.annotate(found.entries),
      config.dictionary,
    ).slice(0, config.dictionary.entries);
    json(res, 200, found);
  },
};
