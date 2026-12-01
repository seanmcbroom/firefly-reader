// Settings > Hold to read (Desktop mode): how much of the screen a read on the desktop takes (games are always read whole:
// the helper tells them apart), and unlocking the cursor in games that lock it.
// The desktop hold key, saved with these, is set in the Hotkeys sheet (panels/keys.ts).
import type { OverlaySettings } from '../../../shared/api.ts';
import { $ } from '../../lib/util.ts';
import { load, save } from './section.ts';

const ENDPOINT = '/api/overlay/settings';

export class HoldSection {
  readonly #readHeight = $<HTMLSelectElement>('#read-height');
  readonly #freeCursor = $<HTMLSelectElement>('#free-cursor');

  constructor() {
    this.#readHeight.addEventListener('change', () => {
      void this.#save({ readHeight: Number(this.#readHeight.value) });
    });
    this.#freeCursor.addEventListener('change', () => {
      void this.#save({
        freeCursor: this.#freeCursor.value as OverlaySettings['freeCursor'],
      });
    });
  }

  refresh(): Promise<void> {
    return load<OverlaySettings>(ENDPOINT, o => this.#render(o));
  }

  async #save(patch: Partial<OverlaySettings>): Promise<void> {
    await save<OverlaySettings>(ENDPOINT, patch, o => this.#render(o));
  }

  #render(o: OverlaySettings): void {
    this.#freeCursor.value = o.freeCursor;
    this.#readHeight.value = String(o.readHeight);
  }
}
