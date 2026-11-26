// Lookup history: list, record a lookup (the page's popup; the helper's are recorded by overlay.ts), remove one or all.
// Each recorded lookup reaches the page as a `lookup` event (main.ts).
import type {
  LookupRecordRequest,
  LookupRecordResponse,
  LookupsResponse,
} from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';
import { str } from '../http/validate.ts';

export const lookupRoutes: Routes = {
  'GET /api/lookups': ({ lookups }, _req, res) =>
    json(res, 200, { items: lookups.list() } satisfies LookupsResponse),

  'POST /api/lookups': async ({ lookups }, req, res) => {
    const w =
      await readJson<Partial<Record<keyof LookupRecordRequest, unknown>>>(req);
    const item = lookups.record({
      term: str('term', w.term, true),
      reading: typeof w.reading === 'string' ? w.reading : '',
      gloss: typeof w.gloss === 'string' ? w.gloss : '',
    });
    json(res, 200, { recorded: item !== null } satisfies LookupRecordResponse);
  },

  // ?key=term|reading removes one word; no key clears the history.
  'DELETE /api/lookups': ({ lookups, events }, _req, res, url) => {
    const key = url.searchParams.get('key');
    if (key) lookups.remove(key);
    else lookups.clear();
    events.emit(
      key ? { type: 'lookups-removed', key } : { type: 'lookups-removed' },
    );
    json(res, 200, { items: lookups.list() } satisfies LookupsResponse);
  },
};
