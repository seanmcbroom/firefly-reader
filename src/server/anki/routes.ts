// Anki: card settings, AnkiConnect status, and checking / adding cards.
import type http from 'node:http';
import type {
  AnkiBackfillProgress,
  AnkiCardRequest,
  AnkiConfig,
  AnkiSettingsResponse,
} from '../../shared/api.ts';
import { updateConfig } from '../config.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';
import { ankiConfigured } from './anki.ts';

const ankiSettings = (config: AnkiConfig): AnkiSettingsResponse => ({
  config,
  configured: ankiConfigured(config),
});

/** Answer with what the AnkiConnect call returned, or a 502 with its error. */
async function upstream(
  res: http.ServerResponse,
  call: () => Promise<object>,
): Promise<void> {
  try {
    json(res, 200, await call());
  } catch (e) {
    json(res, 502, { error: (e as Error).message });
  }
}

export const ankiRoutes: Routes = {
  'GET /api/anki/settings': ({ config }, _req, res) =>
    json(res, 200, ankiSettings(config.anki)),

  'POST /api/anki/settings': async (
    { config, dataDir, overlay, events },
    req,
    res,
  ) => {
    const b = await readJson<Partial<AnkiConfig>>(req);
    const next: AnkiConfig = { ...config.anki };
    if (typeof b.url === 'string' && /^https?:\/\//.test(b.url))
      next.url = b.url;
    if (typeof b.deck === 'string') next.deck = b.deck;
    if (typeof b.model === 'string') next.model = b.model;
    if (typeof b.allowDuplicates === 'boolean')
      next.allowDuplicates = b.allowDuplicates;
    if (Array.isArray(b.tags))
      next.tags = b.tags
        .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
        .map(t => t.trim());
    if (b.fields && typeof b.fields === 'object') {
      next.fields = Object.fromEntries(
        Object.entries(b.fields).filter(
          (kv): kv is [string, string] => typeof kv[1] === 'string',
        ),
      );
    }
    updateConfig(config, dataDir, { anki: next });
    overlay.refreshAnki();
    events.emit({ type: 'anki', configured: ankiConfigured(next) });
    json(res, 200, ankiSettings(next));
  },

  'GET /api/anki/status': async ({ anki }, _req, res) =>
    json(res, 200, await anki.status()),

  'GET /api/anki/fields': ({ anki }, _req, res, url) =>
    upstream(res, async () => ({
      fields: await anki.fields(url.searchParams.get('model') ?? ''),
    })),

  'POST /api/anki/check': async ({ anki }, req, res) => {
    const b = await readJson<{ entries?: { term: string; reading: string }[] }>(
      req,
    );
    await upstream(res, async () => ({
      canAdd: await anki.canAdd(b.entries ?? []),
    }));
  },

  'POST /api/anki/add': async ({ anki }, req, res) => {
    const card = await readJson<AnkiCardRequest>(req);
    await upstream(res, async () => ({ noteId: await anki.add(card) }));
  },

  // Rebuilding the glossary of old cards: first counts (changes nothing), then the run, whose progress is an SSE event.
  'POST /api/anki/backfill/preview': ({ anki }, _req, res) =>
    upstream(res, () => anki.backfillPreview()),

  'POST /api/anki/backfill': ({ anki, events }, _req, res) => {
    if (anki.backfilling) {
      json(res, 409, { error: 'A backfill is already running.' });
      return;
    }
    const emit = (p: AnkiBackfillProgress): void =>
      events.emit({ type: 'anki-backfill', ...p });
    anki.backfill(emit).then(emit, (e: unknown) => {
      const p = (e as { progress?: AnkiBackfillProgress }).progress;
      emit({
        done: p?.done ?? 0,
        total: p?.total ?? 0,
        updated: p?.updated ?? 0,
        skipped: p?.skipped ?? 0,
        error: (e as Error).message,
      });
    });
    json(res, 202, { started: true });
  },
};
