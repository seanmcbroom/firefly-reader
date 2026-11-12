// Light / Dark / Auto. Auto leaves `data-theme` off so the stylesheet follows the system (prefers-color-scheme). The choice is
// remembered in localStorage (an inline script in index.html applies it before first paint) and sent to the server, so the
// native overlay popup can follow it too.
import type { ThemeMode } from '../../shared/api.ts';
import { postJson, store } from '../lib/util.ts';

const NEXT: Record<ThemeMode, ThemeMode> = {
  auto: 'light',
  light: 'dark',
  dark: 'hanami',
  hanami: 'auto',
};
const LABEL: Record<ThemeMode, string> = {
  auto: 'Auto',
  light: 'Light',
  dark: 'Dark',
  hanami: 'Hanami',
};
const ICON: Record<ThemeMode, string> = {
  auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  light:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>',
  dark: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>',
  // a five-petal blossom
  hanami:
    '<path d="M12 11C9 8 9 4 12 2c3 2 3 6 0 9z" transform="rotate(72 12 12)"/><path d="M12 11C9 8 9 4 12 2c3 2 3 6 0 9z" transform="rotate(144 12 12)"/><path d="M12 11C9 8 9 4 12 2c3 2 3 6 0 9z" transform="rotate(216 12 12)"/><path d="M12 11C9 8 9 4 12 2c3 2 3 6 0 9z" transform="rotate(288 12 12)"/><path d="M12 11C9 8 9 4 12 2c3 2 3 6 0 9z"/>',
};

export class ThemeSwitch {
  readonly #button: HTMLElement;
  readonly #icon: Element;
  readonly #label: HTMLElement;
  #mode: ThemeMode;

  constructor(button: HTMLElement, icon: Element, label: HTMLElement) {
    this.#button = button;
    this.#icon = icon;
    this.#label = label;
    const saved = store.get<string>('theme', 'auto');
    this.#mode =
      saved === 'light' || saved === 'dark' || saved === 'hanami'
        ? saved
        : 'auto';
    button.addEventListener('click', () => {
      this.#mode = NEXT[this.#mode];
      this.#apply();
    });
    this.#apply(); // show the saved choice and tell the server (the overlay popup follows it)
  }

  #apply(): void {
    const root = document.documentElement;
    if (this.#mode === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', this.#mode);
    this.#icon.innerHTML = ICON[this.#mode];
    this.#label.textContent = LABEL[this.#mode];
    this.#button.title = `Theme: ${LABEL[this.#mode]} (click to change)`;
    store.set('theme', this.#mode);
    postJson('/api/theme', { theme: this.#mode }).catch(() => {
      /* the overlay keeps its previous theme */
    });
  }
}
