// Rebindable hotkeys: loaded from / saved to the server (config.json), editable from the Keys panel. The desktop hold key (Shift
// or Ctrl held alone, saved with the Desktop mode settings) and the apps it ignores sit right under the hold-to-read key, so
// the two hold keys are seen together.
import {
  DEFAULT_HOTKEYS,
  errorMessage,
  type DesktopKey,
  type ErrorResponse,
  type Hotkeys,
  type OverlaySettings,
} from '../../shared/api.ts';
import { escapeHtml } from '../../shared/html.ts';
import { flash, getJson, ok, postJson } from '../lib/util.ts';
import { registerSheet, toggleSheet } from './sheets.ts';

export type Action = keyof Hotkeys;

const LABELS: Record<Action, string> = {
  toggleOverlay: 'Hold to read (everywhere, games too)',
  selectRegion: 'Pick text region (capture card)',
  ocr: 'Read text (capture card)',
  autoOcr: 'Auto-read on/off (capture card)',
  describe: 'Describe scene',
};

const MODIFIER_CODES = /^(Control|Shift|Alt|Meta)(Left|Right)$/;

/** The desktop hold key as it reads on its keycap. */
const DESKTOP_LABEL: Record<DesktopKey, string> = {
  off: 'Off',
  shift: 'Shift',
  ctrl: 'Ctrl',
};

/** The desktop hold key a keydown picks while that row listens: Shift or Ctrl, Backspace or Delete for off. */
function desktopKeyOf(code: string): DesktopKey | null {
  if (/^Shift(Left|Right)$/.test(code)) return 'shift';
  if (/^Control(Left|Right)$/.test(code)) return 'ctrl';
  if (code === 'Backspace' || code === 'Delete') return 'off';
  return null;
}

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
  /** The desktop hold key (Settings is Desktop mode's; the page treats it as a hold key too). */
  desktop: DesktopKey = 'off';
  /** Called after bindings load or change, so labels can re-render. */
  onChange: (() => void) | null = null;

  readonly #panel: HTMLElement;
  #listening: Action | 'desktop' | null = null;
  /** The programs the desktop key does nothing in ("game.exe"). */
  #ignore: string[] = [];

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
        this.#listening = row.dataset.action as Action | 'desktop';
        this.#render();
      } else if (t?.closest('[data-reset]'))
        void this.#save({ ...DEFAULT_HOTKEYS });
    });
    panel.addEventListener('change', e => {
      if (
        e.target instanceof HTMLInputElement &&
        e.target.id === 'desktop-ignore'
      )
        void this.#saveDesktop({
          desktopKeyIgnore: e.target.value.split(','),
        });
    });
    // Capture phase so the key that is being bound never triggers its old action.
    document.addEventListener('keydown', e => this.#onBindKey(e), true);
  }

  async load(): Promise<void> {
    try {
      this.binds = await getJson<Hotkeys>('/api/hotkeys');
      this.#showDesktop(
        await getJson<OverlaySettings>('/api/overlay/settings'),
      );
    } catch (e) {
      flash(`Could not load hotkeys: ${errorMessage(e)}`, true);
    }
    this.#render();
    this.onChange?.();
  }

  /** The desktop hold key as it reads on a keycap ("Shift"), or null when it is off. */
  get desktopLabel(): string | null {
    return this.desktop === 'off' ? null : DESKTOP_LABEL[this.desktop];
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
    if (action === 'desktop') {
      const key = desktopKeyOf(e.code);
      if (!key && e.code !== 'Escape') return; // only Shift, Ctrl or off
      this.#listening = null;
      if (key) void this.#saveDesktop({ desktopKey: key });
      else this.#render();
      return;
    }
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

  async #saveDesktop(
    patch: Partial<Record<keyof OverlaySettings, unknown>>,
  ): Promise<void> {
    try {
      this.#showDesktop(
        ok(
          await postJson<OverlaySettings | ErrorResponse>(
            '/api/overlay/settings',
            patch,
          ),
        ),
      );
    } catch (e) {
      flash(`Could not save: ${errorMessage(e)}`, true);
    }
    this.#render();
    this.onChange?.();
  }

  #showDesktop(o: OverlaySettings): void {
    this.desktop = o.desktopKey;
    this.#ignore = o.desktopKeyIgnore;
  }

  /** The desktop hold key's row, and (when it is on) the programs it ignores. */
  #desktopRows(): string {
    const on = this.#listening === 'desktop';
    const key = `
      <button data-action="desktop" class="keyrow${on ? ' listening' : ''}">
        <span>Hold to read in desktop apps</span>
        <kbd>${on ? 'Shift or Ctrl…' : DESKTOP_LABEL[this.desktop]}</kbd>
      </button>`;
    if (this.desktop === 'off') return key;
    const tip =
      "Held on its own, as in Yomitan, so it still types normally. It does nothing in games (a hidden or locked cursor, a fullscreen window) or in the programs listed here, by file name and separated by commas: add games it doesn't recognise, such as visual novels in a window.";
    return `${key}
      <div class="form keysub"><div class="row">
        <span class="lbl"><label for="desktop-ignore">Not in</label><button type="button" class="tip" aria-label="About the apps the desktop key ignores" data-tip="${escapeHtml(tip)}">?</button></span>
        <input id="desktop-ignore" type="text" placeholder="game.exe, novel.exe" spellcheck="false" value="${escapeHtml(this.#ignore.join(', '))}">
      </div></div>`;
  }

  #render(): void {
    const rows = (Object.keys(LABELS) as Action[]).map(
      a => `
      <button data-action="${a}" class="keyrow${this.#listening === a ? ' listening' : ''}">
        <span>${escapeHtml(LABELS[a])}</span>
        <kbd>${this.#listening === a ? 'press a key…' : escapeHtml(prettyCombo(this.binds[a]))}</kbd>
      </button>${a === 'toggleOverlay' ? this.#desktopRows() : ''}`,
    );
    this.#panel.innerHTML = `<div class="sheet-title">Hotkeys</div>${rows.join('')}
      <div class="keyfoot"><span>Click an action, then press the new key. Esc cancels; Backspace turns the desktop key off.</span>
      <button data-reset class="btn secondary small">Reset all</button></div>`;
  }
}
