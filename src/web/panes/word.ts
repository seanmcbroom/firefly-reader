// Desktop mode's word page, beside the Lookups list: the word chosen there (the newest one, unless you click another) in
// full, drawn as the popup draws it (entryHtml), with its add-to-Anki button. Its search box looks a word up in the
// dictionary instead (as hovering does: the longest word at the start of what you type, inflections undone); emptied, the
// page goes back to the chosen word. A cross-reference shows its word here too. Searches are not counted in the history.
// With a kanji dictionary loaded, a headword's kanji open its kanji view here, with a back row to the word, as the popup does;
// a search for a kanji that starts no word shows its kanji view.
import type {
  DictEntry,
  KanjiEntry,
  KanjiResponse,
  LookupItem,
  LookupResponse,
} from '../../shared/api.ts';
import { entryHtml } from '../../shared/entry.ts';
import { escapeHtml } from '../../shared/html.ts';
import { kanjiHtml } from '../../shared/kanji.ts';
import { api, closestTo, placeholder } from '../lib/util.ts';
import { addCard, entryOf, markExisting, openCard } from '../text/anki.ts';

const NOTHING_YET = 'Words you look up show here in full.';

/** What the page shows: the query string of /api/lookup, and the line to show when it finds nothing. */
interface Shown {
  params: string;
  missing: string;
}

/** The query for one exact word (a history item, a cross-reference). */
function exact(term: string, reading: string): Shown {
  return {
    params: `exact=1&q=${encodeURIComponent(term)}&r=${encodeURIComponent(reading)}`,
    missing: `${term} is not in your dictionaries.`,
  };
}

export class WordPage {
  /** Called as a card is opened in Anki, so the app window can let Anki's browser come to the front. */
  yieldFocus: (() => void) | null = null;

  readonly #el: HTMLElement;
  readonly #search: HTMLInputElement;
  readonly #cache = new Map<string, Promise<LookupResponse>>();
  /** The history's chosen word (null: the history is empty). */
  #item: Shown | null = null;
  /** What the page shows or is loading (null: nothing, or not in Desktop mode yet). */
  #shown: Shown | null = null;
  #entries: DictEntry[] = [];
  /** The kanji view shown in place of the entries (null: the entries show). */
  #kanji: KanjiEntry[] | null = null;
  /** The headwords' kanji are links (a kanji dictionary is loaded). */
  #links = false;
  /** What the back row returns to: the word whose kanji is shown (only while a kanji view shows). */
  #back: DictEntry[] | null = null;
  #anki = false;
  /** Counts renders, so an answer that comes back late for older content is dropped. */
  #renders = 0;

  constructor(el: HTMLElement, search: HTMLInputElement) {
    this.#el = el;
    this.#search = search;
    search.addEventListener('input', () => this.#onSearch());
    el.addEventListener('click', e => {
      const btn = closestTo<HTMLButtonElement>(e, '.anki-add');
      if (btn?.dataset.state === 'add' || btn?.dataset.state === 'added') {
        void this.#onAnki(btn);
        return;
      }
      if (closestTo(e, '.back')) {
        this.#goBack();
        return;
      }
      const kj = closestTo<HTMLElement>(e, '.kj');
      if (kj?.dataset.kanji) {
        void this.#showKanji(kj.dataset.kanji);
        return;
      }
      const ref = closestTo<HTMLButtonElement>(e, '.ref');
      if (ref?.dataset.term)
        this.#display(exact(ref.dataset.term, ref.dataset.reading ?? ''));
    });
    this.#empty(NOTHING_YET);
  }

  /** The history's chosen word (null: the history is empty). Shown unless a search is; only in Desktop mode, otherwise when
   * that starts. */
  show(item: LookupItem | null): void {
    this.#item = item && exact(item.term, item.reading);
    if (!this.#query) this.#showItem();
  }

  /** Empty the search box and show the history's chosen word (a word was clicked in the list). */
  clearSearch(): void {
    if (!this.#search.value) return;
    this.#search.value = '';
    this.#search.closest('.pane')?.classList.remove('searching');
    this.#shown = null;
    this.#showItem();
  }

  /** Show the add-to-Anki button (a deck, note type and fields are set up). */
  set anki(on: boolean) {
    if (on === this.#anki) return;
    this.#anki = on;
    if (this.#entries.length && !this.#kanji) this.#render();
  }

  /** Forget cached entries (the dictionaries or what an entry shows changed) and draw the page again. */
  clearCache(): void {
    this.#cache.clear();
    const shown = this.#shown;
    this.#shown = null;
    if (shown) this.#display(shown);
  }

  get #query(): string {
    return this.#search.value.trim();
  }

  #onSearch(): void {
    const q = this.#query;
    // while a search shows, the list's chosen word is not what the page shows: it loses its highlight (style.css)
    this.#search.closest('.pane')?.classList.toggle('searching', Boolean(q));
    if (!q) {
      this.#showItem();
      return;
    }
    this.#display({
      params: `q=${encodeURIComponent(q)}`,
      missing: `Nothing found for ${q}.`,
    });
  }

  #showItem(): void {
    if (this.#item) this.#display(this.#item);
    else {
      this.#shown = null;
      this.#empty(NOTHING_YET);
    }
  }

  #display(what: Shown): void {
    if (!document.body.classList.contains('desktop-mode')) return; // hidden: asked for when Desktop mode starts
    if (what.params === this.#shown?.params && !this.#kanji) return;
    this.#shown = what;
    const render = ++this.#renders;
    this.#lookup(what.params).then(
      res => {
        if (render !== this.#renders) return;
        this.#entries = res.entries;
        this.#links = Boolean(res.kanjiLinks);
        this.#back = null;
        this.#kanji = res.entries.length ? null : (res.kanji ?? null);
        if (res.entries.length || this.#kanji?.length) this.#render();
        else this.#empty(what.missing);
      },
      () => {
        if (render === this.#renders)
          this.#empty('Could not look this word up.');
      },
    );
  }

  #lookup(params: string): Promise<LookupResponse> {
    let p = this.#cache.get(params);
    if (!p) {
      p = api<LookupResponse>(`/api/lookup?${params}`);
      p.catch(() => this.#cache.delete(params)); // a failed lookup is asked again next time
      this.#cache.set(params, p);
    }
    return p;
  }

  #render(): void {
    const entries = this.#entries;
    const render = ++this.#renders;
    if (this.#kanji) {
      const to = this.#back?.[0]?.term;
      const back = to
        ? `<button class="back" title="Back to ${escapeHtml(to)}">← ${escapeHtml(to)}</button>`
        : '';
      this.#el.innerHTML = `<div class="pz">${back}${this.#kanji.map(kanjiHtml).join('')}</div>`;
      this.#el.scrollTop = 0;
      return;
    }
    this.#el.innerHTML = `<div class="pz">${entries.map((en, n) => entryHtml(en, n, this.#anki, this.#links)).join('')}</div>`;
    this.#el.scrollTop = 0;
    if (this.#anki)
      void markExisting(this.#el, entries, () => render === this.#renders);
  }

  #empty(text: string): void {
    ++this.#renders;
    this.#entries = [];
    this.#kanji = null;
    this.#back = null;
    this.#el.replaceChildren(placeholder(text));
  }

  /** Show a headword's kanji from the kanji dictionaries in place of the entries, with a back row to the word. */
  async #showKanji(c: string): Promise<void> {
    const render = ++this.#renders;
    let res: KanjiResponse;
    try {
      res = await api<KanjiResponse>(`/api/kanji?c=${encodeURIComponent(c)}`);
    } catch {
      return;
    }
    if (render !== this.#renders || !res.entries.length) return;
    this.#back = this.#entries;
    this.#kanji = res.entries;
    this.#render();
  }

  #goBack(): void {
    if (!this.#back) return;
    this.#entries = this.#back;
    this.#back = null;
    this.#kanji = null;
    this.#render();
  }

  async #onAnki(btn: HTMLButtonElement): Promise<void> {
    const found = entryOf(this.#entries, btn);
    if (!found) return;
    if (btn.dataset.state === 'add')
      await addCard(btn, { entry: found.entry }, found.err); // no sentence: the word was read on the desktop, or typed
    else await openCard(btn, found.entry, found.err, this.yieldFocus);
  }
}
