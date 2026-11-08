// The status chips in the app bar (text reader, dictionary, scene AI), refreshed from /api/status.
import type { StatusResponse } from '../../shared/api.ts';
import { esc, getJson } from '../lib/util.ts';
import type { DictPanel } from '../panels/dicts.ts';
import type { DictionaryPopup } from '../text/popup.ts';

const chip = (state: 'ok' | 'bad' | 'wait', text: string, title: string): string =>
  `<span class="chip ${state}" title="${esc(title)}"><span class="text">${esc(text)}</span></span>`;

export class StatusBar {
  readonly #el: HTMLElement;
  readonly #popup: DictionaryPopup;
  readonly #dicts: DictPanel;
  #status: StatusResponse | null = null;
  #dictPromptShown = false;

  constructor(el: HTMLElement, popup: DictionaryPopup, dicts: DictPanel) {
    this.#el = el;
    this.#popup = popup;
    this.#dicts = dicts;
  }

  /** Largest image side the text reader accepts (before the first status, no limit to speak of). */
  get maxDim(): number { return this.#status?.ocr.maxDim ?? 10000; }

  async refresh(): Promise<void> {
    let status: StatusResponse;
    try {
      status = await getJson<StatusResponse>('/api/status');
    } catch {
      this.#el.innerHTML = '<span class="bad">server not reachable</span>';
      return;
    }
    this.#status = status;
    const { ocr, dict, describe } = status;
    this.#popup.enabled = dict.loaded;
    this.#popup.ankiEnabled = status.anki.configured;
    this.#dicts.set(dict);
    if (this.#dicts.empty && !this.#dictPromptShown) { this.#dictPromptShown = true; this.#dicts.open(); } // first run: point straight at the fix
    this.#el.innerHTML = [
      ocr.ready ? chip('ok', 'Text reader', `${ocr.engine === 'meiki' ? 'MeikiOCR' : 'Windows text recognition'} is ready`)
        : ocr.error ? chip('bad', `Text reader: ${ocr.error}`, ocr.error)
          : chip('wait', 'Text reader starting', `Starting ${ocr.engine === 'meiki' ? 'MeikiOCR' : 'Windows text recognition'}`),
      dict.loaded ? chip('ok', 'Dictionary', dict.titles.join(', '))
        : dict.building.length ? chip('wait', 'Dictionary loading', 'Loading your dictionary')
          : chip('bad', 'No dictionary', 'Add one from Dictionaries to look up words'),
      describe.available ? chip('ok', 'Scene AI', `Scene descriptions use ${describe.model}`)
        : chip('bad', 'No API key', 'Set ANTHROPIC_API_KEY to describe scenes'),
    ].join('');
    if (!ocr.ready && !ocr.error) setTimeout(() => { void this.refresh(); }, 1000);
  }
}
