// Credits sheet, opened from the line at the bottom of Settings; also shows the app's version in both places.
import type { AboutResponse } from '../../shared/api.ts';
import { $, getJson } from '../lib/util.ts';
import { registerSheet, toggleSheet } from './sheets.ts';

export class AboutPanel {
  readonly #panel = $('#about-panel');
  #loaded = false;

  constructor() {
    const opener = $('#btn-credits');
    registerSheet(this.#panel, opener);
    opener.addEventListener('click', () => {
      toggleSheet(this.#panel);
    });
    void this.#showVersion();
  }

  async #showVersion(): Promise<void> {
    if (this.#loaded) return;
    try {
      const { version } = await getJson<AboutResponse>('/api/about');
      for (const el of document.querySelectorAll('.app-version'))
        el.textContent = version;
      this.#loaded = true;
    } catch {
      /* server unreachable: the version stays blank */
    }
  }
}
