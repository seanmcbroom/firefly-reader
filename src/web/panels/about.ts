// Credits sheet, opened from the line at the bottom of Settings; also shows the app's version in both places.
import type { AboutResponse } from '../../shared/api.ts';
import { $, api } from '../lib/util.ts';
import { registerSheet } from './sheets.ts';

export class AboutPanel {
  constructor() {
    registerSheet($('#about-panel'), $('#btn-credits'));
    void this.#showVersion();
  }

  async #showVersion(): Promise<void> {
    try {
      const { version } = await api<AboutResponse>('/api/about');
      for (const el of document.querySelectorAll('.app-version'))
        el.textContent = version;
    } catch {
      /* server unreachable: the version stays blank */
    }
  }
}
