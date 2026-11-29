// Settings > Text reader: the OCR engine, where MeikiOCR runs, and whether it reads vertical text.
import type {
  OcrSettingsRequest,
  OcrSettingsResponse,
} from '../../../shared/api.ts';
import {
  $,
  ENGINE_LABEL,
  setChip,
  setNote,
  type ChipState,
} from '../../lib/util.ts';
import { load, save } from './section.ts';

const ENDPOINT = '/api/ocr/settings';

/** Is MeikiOCR the chosen engine but missing its runtime or its models? */
const needsSetup = (s: OcrSettingsResponse): boolean =>
  s.engine === 'meiki' && (!s.meiki.runtime || !s.meiki.installed);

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
  if (needsSetup(s))
    return [
      'wait',
      s.meiki.runtime ? 'Needs models' : 'Needs setup',
      s.error ?? '',
    ];
  if (s.error) return ['bad', 'Not working', s.error];
  return ['wait', 'Starting…', `Starting ${label}${where}`];
}

export class OcrSection {
  readonly #engine = $<HTMLSelectElement>('#ocr-engine');
  readonly #device = $<HTMLSelectElement>('#ocr-device');
  readonly #deviceRow = $('#ocr-device-row');
  readonly #vertical = $<HTMLInputElement>('#ocr-vertical');
  readonly #verticalRow = $('#ocr-vertical-row');
  readonly #chip = $('#ocr-chip');
  readonly #note = $('#ocr-state');
  /** The callout that explains MeikiOCR's missing runtime or models. */
  readonly #meiki = $('#ocr-meiki');
  readonly #meikiText = $('#ocr-meiki-note');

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
    this.#vertical.addEventListener('change', () => {
      void this.#set({ vertical: this.#vertical.checked });
    });
  }

  refresh(): Promise<void> {
    return load<OcrSettingsResponse>(ENDPOINT, s => this.#render(s));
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
    this.#vertical.checked = s.vertical;
    this.#verticalRow.hidden = !meiki;
    // The callout shows only while MeikiOCR is the chosen engine and can't run; it stands in for the error.
    const setup = needsSetup(s);
    this.#meiki.hidden = !setup;
    this.#meikiText.textContent = !s.meiki.runtime
      ? 'MeikiOCR\'s runtime (onnxruntime-node) is missing. Reinstall Firefly, or run "npm install" in a source checkout, then restart.'
      : "MeikiOCR's models are missing. Reinstall Firefly.";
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
