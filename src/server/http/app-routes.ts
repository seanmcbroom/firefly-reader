// App-wide routes: the status summary, the event stream, and settings shared by the page and the overlay helper.
import type { Hotkeys, StatusResponse } from '../../shared/api.ts';
import { ankiConfigured } from '../anki/anki.ts';
import { saveConfig } from '../config.ts';
import { describeAvailable } from '../describe/describe.ts';
import type { Routes } from './context.ts';
import { json, readJson } from './server.ts';

export const appRoutes: Routes = {
  'GET /api/status': ({ config, ocr, dict, overlay }, _req, res) => {
    const status: StatusResponse = {
      ocr: { ready: ocr.ready, error: ocr.error, maxDim: ocr.maxDim, engine: ocr.name },
      dict: { loaded: dict.loaded, titles: dict.titles, entries: dict.entryCount, items: dict.items(), building: dict.building() },
      describe: { available: describeAvailable(), model: config.describe.model },
      overlay: { running: overlay.running },
      anki: { configured: ankiConfigured(config.anki) },
    };
    json(res, 200, status);
  },

  'GET /api/events': ({ events }, _req, res) => events.subscribe(res),

  'GET /api/hotkeys': ({ config }, _req, res) => json(res, 200, config.hotkeys),

  'POST /api/hotkeys': async (ctx, req, res) => {
    const { config, overlay } = ctx;
    const body = await readJson<Partial<Hotkeys>>(req);
    const next = { ...config.hotkeys };
    for (const k of Object.keys(next) as (keyof Hotkeys)[]) {
      const v = body[k];
      if (typeof v === 'string' && /^((Ctrl|Alt|Shift)\+)*[A-Za-z0-9]+$/.test(v)) next[k] = v;
    }
    if (new Set(Object.values(next)).size !== Object.keys(next).length) {
      return json(res, 400, { error: 'Each action needs a different key.' });
    }
    config.hotkeys = next;
    saveConfig(ctx.dataDir, { hotkeys: next });
    overlay.setHotkeys(next);
    json(res, 200, next);
  },

  'POST /api/theme': async (ctx, req, res) => {
    const b = await readJson<{ theme?: unknown }>(req);
    if (b.theme !== 'auto' && b.theme !== 'light' && b.theme !== 'dark') return json(res, 400, { error: 'theme must be "auto", "light" or "dark"' });
    ctx.config.theme = b.theme;
    saveConfig(ctx.dataDir, { theme: b.theme });
    ctx.overlay.setTheme(b.theme);
    json(res, 200, { theme: b.theme });
  },
};
