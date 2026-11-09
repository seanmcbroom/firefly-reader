// Lookup history: list, record a lookup, remove one or all.
import type { LookupItem } from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';

export const lookupRoutes: Routes = {
  'GET /api/lookups': ({ lookups }, _req, res) =>
    json(res, 200, { items: lookups.list() } satisfies { items: LookupItem[] }),

  'POST /api/lookups': async ({ lookups, events }, req, res) => {
    const w = await readJson<{
      term?: unknown;
      reading?: unknown;
      gloss?: unknown;
    }>(req);
    if (typeof w.term !== 'string' || !w.term)
      return json(res, 400, { error: 'term is required' });
    const item = lookups.record({
      term: w.term,
      reading: typeof w.reading === 'string' ? w.reading : '',
      gloss: typeof w.gloss === 'string' ? w.gloss : '',
    });
    if (item) events.emit({ type: 'lookup', item });
    json(res, 200, { recorded: item !== null });
  },

  'DELETE /api/lookups': ({ lookups, events }, _req, res, url) => {
    const key = url.searchParams.get('key');
    if (key) lookups.remove(key);
    else lookups.clear();
    events.emit(
      key ? { type: 'lookups-removed', key } : { type: 'lookups-removed' },
    );
    json(res, 200, { items: lookups.list() } satisfies { items: LookupItem[] });
  },
};
