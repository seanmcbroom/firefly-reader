// The side pane's tabs: Lines | Lookups. Camera mode remembers the last tab; Desktop mode always shows Lookups.
import { $, store } from '../lib/util.ts';
import type { LookupList } from '../panes/lookups.ts';

export type Tab = 'lines' | 'lookups';

/** localStorage key for the tab camera mode last showed. */
const TAB_KEY = 'tab';

export class Tabs {
  /** Desktop mode is on (Sources sets it): a tab shown then is not remembered for camera mode. */
  desktop = false;

  readonly #lookups: LookupList;
  readonly #tabs = document.querySelectorAll<HTMLElement>('.tab');
  readonly #badge = $('#lookup-count');
  readonly #history = $('#history');
  readonly #lookupList = $('#lookups');
  readonly #clearHistory = $('#btn-clear-history');
  #cameraTab: Tab = store.get<Tab>(TAB_KEY, 'lines');

  constructor(lookups: LookupList) {
    this.#lookups = lookups;
    $('.tabs').addEventListener('click', e => {
      const t =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>('[data-tab]')
          : null;
      if (t) this.show(t.dataset.tab === 'lookups' ? 'lookups' : 'lines');
    });
  }

  /** The tab camera mode last showed. */
  get cameraTab(): Tab {
    return this.#cameraTab;
  }

  /** The number on the Lookups tab: how many different words are in the history. */
  setCount(n: number): void {
    this.#badge.textContent = String(n);
    this.#badge.hidden = n === 0;
  }

  show(tab: Tab): void {
    if (!this.desktop) {
      this.#cameraTab = tab;
      store.set(TAB_KEY, tab);
    }
    this.#history.hidden = tab !== 'lines';
    this.#lookupList.hidden = tab !== 'lookups';
    this.#clearHistory.hidden = tab !== 'lines';
    this.#tabs.forEach(t => {
      const on = t.dataset.tab === tab;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', String(on));
    });
    if (tab === 'lookups') this.#lookups.refresh();
  }
}
