// Rebindable hotkeys: loaded from / saved to the server (config.json), editable from the Keys panel.
import {
  DEFAULT_HOTKEYS,
  type ErrorResponse,
  type Hotkeys,
} from '../../shared/api.ts';
import {
  errorMessage,
  esc,
  flash,
  getJson,
  ok,
  postJson,
} from '../lib/util.ts';
import { registerSheet, toggleSheet } from './sheets.ts';

export type Action = keyof Hotkeys;

const LABELS: Record<Action, string> = {
  toggleOverlay: 'Hold to read and look up words',
  selectRegion: 'Pick text region (capture card)',
  ocr: 'Read text (capture card)',
  autoOcr: 'Auto-read on/off (capture card)',
  describe: 'Ask the tutor (again to close)',
};

const MODIFIER_CODES = /^(Control|Shift|Alt|Meta)(Left|Right)$/;

/** "KeyF" -> "F", "Digit1" -> "1"; other codes (F8, Space, Backquote…) are kept. */
const keyName = (code: string): string => code.replace(/^(Key|Digit)/, '');

const KEY_SYMBOLS: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  ArrowLeft: '←',
  ArrowUp: '↑',
  ArrowRight: '→',
  ArrowDown: '↓',
};

/** How a stored combo reads on a keycap: "Alt+Backquote" -> "Alt+`". */
export function prettyCombo(combo: string): string {
  const parts = combo.split('+');
  const last = parts.pop() ?? '';
  return [...parts, KEY_SYMBOLS[last] ?? last].join('+');
}

/** Combo string for a keydown, e.g. "Ctrl+F8"; null for a bare modifier press. */
function comboOf(e: KeyboardEvent): string | null {
  if (MODIFIER_CODES.test(e.code)) return null;
  return [
    e.ctrlKey && 'Ctrl',
    e.altKey && 'Alt',
    e.shiftKey && 'Shift',
    keyName(e.code),
  ]
    .filter(Boolean)
    .join('+');
}

export class Keybinds {
  binds: Hotkeys = { ...DEFAULT_HOTKEYS };
  /** Called after bindings load or change, so labels can re-render. */
  onChange: (() => void) | null = null;

  readonly #panel: HTMLElement;
  #listening: Action | null = null;

  constructor(panel: HTMLElement, opener: HTMLElement) {
    this.#panel = panel;
    // Closing mid-rebind must stop listening, or match() would ignore every hotkey.
    registerSheet(panel, opener, () => {
      this.#listening = null;
    });
    opener.addEventListener('click', () => this.toggle());
    panel.addEventListener('click', e => {
      const t = e.target instanceof Element ? e.target : null;
      const row = t?.closest<HTMLElement>('[data-action]');
      if (row) {
        this.#listening = row.dataset.action as Action;
        this.#render();
      } else if (t?.closest('[data-reset]'))
        void this.#save({ ...DEFAULT_HOTKEYS });
    });
    // Capture phase so the key that is being bound never triggers its old action.
    document.addEventListener('keydown', e => this.#onBindKey(e), true);
  }

  async load(): Promise<void> {
    try {
      this.binds = await getJson<Hotkeys>('/api/hotkeys');
    } catch (e) {
      flash(`Could not load hotkeys: ${errorMessage(e)}`, true);
    }
    this.#render();
    this.onChange?.();
  }

  /** Which action (if any) a keydown triggers. */
  match(e: KeyboardEvent): Action | null {
    if (this.#listening) return null;
    const combo = comboOf(e);
    return (
      (Object.keys(this.binds) as Action[]).find(
        a => this.binds[a] === combo,
      ) ?? null
    );
  }

  toggle(): void {
    if (toggleSheet(this.#panel)) this.#render();
  }

  #onBindKey(e: KeyboardEvent): void {
    const action = this.#listening;
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    const combo = comboOf(e);
    if (!combo) return; // waiting for the non-modifier part
    this.#listening = null;
    if (combo !== 'Escape') void this.#save({ ...this.binds, [action]: combo });
    else this.#render();
  }

  async #save(next: Hotkeys): Promise<void> {
    try {
      this.binds = ok(
        await postJson<Hotkeys | ErrorResponse>('/api/hotkeys', next),
      );
    } catch (e) {
      flash(errorMessage(e), true); // e.g. "Each action needs a different key."
    }
    this.#render();
    this.onChange?.();
  }

  #render(): void {
    const rows = (Object.keys(LABELS) as Action[]).map(
      a => `
      <button data-action="${a}" class="keyrow${this.#listening === a ? ' listening' : ''}">
        <span>${esc(LABELS[a])}</span>
        <kbd>${this.#listening === a ? 'press a key…' : esc(prettyCombo(this.binds[a]))}</kbd>
      </button>`,
    );
    this.#panel.innerHTML = `<div class="sheet-title">Hotkeys</div>${rows.join('')}
      <div class="keyfoot"><span>Click an action, then press the new key. Esc cancels.</span>
      <button data-reset class="btn secondary small">Reset all</button></div>`;
  }
}
