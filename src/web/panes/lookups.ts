// The Lookups tab: every word you have looked up, with how many times. Loaded once, then kept current by server events.
import {
  errorMessage,
  type LookupItem,
  type LookupsResponse,
  type ServerEvent,
} from '../../shared/api.ts';
import { escapeHtml } from '../../shared/html.ts';
import { $, api, flash } from '../lib/util.ts';
import { rubyTerm } from '../text/entry.ts';

type Sort = 'recent' | 'most';

/** "Clear all" waits this long for the confirming second click. */
const CONFIRM_MS = 4000;

/** "3×", with "Looked up 3 times" for screen readers and as its tooltip. */
function lookupCount(n: number): string {
  const label = `Looked up ${n} ${n === 1 ? 'time' : 'times'}`;
  return `<span class="times" title="${label}" aria-label="${label}">${n}×</span>`;
}

function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export class LookupList {
  /** Called when the number of distinct words changes (for the tab badge). */
  onCount: ((n: number) => void) | null = null;

  readonly #list = $('#lookup-list');
  readonly #sortBar = $('#lookup-sort');
  readonly #clear = $('#btn-clear-lookups');
  readonly #items = new Map<string, LookupItem>();
  #sort: Sort = 'recent';
  #confirming = 0;

  constructor() {
    this.#sortBar.addEventListener('click', e => {
      const b =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>('[data-sort]')
          : null;
      if (!b) return;
      this.#sort = b.dataset.sort === 'most' ? 'most' : 'recent';
      this.#render();
    });
    this.#list.addEventListener('click', e => {
      const key =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>('[data-remove]')?.dataset.remove
          : undefined;
      if (key) void this.#remove(key);
    });
    this.#clear.addEventListener('click', () => this.#clearAll());
    this.#render();
  }

  async load(): Promise<void> {
    try {
      const { items } = await api<LookupsResponse>('/api/lookups');
      this.#items.clear();
      for (const it of items) this.#items.set(it.key, it);
      this.#render();
    } catch (e) {
      flash(`Could not load lookups: ${errorMessage(e)}`, true);
    }
  }

  /** A word counted, or words removed (in this window or another). */
  apply(
    ev: Extract<ServerEvent, { type: 'lookup' | 'lookups-removed' }>,
  ): void {
    if (ev.type === 'lookup') this.#items.set(ev.item.key, ev.item);
    else if (ev.key) this.#items.delete(ev.key);
    else this.#items.clear();
    this.#render();
  }

  /** Redraw (the relative times go stale while the tab is hidden). */
  refresh(): void {
    this.#render();
  }

  async #remove(key: string): Promise<void> {
    try {
      await api<LookupsResponse>(
        `/api/lookups?key=${encodeURIComponent(key)}`,
        {
          method: 'DELETE',
        },
      );
    } catch (e) {
      flash(`Could not remove: ${errorMessage(e)}`, true);
    }
  }

  /** Two clicks: the first arms the button, the second within CONFIRM_MS clears everything. */
  #clearAll(): void {
    if (!this.#items.size) return;
    if (!this.#confirming) {
      this.#clear.textContent = 'Click again to clear';
      this.#confirming = window.setTimeout(() => this.#disarm(), CONFIRM_MS);
      return;
    }
    this.#disarm();
    api<LookupsResponse>('/api/lookups', { method: 'DELETE' }).catch(
      (e: unknown) => flash(`Could not clear: ${errorMessage(e)}`, true),
    );
  }

  #disarm(): void {
    clearTimeout(this.#confirming);
    this.#confirming = 0;
    this.#clear.textContent = 'Clear all';
  }

  #render(): void {
    const rows = [...this.#items.values()];
    rows.sort(
      this.#sort === 'most'
        ? (a, b) => b.count - a.count || b.last - a.last
        : (a, b) => b.last - a.last,
    );
    this.#sortBar
      .querySelectorAll<HTMLElement>('[data-sort]')
      .forEach(b => b.classList.toggle('on', b.dataset.sort === this.#sort));
    this.#list.innerHTML = rows.length
      ? rows
          .map(
            r => `
        <div class="lookup">
          <div><ruby class="lk-term">${rubyTerm(r.term, r.reading)}</ruby></div>
          <div class="lk-side">
            <button class="lk-x" data-remove="${escapeHtml(r.key)}" title="Remove from history" aria-label="Remove ${escapeHtml(r.term)}">✕</button>
            ${lookupCount(r.count)}
          </div>
          <div class="lk-gloss">${escapeHtml(r.gloss)}</div>
          <div class="lk-when">${ago(r.last)}</div>
        </div>`,
          )
          .join('')
      : '<p class="placeholder">Words you look up are listed here, with how often.</p>';
    this.onCount?.(this.#items.size);
  }
}
