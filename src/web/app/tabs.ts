// The side pane's tabs: Lines | Lookups | Tutor (only while tutor mode is on). Camera mode remembers the last tab; Desktop mode
// starts on Lookups.
import { $, store } from '../lib/util.ts';
import type { LookupList } from '../panes/lookups.ts';

export type Tab = 'lines' | 'lookups' | 'tutor';

/** localStorage key for the tab camera mode last showed. */
const TAB_KEY = 'tab';

const asTab = (s: string | undefined): Tab =>
  s === 'lookups' || s === 'tutor' ? s : 'lines';

export class Tabs {
  readonly #lookups: LookupList;
  readonly #tabs = document.querySelectorAll<HTMLElement>('.tab');
  readonly #badge = $('#lookup-count');
  readonly #tutorBadge = $('#tutor-count');
  readonly #history = $('#history');
  readonly #lookupList = $('#lookups');
  readonly #tutorList = $('#tutor-list');
  readonly #clearHistory = $('#btn-clear-history');
  #cameraTab: Tab = asTab(store.get<string>(TAB_KEY, 'lines'));
  #shown: Tab = 'lines';
  #tutorOn = false;
  /** Answers that came while another tab was shown. */
  #tutorNew = 0;

  constructor(lookups: LookupList) {
    this.#lookups = lookups;
    $('.tabs').addEventListener('click', e => {
      const t =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>('[data-tab]')
          : null;
      if (t) this.show(asTab(t.dataset.tab));
    });
    lookups.onCount = n => {
      this.#badge.textContent = String(n);
      this.#badge.hidden = n === 0;
    };
  }

  /** The tab camera mode last showed. */
  get cameraTab(): Tab {
    return this.#cameraTab;
  }

  /** Tutor mode turned on or off: its tab goes with it (and comes back if camera mode last showed it). */
  set tutorOn(on: boolean) {
    if (on === this.#tutorOn) return;
    this.#tutorOn = on;
    const desktop = document.body.classList.contains('desktop-mode');
    if (!on && this.#shown === 'tutor')
      this.show(desktop ? 'lookups' : 'lines');
    else if (on && !desktop && this.#cameraTab === 'tutor') this.show('tutor');
  }

  /** A new tutor answer: counted on the tab unless it is the one shown. */
  tutorAnswered(): void {
    if (this.#shown === 'tutor') return;
    this.#tutorNew++;
    this.#tutorBadge.textContent = String(this.#tutorNew);
    this.#tutorBadge.hidden = false;
  }

  show(want: Tab): void {
    const desktop = document.body.classList.contains('desktop-mode');
    if (!desktop) {
      this.#cameraTab = want;
      store.set(TAB_KEY, want);
    }
    // The Tutor tab while tutor mode is off (remembered from before, or the status isn't in yet): the mode's usual tab.
    const tab =
      want === 'tutor' && !this.#tutorOn
        ? desktop
          ? 'lookups'
          : 'lines'
        : want;
    this.#shown = tab;
    this.#history.hidden = tab !== 'lines';
    this.#lookupList.hidden = tab !== 'lookups';
    this.#tutorList.hidden = tab !== 'tutor';
    this.#clearHistory.hidden = tab !== 'lines';
    this.#tabs.forEach(t => {
      const on = t.dataset.tab === tab;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', String(on));
    });
    if (tab === 'lookups') this.#lookups.refresh();
    if (tab === 'tutor') {
      this.#tutorNew = 0;
      this.#tutorBadge.hidden = true;
    }
  }
}
