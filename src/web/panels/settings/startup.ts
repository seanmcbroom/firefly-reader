// Settings > Startup: start with Windows (only the installed or portable Firefly.exe can be started by Windows).
import type {
  StartupRequest,
  StartupSettingsResponse,
} from '../../../shared/api.ts';
import { $ } from '../../lib/util.ts';
import { load, save } from './section.ts';

const ENDPOINT = '/api/startup';

export class StartupSection {
  readonly #box = $<HTMLInputElement>('#start-with-windows');
  readonly #note = $('#startup-note');

  constructor() {
    this.#box.addEventListener('change', () => {
      void this.#set(this.#box.checked);
    });
  }

  refresh(): Promise<void> {
    return load<StartupSettingsResponse>(ENDPOINT, s => this.#render(s));
  }

  async #set(enabled: boolean): Promise<void> {
    const saved = await save<StartupSettingsResponse>(
      ENDPOINT,
      { enabled } satisfies StartupRequest,
      s => this.#render(s),
      'Could not change startup',
    );
    if (!saved) void this.refresh(); // show what Windows actually has
  }

  #render(s: StartupSettingsResponse): void {
    this.#box.checked = s.enabled;
    this.#box.disabled = !s.available;
    this.#note.hidden = s.available;
  }
}
