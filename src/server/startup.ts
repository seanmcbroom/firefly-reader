// Start with Windows: a per-user Run value that launches the packaged app in the tray ("Firefly.exe" --background). The
// installer's "Start with Windows" task writes the same value. A source checkout has no Firefly.exe, so it cannot.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { StartupSettingsResponse } from '../shared/api.ts';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const VALUE = 'Firefly';

const reg = (...args: string[]): void => {
  execFileSync('reg', args, { stdio: 'ignore', windowsHide: true });
};

export class Startup {
  /** The tray launcher, when this server was started by it. */
  readonly #exe: string | null;

  /** `root` is the app folder (the launcher sits next to it); `managed` is whether the launcher started this server. */
  constructor(root: string, managed: boolean) {
    const exe = path.join(root, '..', 'Firefly.exe');
    this.#exe = managed && fs.existsSync(exe) ? exe : null;
  }

  /** Reads the registry each time, so a change made by the installer (or by hand) shows up. */
  settings(): StartupSettingsResponse {
    let enabled = true;
    try {
      reg('query', RUN_KEY, '/v', VALUE);
    } catch {
      enabled = false;
    }
    return { available: this.#exe !== null, enabled };
  }

  set(enabled: boolean): void {
    if (!this.#exe)
      throw new Error(
        'Only the installed or portable Firefly can start with Windows.',
      );
    if (enabled)
      reg(
        'add',
        RUN_KEY,
        '/v',
        VALUE,
        '/t',
        'REG_SZ',
        '/d',
        `"${this.#exe}" --background`,
        '/f',
      );
    else
      try {
        reg('delete', RUN_KEY, '/v', VALUE, '/f');
      } catch {
        /* there was none */
      }
  }
}
