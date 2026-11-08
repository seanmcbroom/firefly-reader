// Anki: card settings, AnkiConnect status, and checking / adding cards.
import type { AnkiCardRequest, AnkiConfig, AnkiSettingsResponse } from '../../shared/api.ts';
import { saveConfig } from '../config.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';
import { ankiConfigured } from './anki.ts';

export const ankiRoutes: Routes = {
  'GET /api/anki/settings': ({ config }, _req, res) =>
    json(res, 200, { config: config.anki, configured: ankiConfigured(config.anki) } satisfies AnkiSettingsResponse),

  'POST /api/anki/settings': async (ctx, req, res) => {
    const { config, overlay } = ctx;
    const b = await readJson<Partial<AnkiConfig>>(req);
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
    saveConfig(ctx.dataDir, { anki: next });
    overlay.refreshAnki();
    ctx.events.emit({ type: 'anki', configured: ankiConfigured(next) });
    json(res, 200, { config: next, configured: ankiConfigured(next) } satisfies AnkiSettingsResponse);
  },

  'GET /api/anki/status': async ({ anki }, _req, res) => json(res, 200, await anki.status()),

  'GET /api/anki/fields': async ({ anki }, _req, res, url) => {
    try {
      json(res, 200, { fields: await anki.fields(url.searchParams.get('model') ?? '') });
    } catch (e) {
      json(res, 502, { error: (e as Error).message });
    }
  },

  'POST /api/anki/check': async ({ anki }, req, res) => {
    const b = await readJson<{ entries?: { term: string; reading: string }[] }>(req);
    try {
      json(res, 200, { canAdd: await anki.canAdd(b.entries ?? []) });
    } catch (e) {
      json(res, 502, { error: (e as Error).message });
    }
  },

  'POST /api/anki/add': async ({ anki }, req, res) => {
    const card = await readJson<AnkiCardRequest>(req);
    try {
      json(res, 200, { noteId: await anki.add(card) });
    } catch (e) {
      json(res, 502, { error: (e as Error).message });
    }
  },
};
