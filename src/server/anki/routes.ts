// Anki: card settings, AnkiConnect status, checking, adding and opening cards, and the glossary backfill. A call
// AnkiConnect fails answers 502 with its message.
import {
  ankiConfigured,
  type Accepted,
  type AnkiAddResponse,
  type AnkiBackfillProgress,
  type AnkiCardRequest,
  type AnkiCheckRequest,
  type AnkiCheckResponse,
  type AnkiConfig,
  type AnkiFieldsResponse,
  type AnkiOpenRequest,
  type AnkiOpenResponse,
  type AnkiSettingsResponse,
  type AnkiWord,
} from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { HttpError, json, readJson, upstream } from '../http/server.ts';
import { bool, str, strList } from '../http/validate.ts';

const ankiSettings = (config: AnkiConfig): AnkiSettingsResponse => ({
  config,
  configured: ankiConfigured(config),
});

const isWord = (w: unknown): w is AnkiWord =>
  typeof (w as AnkiWord | null)?.term === 'string' &&
  typeof (w as AnkiWord).reading === 'string';

export const ankiRoutes: Routes = {
  'GET /api/anki/settings': ({ config }, _req, res) =>
    json(res, 200, ankiSettings(config.anki)),

  // Any of the card settings; the others are left as they are.
  'POST /api/anki/settings': async (
    { config, saveConfig, overlay, events },
    req,
    res,
  ) => {
    const b = await readJson<Partial<Record<keyof AnkiConfig, unknown>>>(req);
    const next: AnkiConfig = { ...config.anki };
    if (b.url !== undefined) {
      next.url = str('url', b.url);
      if (!/^https?:\/\//.test(next.url))
        throw new HttpError(400, 'url must start with http:// or https://');
    }
    if (b.deck !== undefined) next.deck = str('deck', b.deck);
    if (b.model !== undefined) next.model = str('model', b.model);
    if (b.allowDuplicates !== undefined)
      next.allowDuplicates = bool('allowDuplicates', b.allowDuplicates);
    if (b.compactGlossaries !== undefined)
      next.compactGlossaries = bool('compactGlossaries', b.compactGlossaries);
    if (b.tags !== undefined)
      next.tags = strList('tags', b.tags)
        .map(t => t.trim())
        .filter(Boolean);
    if (b.fields !== undefined) {
      const fields = b.fields as Record<string, unknown> | null;
      if (
        typeof fields !== 'object' ||
        fields === null ||
        !Object.values(fields).every(t => typeof t === 'string')
      )
        throw new HttpError(400, 'fields must map each field to a template');
      next.fields = fields as Record<string, string>;
    }
    saveConfig({ anki: next });
    overlay.update('ankiConfig');
    events.emit({ type: 'anki', configured: ankiConfigured(next) });
    json(res, 200, ankiSettings(next));
  },

  'GET /api/anki/status': async ({ anki }, _req, res) =>
    json(res, 200, await anki.status()),

  // ?model=: the fields of a note type.
  'GET /api/anki/fields': ({ anki }, _req, res, url) =>
    upstream(
      res,
      async () =>
        ({
          fields: await anki.fields(url.searchParams.get('model') ?? ''),
        }) satisfies AnkiFieldsResponse,
    ),

  'POST /api/anki/check': async ({ anki }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof AnkiCheckRequest, unknown>>>(req);
    if (!Array.isArray(b.entries) || !b.entries.every(isWord))
      throw new HttpError(400, 'entries must be a list of { term, reading }');
    const words = b.entries;
    await upstream(
      res,
      async () =>
        ({
          canAdd: await anki.canAdd(words),
        }) satisfies AnkiCheckResponse,
    );
  },

  'POST /api/anki/add': async ({ anki }, req, res) => {
    const card = await readJson<AnkiCardRequest>(req);
    if (
      typeof (card.entry as AnkiCardRequest['entry'] | null)?.term !== 'string'
    )
      throw new HttpError(400, 'entry is required');
    await upstream(
      res,
      async () =>
        ({
          noteId: await anki.add(card),
        }) satisfies AnkiAddResponse,
    );
  },

  // The word's card in Anki's browser.
  'POST /api/anki/open': async ({ anki }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof AnkiOpenRequest, unknown>>>(req);
    const { noteId } = b;
    if (!isWord(b)) throw new HttpError(400, 'term and reading are required');
    const target: AnkiOpenRequest = { term: b.term, reading: b.reading };
    if (noteId !== undefined) {
      if (!Number.isSafeInteger(noteId) || (noteId as number) <= 0)
        throw new HttpError(400, 'noteId must be a note id');
      target.noteId = noteId as number;
    }
    await upstream(
      res,
      async () =>
        ({ notes: await anki.open(target) }) satisfies AnkiOpenResponse,
    );
  },

  // Rebuilding the glossary of old cards: first counts (changes nothing), then the run, whose progress is the
  // `anki-backfill` event.
  'POST /api/anki/backfill/preview': ({ anki }, _req, res) =>
    upstream(res, () => anki.backfillPreview()),

  'POST /api/anki/backfill': ({ anki, events }, _req, res) => {
    if (anki.backfilling)
      throw new HttpError(409, 'A backfill is already running.');
    const emit = (p: AnkiBackfillProgress): void =>
      events.emit({ type: 'anki-backfill', ...p });
    void anki.backfill(emit).then(emit);
    json(res, 202, {} satisfies Accepted);
  },
};
