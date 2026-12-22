// Desktop mode's word page, beside the Lookups list: the word chosen there (the newest one, unless you click another) in
// full, drawn as the popup draws it (entryHtml), with its add-to-Anki button. Its search box looks a word up in the
// dictionary instead (as hovering does: the longest word at the start of what you type, inflections undone); emptied, the
// page goes back to the chosen word. A cross-reference shows its word here too. Searches are not counted in the history.
// With a kanji dictionary loaded, a headword's kanji open its kanji view here, with a back row to the word, as the popup does;
// a search for a kanji that starts no word shows its kanji view.
import type { LookupItem } from '../../shared/api.ts';
import { placeholder } from '../lib/util.ts';
import { addCard, entryOf, markExisting, openCard } from '../text/anki.ts';
import {
  LookupCache,
  exactWord,
  longestWord,
  lookUpKanji,
  onViewClick,
  viewHtml,
  viewOf,
  type EntryView,
} from '../text/entry-view.ts';

const NOTHING_YET = 'Words you look up show here in full.';

/** What the page shows: the query string of /api/lookup, and the line to show when it finds nothing. */
interface Shown {
  params: string;
  missing: string;
}

/** The query for one exact word (a history item, a cross-reference). */
function exact(term: string, reading: string): Shown {
  return {
    params: exactWord(term, reading),
    missing: `${term} is not in your dictionaries.`,
  };
}

export class WordPage {
  /** Called as a card is opened in Anki, so the app window can let Anki's browser come to the front. */
  yieldFocus: (() => void) | null = null;

  readonly #el: HTMLElement;
  readonly #search: HTMLInputElement;
  readonly #cache = new LookupCache();
  /** The history's chosen word (null: the history is empty). */
  #item: Shown | null = null;
  /** What the page shows or is loading (null: nothing, or not in Desktop mode yet). */
  #shown: Shown | null = null;
  #view: EntryView = { entries: [] };
  /** What the back row returns to: the word whose kanji is shown (only while a kanji view shows). */
  #back: EntryView | null = null;
  #anki = false;
  /** Counts renders, so an answer that comes back late for older content is dropped. */
  #renders = 0;

  constructor(el: HTMLElement, search: HTMLInputElement) {
    this.#el = el;
    this.#search = search;
    search.addEventListener('input', () => this.#onSearch());
    onViewClick(el, {
      addToAnki: btn => void this.#addToAnki(btn),
      openInAnki: btn => void this.#openInAnki(btn),
      showKanji: c => void this.#showKanji(c),
      follow: (term, reading) => this.#display(exact(term, reading)),
      goBack: () => this.#goBack(),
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
    if (this.#view.entries.length) this.#render();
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
      params: longestWord(q),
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
    if (what.params === this.#shown?.params && !this.#view.kanji) return;
    this.#shown = what;
    const render = ++this.#renders;
    this.#cache.get(what.params).then(
      res => {
        if (render !== this.#renders) return;
        this.#view = viewOf(res);
        this.#back = null;
        if (this.#view.entries.length || this.#view.kanji) this.#render();
        else this.#empty(what.missing);
      },
      () => {
        if (render === this.#renders)
          this.#empty('Could not look this word up.');
      },
    );
  }

  #render(): void {
    const render = ++this.#renders;
    this.#el.innerHTML = viewHtml(this.#view, this.#back, this.#anki);
    this.#el.scrollTop = 0;
    if (this.#anki)
      void markExisting(
        this.#el,
        this.#view.entries,
        () => render === this.#renders,
      );
  }

  #empty(text: string): void {
    ++this.#renders;
    this.#view = { entries: [] };
    this.#back = null;
    this.#el.replaceChildren(placeholder(text));
  }

  /** Show a headword's kanji from the kanji dictionaries in place of the entries, with a back row to the word. */
  async #showKanji(c: string): Promise<void> {
    const render = ++this.#renders;
    const kanji = await lookUpKanji(c);
    if (render !== this.#renders || !kanji) return;
    this.#back = this.#view;
    this.#view = { entries: [], kanji };
    this.#render();
  }

  #goBack(): void {
    if (!this.#back) return;
    this.#view = this.#back;
    this.#back = null;
    this.#render();
  }

  async #addToAnki(btn: HTMLButtonElement): Promise<void> {
    const found = entryOf(this.#view.entries, btn);
    if (found) await addCard(btn, { entry: found.entry }, found.err); // no sentence: the word was read on the desktop, or typed
  }

  async #openInAnki(btn: HTMLButtonElement): Promise<void> {
    const found = entryOf(this.#view.entries, btn);
    if (found) await openCard(btn, found.entry, found.err, this.yieldFocus);
  }
}
