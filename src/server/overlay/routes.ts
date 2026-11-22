// Desktop mode: start/stop the overlay helper, and its settings (free cursor, read strip height, the desktop hold key).
import {
  DESKTOP_KEYS,
  type OverlaySettingsResponse,
} from '../../shared/api.ts';
import { updateConfig, type Config } from '../config.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';

const overlaySettings = (config: Config): OverlaySettingsResponse => ({
  freeCursor: config.freeCursor,
  readHeight: config.readHeight,
  desktopKey: config.desktopKey,
  desktopKeyIgnore: config.desktopKeyIgnore,
});

/** "Game.exe, other" -> ["game.exe", "other.exe"]: program names as the helper compares them. */
function programNames(list: unknown[]): string[] | null {
  if (!list.every((n): n is string => typeof n === 'string')) return null;
  const names = list
    .map(n => n.trim().toLowerCase())
    .filter(Boolean)
    .map(n => (n.endsWith('.exe') ? n : `${n}.exe`));
  return names.every(n => /^[^\\/:*?"<>|]+$/.test(n))
    ? [...new Set(names)]
    : null;
}

export const overlayRoutes: Routes = {
  'POST /api/overlay': async ({ overlay }, req, res) => {
    const { enabled } = await readJson<{ enabled?: boolean }>(req);
    try {
      if (enabled) overlay.start();
      else overlay.stop();
    } catch (e) {
      return json(res, 500, { error: (e as Error).message });
    }
    json(res, 200, { running: overlay.running });
  },

  'GET /api/overlay/settings': ({ config }, _req, res) =>
    json(res, 200, overlaySettings(config)),

  'POST /api/overlay/settings': async (
    { config, dataDir, overlay },
    req,
    res,
  ) => {
    const b = await readJson<{
      freeCursor?: unknown;
      readHeight?: unknown;
      desktopKey?: unknown;
      desktopKeyIgnore?: unknown;
    }>(req);
    if (b.freeCursor !== undefined) {
      if (
        b.freeCursor !== 'auto' &&
        b.freeCursor !== 'always' &&
        b.freeCursor !== 'off'
      ) {
        return json(res, 400, {
          error: 'freeCursor must be "auto", "always" or "off"',
        });
      }
      updateConfig(config, dataDir, { freeCursor: b.freeCursor });
      overlay.setFreeCursor(b.freeCursor);
    }
    if (b.readHeight !== undefined) {
      if (
        typeof b.readHeight !== 'number' ||
        !Number.isInteger(b.readHeight) ||
        b.readHeight < 0 ||
        b.readHeight > 2000
      ) {
        return json(res, 400, {
          error: 'readHeight must be a whole number of pixels, 0 to 2000',
        });
      }
      updateConfig(config, dataDir, { readHeight: b.readHeight });
      overlay.setReadHeight(b.readHeight);
    }
    if (b.desktopKey !== undefined || b.desktopKeyIgnore !== undefined) {
      const key = DESKTOP_KEYS.find(k => k === b.desktopKey);
      if (b.desktopKey !== undefined && !key)
        return json(res, 400, {
          error: `desktopKey must be one of ${DESKTOP_KEYS.join(', ')}`,
        });
      const ignore =
        b.desktopKeyIgnore === undefined
          ? config.desktopKeyIgnore
          : Array.isArray(b.desktopKeyIgnore)
            ? programNames(b.desktopKeyIgnore as unknown[])
            : null;
      if (!ignore)
        return json(res, 400, {
          error: 'desktopKeyIgnore must be a list of program names',
        });
      updateConfig(config, dataDir, {
        desktopKey: key ?? config.desktopKey,
        desktopKeyIgnore: ignore,
      });
      overlay.setDesktopKey(config.desktopKey, config.desktopKeyIgnore);
    }
    json(res, 200, overlaySettings(config));
  },
};
