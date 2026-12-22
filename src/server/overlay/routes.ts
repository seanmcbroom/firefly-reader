// Desktop mode: start/stop the overlay helper, and its settings (free cursor, the desktop read strip, the desktop hold key).
import {
  DESKTOP_KEYS,
  FREE_CURSOR_MODES,
  READ_HEIGHT_MAX,
  type OverlayListenRequest,
  type OverlayRequest,
  type OverlayResponse,
  type OverlaySettings,
} from '../../shared/api.ts';
import type { Config } from '../config.ts';
import type { Routes } from '../http/context.ts';
import { HttpError, json, readJson } from '../http/server.ts';
import { bool, intInRange, oneOf, strList } from '../http/validate.ts';

const overlaySettings = (config: Config): OverlaySettings => ({
  freeCursor: config.freeCursor,
  readHeight: config.readHeight,
  desktopKey: config.desktopKey,
  desktopKeyIgnore: config.desktopKeyIgnore,
});

/** [" Game.exe", "other"] -> ["game.exe", "other.exe"]: program names as the helper compares them. */
function programNames(list: string[]): string[] {
  const names = list
    .map(n => n.trim().toLowerCase())
    .filter(Boolean)
    .map(n => (n.endsWith('.exe') ? n : `${n}.exe`));
  if (!names.every(n => /^[^\\/:*?"<>|]+$/.test(n)))
    throw new HttpError(
      400,
      'desktopKeyIgnore must be a list of program names',
    );
  return [...new Set(names)];
}

export const overlayRoutes: Routes = {
  'POST /api/overlay': async ({ overlay }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof OverlayRequest, unknown>>>(req);
    if (bool('enabled', b.enabled)) overlay.start();
    else overlay.stop();
    json(res, 200, { running: overlay.running } satisfies OverlayResponse);
  },

  // The Hotkeys sheet waits for a new hold key: only the helper sees a controller's buttons.
  'POST /api/overlay/listen': async ({ overlay }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof OverlayListenRequest, unknown>>>(req);
    overlay.listen(bool('on', b.on));
    json(res, 200, { running: overlay.running } satisfies OverlayResponse);
  },

  'GET /api/overlay/settings': ({ config }, _req, res) =>
    json(res, 200, overlaySettings(config)),

  // Any of the settings; the others are left as they are.
  'POST /api/overlay/settings': async (
    { config, saveConfig, overlay },
    req,
    res,
  ) => {
    const b =
      await readJson<Partial<Record<keyof OverlaySettings, unknown>>>(req);
    const patch: Partial<OverlaySettings> = {};
    if (b.freeCursor !== undefined)
      patch.freeCursor = oneOf('freeCursor', FREE_CURSOR_MODES, b.freeCursor);
    if (b.readHeight !== undefined)
      patch.readHeight = intInRange(
        'readHeight',
        b.readHeight,
        0,
        READ_HEIGHT_MAX,
      );
    if (b.desktopKey !== undefined)
      patch.desktopKey = oneOf('desktopKey', DESKTOP_KEYS, b.desktopKey);
    if (b.desktopKeyIgnore !== undefined)
      patch.desktopKeyIgnore = programNames(
        strList('desktopKeyIgnore', b.desktopKeyIgnore),
      );
    saveConfig(patch);
    if (patch.freeCursor) overlay.update('freeCursor');
    if (patch.readHeight !== undefined) overlay.update('readArea');
    if (patch.desktopKey || patch.desktopKeyIgnore)
      overlay.update('desktopKey');
    json(res, 200, overlaySettings(config));
  },
};
