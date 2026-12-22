// The Settings sheet: one section per heading, each in its own module (text reader, hold to read, dictionary popup, Anki,
// startup), and the update line at the bottom. Opening the sheet loads every section again; server events update the ones they concern. A section's
// status is the chip in its heading, and its .note line shows only when something needs doing.
import type { ServerEvent } from '../../../shared/api.ts';
import { $ } from '../../lib/util.ts';
import { registerSheet } from '../sheets.ts';
import { AnkiSection } from './anki.ts';
import { HoldSection } from './hold.ts';
import { OcrSection } from './ocr.ts';
import { PopupSection } from './popup.ts';
import { StartupSection } from './startup.ts';
import { UpdateLine } from './update.ts';

/** The server events Settings shows. */
type SettingsEvent = Extract<
  ServerEvent,
  { type: 'ocr' | 'dict-settings' | 'anki-backfill' | 'update' }
>;

export class SettingsPanel {
  readonly #ocr = new OcrSection();
  readonly #hold = new HoldSection();
  readonly #popup = new PopupSection();
  readonly #anki = new AnkiSection();
  readonly #startup = new StartupSection();
  readonly #update = new UpdateLine();

  constructor() {
    registerSheet($('#settings-panel'), $('#btn-settings'), {
      onOpen: () => this.refresh(),
    });
  }

  /** Load every section again. */
  refresh(): void {
    for (const section of [
      this.#ocr,
      this.#hold,
      this.#popup,
      this.#startup,
      this.#anki,
    ])
      void section.refresh();
  }

  apply(ev: SettingsEvent): void {
    switch (ev.type) {
      case 'ocr':
        void this.#ocr.refresh();
        break;
      case 'dict-settings':
        this.#popup.render(ev);
        break;
      case 'anki-backfill':
        this.#anki.backfillProgress(ev);
        break;
      case 'update':
        this.#update.apply(ev);
        break;
    }
  }
}
