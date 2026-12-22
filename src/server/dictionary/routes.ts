// Dictionaries: add (upload a Yomitan zip, or download a default one), update, order and turn on/off, remove, their pictures, the
// popups' settings (what they show, their size), and lookups (words, and kanji). Progress and the installed list reach the page as `dict` events.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  DICT_NUMBER_RANGES,
  DICT_SWITCHES,
  POPUP_WIDTHS,
  errorMessage,
  isDictPref,
  type DictAddResponse,
  type DictOrderRequest,
  type DictSettings,
  type DictUpdateResponse,
  type KanjiResponse,
  type LookupResponse,
} from '../../shared/api.ts';
import { defaultDict } from '../../shared/default-dicts.ts';
import type { Routes } from '../http/context.ts';
import {
  HttpError,
  MIME,
  json,
  readJson,
  sendFile,
  upstream,
} from '../http/server.ts';
import { bool, idParam, intInRange, oneOf } from '../http/validate.ts';
import { popupEntries } from './display.ts';
import { defaultDownloadUrl, fetchIndex, isNewer } from './remote.ts';

/**
 * The uploaded zip's name if it can be saved as dict/<name> and cached as dict/.cache/<stem>/: any Windows-legal file name ending
 * in .zip. Yomitan dictionaries are often named like "[JA-EN] 研究社新和英大辞典 第５版 (GG5).zip", so brackets, Japanese and other
 * punctuation must pass. Throws a 400 for anything that could leave dict/ or that Windows cannot store.
 */
function zipFileName(raw: string): string {
  const name = path.basename(raw.replace(/\\/g, '/')).trim();
  if (!/\.zip$/i.test(name))
    throw new HttpError(400, 'Pick a Yomitan dictionary .zip file.');
  const stem = name.slice(0, -'.zip'.length);
  const ok =
    stem.trim() !== '' &&
    !stem.startsWith('.') && // ".zip" alone would name the cache folder itself
    !/[<>:"/\\|?*]/.test(name) && // Windows-illegal characters
    ![...name].some(c => c.charCodeAt(0) < 32) && // control characters
    !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(stem) && // reserved device names
    name.length <= 200;
  if (!ok)
    throw new HttpError(
      400,
      'That file name cannot be saved on Windows. Rename the .zip and try again.',
    );
  return name;
}

/** A dictionary that is downloading or loading can't be changed until it is done. */
function notBusy(dict: { isBuilding(id: string): boolean }, id: string): void {
  if (dict.isBuilding(id))
    throw new HttpError(
      409,
      `${id} is still loading. Try again when it is done.`,
    );
}

export const dictionaryRoutes: Routes = {
  // ?name=<file>.zip, the zip as the body. It is streamed to disk (Jitendex is far bigger than readBody's limit); the cache
  // then builds in a worker.
  'POST /api/dicts': async ({ dict }, req, res, url) => {
    const name = zipFileName(url.searchParams.get('name') ?? '');
    notBusy(dict, name);
    await pipeline(req, fs.createWriteStream(path.join(dict.dir, name)));
    json(res, 202, { id: name } satisfies DictAddResponse);
    void dict.install(name);
  },

  // ?id=: one of the default dictionaries (DEFAULT_DICTS): download its latest revision and install it.
  'POST /api/dicts/default': ({ dict }, _req, res, url) => {
    const id = defaultDict(idParam(url))?.id;
    if (!id) throw new HttpError(404, 'not a default dictionary');
    notBusy(dict, id);
    void dict.download(id, defaultDownloadUrl(id));
    json(res, 202, { id } satisfies DictAddResponse);
  },

  // ?id=: is there a newer revision of this dictionary? If so, it starts downloading.
  'POST /api/dicts/update': async ({ dict }, _req, res, url) => {
    const id = idParam(url);
    const source = dict.updateSource(id);
    if (!source)
      throw new HttpError(
        404,
        'This dictionary has no address to check for updates.',
      );
    notBusy(dict, id);
    await upstream(res, async () => {
      let latest;
      try {
        latest = await fetchIndex(source.indexUrl);
      } catch (e) {
        throw new Error(`Could not check for updates: ${errorMessage(e)}`);
      }
      const download = latest.downloadUrl ?? source.downloadUrl;
      const newer =
        latest.revision !== '' &&
        isNewer(latest.revision, source.revision) &&
        download !== undefined;
      if (newer) {
        console.log(
          `[dict] updating ${id} from ${source.revision} to ${latest.revision}`,
        );
        void dict.download(id, download);
      }
      return {
        status: newer ? 'updating' : 'current',
        revision: source.revision,
        latest: latest.revision,
      } satisfies DictUpdateResponse;
    });
  },

  // The panel's order and on/off switches, first shown first. A dictionary turned off is unloaded; one turned on loads again.
  'POST /api/dicts/order': async ({ dict }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof DictOrderRequest, unknown>>>(req);
    if (!Array.isArray(b.dicts) || !b.dicts.every(isDictPref))
      throw new HttpError(400, 'dicts must be a list of { id, enabled }');
    const prefs = b.dicts;
    const current = new Map(dict.items().map(d => [d.id, d.enabled]));
    for (const p of prefs)
      if (current.has(p.id) && current.get(p.id) !== p.enabled)
        notBusy(dict, p.id);
    dict.arrange(prefs);
    json(res, 200, dict.list());
  },

  'DELETE /api/dicts': ({ dict }, _req, res, url) => {
    const id = idParam(url);
    if (!dict.items().some(d => d.id === id))
      throw new HttpError(404, 'not installed');
    // Like turning it on or off: a download or load in progress would bring it back, or fail half way.
    notBusy(dict, id);
    dict.remove(id);
    json(res, 200, dict.list());
  },

  // ?id=&f=: a picture an entry shows (Jitendex's are AVIF), from the dictionary's cache.
  'GET /api/dicts/media': async ({ dict }, _req, res, url) => {
    const file = dict.mediaFile(idParam(url), url.searchParams.get('f') ?? '');
    if (!file || !MIME[path.extname(file).toLowerCase()]?.startsWith('image/'))
      throw new HttpError(404, 'not found');
    await sendFile(res, file, { 'Cache-Control': 'max-age=86400' });
  },

  'GET /api/dicts/settings': ({ config }, _req, res) =>
    json(res, 200, config.dictionary),

  // Any of the popup settings; the others are left as they are.
  'POST /api/dicts/settings': async (
    { config, saveConfig, events, overlay },
    req,
    res,
  ) => {
    const b = await readJson<Partial<Record<keyof DictSettings, unknown>>>(req);
    const next: DictSettings = { ...config.dictionary };
    for (const key of DICT_SWITCHES)
      if (b[key] !== undefined) next[key] = bool(key, b[key]);
    for (const [key, [min, max]] of Object.entries(DICT_NUMBER_RANGES) as [
      keyof typeof DICT_NUMBER_RANGES,
      readonly [number, number],
    ][])
      if (b[key] !== undefined) next[key] = intInRange(key, b[key], min, max);
    if (b.width !== undefined)
      next.width = oneOf('width', POPUP_WIDTHS, b.width);
    saveConfig({ dictionary: next });
    events.emit({ type: 'dict-settings', ...next });
    overlay.update('popupStyle');
    json(res, 200, next);
  },

  // ?q=text (the longest word at its start, deinflected), or ?q=term&exact=1[&r=reading] for a cross-reference's target.
  'GET /api/lookup': ({ config, dict }, _req, res, url) => {
    const found: LookupResponse = popupEntries(dict, config.dictionary, {
      q: url.searchParams.get('q') ?? '',
      exact: Boolean(url.searchParams.get('exact')),
      reading: url.searchParams.get('r') || undefined,
    });
    json(res, 200, found);
  },

  // ?c=食: one character from the kanji dictionaries (a click on a headword's kanji).
  'GET /api/kanji': ({ dict }, _req, res, url) => {
    const c = [...(url.searchParams.get('c') ?? '')][0] ?? '';
    json(res, 200, { entries: c ? dict.kanji(c) : [] } satisfies KanjiResponse);
  },
};
