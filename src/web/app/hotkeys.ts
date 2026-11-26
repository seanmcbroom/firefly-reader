// The page's own hotkeys, while its window has the focus. In Desktop mode the overlay helper owns read, describe and hold to
// read globally, so here they only work with a capture card, except hold to read, which also opens nested lookups in the
// page's popup. The desktop hold key (Shift or Ctrl held on its own) is a hold key here too: another key pressed with it is
// typing, and ends the hold.
import {
  DESKTOP_KEY_CODES,
  type Action,
  type Keybinds,
} from '../panels/keys.ts';

/** What the hotkeys do; `hold` is called when the hold key goes down (true) and up (false). */
export interface HotkeyActions {
  run: Record<Exclude<Action, 'hold'>, () => void>;
  hold(on: boolean): void;
  escape(): void;
  /** Desktop mode is on: the helper has the capture card's hotkeys' keys. */
  desktopMode(): boolean;
}

/** Hotkeys that belong to the helper in Desktop mode. */
const HELPER_ACTIONS = new Set<Action>(['ocr', 'describe', 'autoOcr']);

export class PageHotkeys {
  readonly #keybinds: Keybinds;
  readonly #actions: HotkeyActions;
  /** The key holding hold-to-read down (KeyboardEvent.code), or null. */
  #holdCode: string | null = null;

  constructor(keybinds: Keybinds, actions: HotkeyActions) {
    this.#keybinds = keybinds;
    this.#actions = actions;
    document.addEventListener('keydown', e => this.#onKeyDown(e));
    document.addEventListener('keyup', e => {
      if (e.code === this.#holdCode) this.release();
    });
    window.addEventListener('blur', () => this.release()); // a keyup that happens elsewhere never reaches us
  }

  /** End a hold (the key went up, the window lost focus, fullscreen changed). The popups stay up. */
  release(): void {
    this.#setHold(null);
  }

  #setHold(code: string | null): void {
    this.#holdCode = code;
    this.#actions.hold(code !== null);
  }

  #onKeyDown(e: KeyboardEvent): void {
    if (
      e.target instanceof Element &&
      e.target.matches('input, textarea, select')
    )
      return;
    if (e.code === 'Escape') {
      this.#actions.escape();
      return;
    }
    const desktop = DESKTOP_KEY_CODES[this.#keybinds.desktop];
    if (desktop?.test(e.code)) {
      if (!e.repeat && this.#holdCode === null) this.#setHold(e.code);
      return;
    }
    if (this.#holdCode !== null && desktop?.test(this.#holdCode))
      this.release();
    const action = this.#keybinds.match(e);
    if (!action) return;
    if (this.#actions.desktopMode() && HELPER_ACTIONS.has(action)) return;
    e.preventDefault();
    if (action !== 'hold') this.#actions.run[action]();
    else if (!e.repeat) this.#setHold(e.code);
  }
}
