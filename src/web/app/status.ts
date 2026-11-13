// The status chips in the app bar (text reader, dictionary), refreshed from /api/status; also shows or hides the scene
// description UI according to whether a Claude API key is set.
import {
  DEFAULT_MAX_DIM,
  type AnkiState,
  type StatusResponse,
} from '../../shared/api.ts';
import { ENGINE_LABEL, esc, getJson } from '../lib/util.ts';
import type { DictPanel } from '../panels/dicts.ts';
import type { DictionaryPopup } from '../text/popup.ts';

/** While the text reader starts, the chips are re-checked this often. */
const STARTING_POLL_MS = 1000;

const chip = (
  state: 'ok' | 'bad' | 'wait',
  text: string,
  title: string,
): string =>
  `<span class="chip ${state}" title="${esc(title)}"><span class="text">${esc(text)}</span></span>`;

export class StatusBar {
  /** Called with the Anki state of each status: whether entries get a + and whether card clips are recorded. */
  onAnki: ((s: AnkiState) => void) | null = null;
  readonly #el: HTMLElement;
  readonly #popup: DictionaryPopup;
  readonly #dicts: DictPanel;
  #status: StatusResponse | null = null;
  #dictPromptShown = false;
  /** The pending re-check while the text reader starts: one, however many times refresh() is called meanwhile. */
  #recheck = 0;

  constructor(el: HTMLElement, popup: DictionaryPopup, dicts: DictPanel) {
    this.#el = el;
    this.#popup = popup;
    this.#dicts = dicts;
  }

  /** Largest image side the text reader accepts (before the first status, no limit to speak of). */
  get maxDim(): number {
    return this.#status?.ocr.maxDim ?? DEFAULT_MAX_DIM;
  }

  /** Fetch /api/status and redraw the chips (again shortly while the text reader is starting). */
  async refresh(): Promise<void> {
    clearTimeout(this.#recheck);
    this.#recheck = 0;
    let status: StatusResponse;
    try {
      status = await getJson<StatusResponse>('/api/status');
    } catch {
      this.#el.innerHTML = chip(
        'bad',
        'Server not reachable',
        'Is Yomiberry still running?',
      );
      return;
    }
    this.#status = status;
    const { ocr, dict, describe } = status;
    this.#popup.enabled = dict.loaded;
    this.onAnki?.(status.anki);
    this.#dicts.set(dict);
    if (this.#dicts.empty && !this.#dictPromptShown) {
      this.#dictPromptShown = true;
      this.#dicts.open();
    } // first run: point straight at the fix
    const engine = ENGINE_LABEL[ocr.engine];
    this.#el.innerHTML = [
      ocr.ready
        ? chip('ok', 'Text reader', `${engine} is ready`)
        : ocr.error
          ? chip('bad', `Text reader: ${ocr.error}`, ocr.error)
          : chip('wait', 'Text reader starting', `Starting ${engine}`),
      dict.loaded
        ? chip('ok', 'Dictionary', dict.titles.join(', '))
        : dict.building.length
          ? chip('wait', 'Dictionary loading', 'Loading your dictionary')
          : chip(
              'bad',
              'No dictionary',
              'Download Jitendex (free) or add your own from Dictionaries to look up words',
            ),
    ].join('');
    // Scene descriptions need a Claude API key; without one nothing about them is shown (see body.no-ai in style.css).
    document.body.classList.toggle('no-ai', !describe.available);
    if (!ocr.ready && !ocr.error && !this.#recheck)
      this.#recheck = window.setTimeout(() => {
        void this.refresh();
      }, STARTING_POLL_MS);
  }
}
