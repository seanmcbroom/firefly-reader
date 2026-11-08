// The side pane's tabs: Lines | Lookups. Camera mode remembers the last tab; Desktop mode always shows Lookups.
import { $, store } from '../lib/util.ts';
import type { LookupList } from '../panes/lookups.ts';

export type Tab = 'lines' | 'lookups';

export class Tabs {
  readonly #lookups: LookupList;
  #cameraTab: Tab = store.get<Tab>('tab', 'lines');

  constructor(lookups: LookupList) {
    this.#lookups = lookups;
    document.querySelector('.tabs')?.addEventListener('click', (e) => {
      const t = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tab]') : null;
      if (t) this.show(t.dataset.tab === 'lookups' ? 'lookups' : 'lines');
    });
    lookups.onCount = (n) => {
      const badge = $('#lookup-count');
      badge.textContent = String(n);
      badge.hidden = n === 0;
    };
  }

  /** The tab camera mode last showed. */
  get cameraTab(): Tab { return this.#cameraTab; }

  show(tab: Tab): void {
    if (document.body.classList.contains('desktop-mode') === false) { this.#cameraTab = tab; store.set('tab', tab); }
    $('#history').hidden = tab !== 'lines';
    $('#lookups').hidden = tab !== 'lookups';
    $('#btn-clear-history').hidden = tab !== 'lines';
    document.querySelectorAll<HTMLElement>('.tab').forEach((t) => {
      const on = t.dataset.tab === tab;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', String(on));
    });
    if (tab === 'lookups') this.#lookups.refresh();
  }
}
