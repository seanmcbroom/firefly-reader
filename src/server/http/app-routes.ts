// App-wide routes: the status summary, the event stream, and settings shared by the page and the overlay helper.
import type {
  AboutResponse,
  Hotkeys,
  StatusResponse,
} from '../../shared/api.ts';
import { ankiConfigured } from '../anki/anki.ts';
import { updateConfig } from '../config.ts';
import type { Routes } from './context.ts';
import { json, readJson } from './server.ts';

export const appRoutes: Routes = {
  'GET /api/status': ({ config, ocr, dict, overlay, apiKey }, _req, res) => {
    const status: StatusResponse = {
      ocr: {
        ready: ocr.ready,
        error: ocr.error,
        maxDim: ocr.maxDim,
        engine: ocr.engine,
      },
      dict: {
        loaded: dict.loaded,
        titles: dict.titles,
        entries: dict.entryCount,
        ...dict.list(),
      },
      describe: { available: apiKey.available, model: config.describe.model },
      overlay: { running: overlay.running },
      anki: { configured: ankiConfigured(config.anki) },
    };
    json(res, 200, status);
  },

  'GET /api/about': ({ version }, _req, res) => {
    const about: AboutResponse = { version };
    json(res, 200, about);
  },

  'GET /api/events': ({ events }, _req, res) => events.subscribe(res),

  'GET /api/hotkeys': ({ config }, _req, res) => json(res, 200, config.hotkeys),

  'POST /api/hotkeys': async ({ config, dataDir, overlay }, req, res) => {
    const body = await readJson<Partial<Hotkeys>>(req);
    const next = { ...config.hotkeys };
    for (const k of Object.keys(next) as (keyof Hotkeys)[]) {
      const v = body[k];
      if (
        typeof v === 'string' &&
        /^((Ctrl|Alt|Shift)\+)*[A-Za-z0-9]+$/.test(v)
      )
        next[k] = v;
    }
    if (new Set(Object.values(next)).size !== Object.keys(next).length) {
      return json(res, 400, { error: 'Each action needs a different key.' });
    }
    updateConfig(config, dataDir, { hotkeys: next });
    overlay.setHotkeys(next);
    json(res, 200, next);
  },

  'POST /api/theme': async ({ config, dataDir, overlay }, req, res) => {
    const b = await readJson<{ theme?: unknown }>(req);
    if (
      b.theme !== 'auto' &&
      b.theme !== 'light' &&
      b.theme !== 'cocoa' &&
      b.theme !== 'dark' &&
      b.theme !== 'hanami'
    )
      return json(res, 400, {
        error: 'theme must be "auto", "light", "cocoa", "dark" or "hanami"',
      });
    updateConfig(config, dataDir, { theme: b.theme });
    overlay.setTheme(b.theme);
    json(res, 200, { theme: b.theme });
  },

  'GET /api/startup': ({ startup }, _req, res) =>
    json(res, 200, startup.settings()),

  'POST /api/startup': async ({ startup }, req, res) => {
    const b = await readJson<{ enabled?: unknown }>(req);
    if (typeof b.enabled !== 'boolean')
      return json(res, 400, { error: 'enabled must be true or false' });
    try {
      startup.set(b.enabled);
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
    json(res, 200, startup.settings());
  },
};
