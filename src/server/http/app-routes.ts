// App-wide routes: the status summary, the event stream, and settings shared by the page and the overlay helper (hotkeys,
// theme, start with Windows), and updating the app.
import {
  THEME_MODES,
  ankiConfigured,
  errorMessage,
  type AboutResponse,
  type Hotkeys,
  type StartupRequest,
  type StatusResponse,
  type ThemeRequest,
} from '../../shared/api.ts';
import type { Routes } from './context.ts';
import {
  HttpError,
  json,
  readJson,
  requireOwnPage,
  upstream,
} from './server.ts';
import { bool, oneOf } from './validate.ts';

/** A key combo as the page writes it ("Ctrl+Shift+F8", "Alt+Backquote"); see Hotkeys in src/shared/api.ts. */
const COMBO = /^((Ctrl|Alt|Shift)\+)*[A-Za-z0-9]+$/;

export const appRoutes: Routes = {
  'GET /api/status': ({ config, ocr, dict }, _req, res) => {
    const status: StatusResponse = {
      ocr: ocr.status(),
      dict: { loaded: dict.loaded, titles: dict.titles, ...dict.list() },
      anki: { configured: ankiConfigured(config.anki) },
    };
    json(res, 200, status);
  },

  'GET /api/about': ({ version }, _req, res) =>
    json(res, 200, { version } satisfies AboutResponse),

  // Asks GitHub, so only when the user clicks.
  'GET /api/update': ({ updater }, _req, res) =>
    upstream(res, () => updater.check()),

  // It runs an installer: not for another website's page to start.
  'POST /api/update': ({ updater }, req, res) => {
    requireOwnPage(req);
    let started: boolean;
    try {
      started = updater.start();
    } catch (e) {
      throw new HttpError(400, errorMessage(e)); // a portable copy or a source checkout
    }
    if (!started) throw new HttpError(409, 'The update is on its way.');
    json(res, 202, {});
  },

  'GET /api/events': ({ events }, _req, res) => events.subscribe(res),

  'GET /api/hotkeys': ({ config }, _req, res) => json(res, 200, config.hotkeys),

  // Any of the hotkeys; the others keep theirs. Every action needs its own key.
  'POST /api/hotkeys': async ({ config, saveConfig, overlay }, req, res) => {
    const b = await readJson<Partial<Record<keyof Hotkeys, unknown>>>(req);
    const next = { ...config.hotkeys };
    for (const k of Object.keys(next) as (keyof Hotkeys)[]) {
      const v = b[k];
      if (v === undefined) continue;
      if (typeof v !== 'string' || !COMBO.test(v))
        throw new HttpError(400, `${k} must be a key combo like "Alt+Q"`);
      next[k] = v;
    }
    if (new Set(Object.values(next)).size !== Object.keys(next).length)
      throw new HttpError(400, 'Each action needs a different key.');
    saveConfig({ hotkeys: next });
    overlay.update('hotkeys');
    json(res, 200, next);
  },

  'POST /api/theme': async ({ saveConfig, overlay }, req, res) => {
    const b = await readJson<Partial<Record<keyof ThemeRequest, unknown>>>(req);
    const theme = oneOf('theme', THEME_MODES, b.theme);
    saveConfig({ theme });
    overlay.update('theme');
    json(res, 200, { theme } satisfies ThemeRequest);
  },

  'GET /api/startup': ({ startup }, _req, res) =>
    json(res, 200, startup.settings()),

  'POST /api/startup': async ({ startup }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof StartupRequest, unknown>>>(req);
    const enabled = bool('enabled', b.enabled);
    try {
      startup.set(enabled);
    } catch (e) {
      throw new HttpError(400, errorMessage(e)); // a source checkout has no Firefly.exe to start
    }
    json(res, 200, startup.settings());
  },
};
