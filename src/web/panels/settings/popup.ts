// Settings > Dictionary popup: what both popups show and how big they are. Each control names its DictSettings key in
// data-setting; one listener saves whichever changed. Every window gets the result as a `dict-settings` event.
import {
  DEFAULT_DICT_SETTINGS,
  type DictSettings,
} from '../../../shared/api.ts';
import { $, selectValue } from '../../lib/util.ts';
import { load, save } from './section.ts';

const ENDPOINT = '/api/dicts/settings';

type Control = HTMLInputElement | HTMLSelectElement;

export class PopupSection {
  readonly #controls: Control[];

  constructor() {
    const section = $('#popup-settings');
    this.#controls = [...section.querySelectorAll<Control>('[data-setting]')];
    section.addEventListener('change', e => {
      const el = e.target as Control;
      const key = el.dataset.setting as keyof DictSettings | undefined;
      if (!key) return;
      const value =
        el instanceof HTMLInputElement && el.type === 'checkbox'
          ? el.checked
          : typeof DEFAULT_DICT_SETTINGS[key] === 'number'
            ? Number(el.value)
            : el.value;
      void save<DictSettings>(ENDPOINT, { [key]: value }, s => this.render(s));
    });
  }

  refresh(): Promise<void> {
    return load<DictSettings>(ENDPOINT, s => this.render(s));
  }

  render(s: DictSettings): void {
    for (const el of this.#controls) {
      const value = s[el.dataset.setting as keyof DictSettings];
      if (el instanceof HTMLInputElement) el.checked = Boolean(value);
      else selectValue(el, String(value));
    }
  }
}
