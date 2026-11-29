// The status chips in the app bar (text reader, dictionary), drawn from /api/status. What else follows the status (the
// popup's switches, the Dictionaries panel, the scene description UI) is handed it through onStatus, in main.ts.
import { DEFAULT_MAX_DIM, type StatusResponse } from '../../shared/api.ts';
import { escapeHtml } from '../../shared/html.ts';
import { ENGINE_LABEL, api, type ChipState } from '../lib/util.ts';

const chip = (state: ChipState, text: string, title: string): string =>
  `<span class="chip ${state}" title="${escapeHtml(title)}"><span class="text">${escapeHtml(text)}</span></span>`;

export class StatusBar {
  /** Called with every status fetched. */
  onStatus: ((status: StatusResponse) => void) | null = null;

  readonly #el: HTMLElement;
  #status: StatusResponse | null = null;

  constructor(el: HTMLElement) {
    this.#el = el;
  }

  /** Largest image side the text reader accepts (before the first status, no limit to speak of). */
  get maxDim(): number {
    return this.#status?.ocr.maxDim ?? DEFAULT_MAX_DIM;
  }

  /** Can scenes be described (is there a Claude API key)? */
  get aiAvailable(): boolean {
    return this.#status?.describe.available ?? false;
  }

  /** Fetch /api/status and redraw the chips. The server's `ocr` and `dict` events call this again when the state moves on. */
  async refresh(): Promise<void> {
    let status: StatusResponse;
    try {
      status = await api<StatusResponse>('/api/status');
    } catch {
      this.#el.innerHTML = chip(
        'bad',
        'Server not reachable',
        'Is Firefly still running?',
      );
      return;
    }
    this.#status = status;
    const { ocr, dict } = status;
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
    this.onStatus?.(status);
  }
}
