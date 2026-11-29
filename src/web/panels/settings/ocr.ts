// Settings > Text reader: the OCR engine, where MeikiOCR runs, its model set, whether it reads vertical text, and downloading
// its models when they are missing.
import {
  errorMessage,
  type OcrSettingsRequest,
  type OcrSettingsResponse,
  type ServerEvent,
} from '../../../shared/api.ts';
import {
  $,
  ENGINE_LABEL,
  api,
  flash,
  setChip,
  setNote,
  type ChipState,
} from '../../lib/util.ts';
import { load, save } from './section.ts';

const ENDPOINT = '/api/ocr/settings';

/** Does MeikiOCR still need setting up (its runtime or its models), while it is the chosen engine? */
const needsSetup = (s: OcrSettingsResponse): boolean =>
  s.engine === 'meiki' &&
  (!s.meiki.runtime || !s.meiki.installed || s.meiki.downloading);

/** The heading's chip: ready, starting, needs setup, or not working. */
function chipOf(s: OcrSettingsResponse): [ChipState, string, string] {
  const label = ENGINE_LABEL[s.engine];
  const where =
    s.engine !== 'meiki'
      ? ''
      : s.device === 'gpu' && !s.gpuFallback
        ? ' on the GPU'
        : ' on the CPU';
  if (s.ready) return ['ok', 'Ready', `${label} is ready${where}`];
  if (needsSetup(s)) {
    const m = s.meiki;
    const text = !m.runtime
      ? 'Needs setup'
      : m.downloading
        ? 'Downloading…'
        : 'Needs models';
    return ['wait', text, s.error ?? ''];
  }
  if (s.error) return ['bad', 'Not working', s.error];
  return ['wait', 'Starting…', `Starting ${label}${where}`];
}

export class OcrSection {
  readonly #engine = $<HTMLSelectElement>('#ocr-engine');
  readonly #device = $<HTMLSelectElement>('#ocr-device');
  readonly #deviceRow = $('#ocr-device-row');
  readonly #models = $<HTMLSelectElement>('#ocr-models');
  readonly #modelsRow = $('#ocr-models-row');
  readonly #vertical = $<HTMLInputElement>('#ocr-vertical');
  readonly #verticalRow = $('#ocr-vertical-row');
  readonly #chip = $('#ocr-chip');
  readonly #note = $('#ocr-state');
  /** The callout that offers MeikiOCR's models (or explains its missing runtime). */
  readonly #meiki = $('#ocr-meiki');
  readonly #meikiText = $('#ocr-meiki-note');
  readonly #progress = $('#ocr-progress');
  readonly #download = $<HTMLButtonElement>('#ocr-download');

  constructor() {
    this.#engine.addEventListener('change', () => {
      void this.#set({
        engine: this.#engine.value as OcrSettingsResponse['engine'],
      });
    });
    this.#device.addEventListener('change', () => {
      void this.#set({
        device: this.#device.value as OcrSettingsResponse['device'],
      });
    });
    this.#models.addEventListener('change', () => {
      void this.#set({
        models: this.#models.value as OcrSettingsResponse['models'],
      });
    });
    this.#vertical.addEventListener('change', () => {
      void this.#set({ vertical: this.#vertical.checked });
    });
    this.#download.addEventListener('click', () => {
      this.#download.disabled = true;
      this.#progress.textContent = 'Starting…';
      api(`/api/ocr/models`, { method: 'POST' }).catch((e: unknown) => {
        this.#download.disabled = false;
        this.#progress.textContent = '';
        flash(`Could not start the download: ${errorMessage(e)}`, true);
      });
    });
  }

  refresh(): Promise<void> {
    return load<OcrSettingsResponse>(ENDPOINT, s => this.#render(s));
  }

  /** The models' download, as it goes (the `ocr-models` event). */
  models(ev: Extract<ServerEvent, { type: 'ocr-models' }>): void {
    if (ev.error) this.#progress.textContent = ev.error;
    else if (ev.downloading) {
      this.#progress.textContent = `${ev.pct}%`;
      setChip(
        this.#chip,
        'wait',
        'Downloading…',
        'Downloading the MeikiOCR models',
      );
    } else void this.refresh();
  }

  async #set(patch: OcrSettingsRequest): Promise<void> {
    await save<OcrSettingsResponse>(
      ENDPOINT,
      patch,
      s => this.#render(s),
      'Could not switch',
    );
  }

  #render(s: OcrSettingsResponse): void {
    this.#engine.value = s.engine;
    this.#device.value = s.device;
    const meiki = s.engine === 'meiki';
    this.#deviceRow.hidden = !meiki;
    this.#models.value = s.models;
    this.#modelsRow.hidden = !meiki;
    this.#vertical.checked = s.vertical;
    this.#verticalRow.hidden = !meiki;
    // The download callout shows only while MeikiOCR is the chosen engine and not yet set up; it stands in for the error.
    const m = s.meiki;
    const setup = needsSetup(s);
    this.#meiki.hidden = !setup;
    this.#meikiText.textContent = !m.runtime
      ? 'MeikiOCR\'s runtime (onnxruntime-node) is missing. Reinstall Firefly, or run "npm install" in a source checkout, then restart.'
      : s.models === 'games'
        ? `MeikiOCR needs its models, about ${s.vertical ? 44 : 31} MB.`
        : "MeikiOCR's desktop models are missing. Reinstall Firefly, or set Models to Games.";
    // The desktop set comes only with Firefly: missing, it can't be downloaded.
    this.#download.hidden = s.models !== 'games';
    this.#download.disabled = !m.runtime || m.downloading;
    this.#progress.textContent = m.error ?? (m.downloading ? `${m.pct}%` : '');
    setChip(this.#chip, ...chipOf(s));
    // The note: what went wrong, or why a reader set to the GPU runs on the CPU.
    if (s.error && !s.ready && !setup) setNote(this.#note, s.error, 'bad');
    else
      setNote(
        this.#note,
        meiki && s.gpuFallback
          ? `The GPU couldn't be used, so it runs on the CPU: ${s.gpuFallback}`
          : '',
        'warn',
      );
  }
}
