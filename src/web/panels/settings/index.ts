// The Settings sheet: one section per heading, each in its own module (text reader, hold to read, dictionary popup, Anki, scene
// description, startup). Opening the sheet loads every section again; server events update the ones they concern. A section's
// status is the chip in its heading, and its .note line shows only when something needs doing.
import type { ServerEvent } from '../../../shared/api.ts';
import { $ } from '../../lib/util.ts';
import { registerSheet } from '../sheets.ts';
import { AnkiSection } from './anki.ts';
import { ClaudeSection } from './claude.ts';
import { HoldSection } from './hold.ts';
import { OcrSection } from './ocr.ts';
import { PopupSection } from './popup.ts';
import { StartupSection } from './startup.ts';

/** The server events Settings shows. */
type SettingsEvent = Extract<
  ServerEvent,
  { type: 'ocr' | 'ocr-models' | 'dict-settings' | 'anki-backfill' }
>;

export class SettingsPanel {
  readonly #ocr = new OcrSection();
  readonly #hold = new HoldSection();
  readonly #popup = new PopupSection();
  readonly #anki = new AnkiSection();
  readonly #claude = new ClaudeSection();
  readonly #startup = new StartupSection();

  constructor() {
    registerSheet($('#settings-panel'), $('#btn-settings'), {
      onOpen: () => this.refresh(),
    });
  }

  /** Called after the Claude API key is saved or removed (the scene description UI shows or hides with it). */
  set onApiKeyChanged(f: () => void) {
    this.#claude.onChanged = f;
  }

  /** Load every section again. */
  refresh(): void {
    for (const section of [
      this.#ocr,
      this.#hold,
      this.#popup,
      this.#claude,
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
      case 'ocr-models':
        this.#ocr.models(ev);
        break;
      case 'dict-settings':
        this.#popup.render(ev);
        break;
      case 'anki-backfill':
        this.#anki.backfillProgress(ev);
        break;
    }
  }
}
