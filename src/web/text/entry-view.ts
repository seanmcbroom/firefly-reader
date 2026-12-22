// What the page's popup (popup.ts) and Desktop mode's word page (panes/word.ts) share: remembered lookups, the entries or
// kanji view an answer shows, its HTML with a back row, and which part of it a click is on.
import type {
  DictEntry,
  KanjiEntry,
  KanjiResponse,
  LookupResponse,
} from '../../shared/api.ts';
import { entryHtml } from '../../shared/entry.ts';
import { escapeHtml } from '../../shared/html.ts';
import { kanjiHtml } from '../../shared/kanji.ts';
import { api, closestTo } from '../lib/util.ts';

/** Lookups remembered, so asking for a word again answers at once. */
const CACHE_MAX = 500;

/** The query string of /api/lookup for the longest word at the start of `text`. */
export const longestWord = (text: string): string =>
  `q=${encodeURIComponent(text)}`;

/** The query string of /api/lookup for one exact word (a history item, a cross-reference). */
export const exactWord = (term: string, reading: string): string =>
  `exact=1&q=${encodeURIComponent(term)}&r=${encodeURIComponent(reading)}`;

/** Lookups already asked for, the oldest dropped past CACHE_MAX. */
export class LookupCache {
  readonly #asked = new Map<string, Promise<LookupResponse>>();

  clear(): void {
    this.#asked.clear();
  }

  /** `params` is the query string of /api/lookup. A failed lookup is not kept: it is asked again next time. */
  get(params: string): Promise<LookupResponse> {
    const known = this.#asked.get(params);
    if (known) return known;
    const asked = api<LookupResponse>(`/api/lookup?${params}`);
    asked.catch(() => {
      if (this.#asked.get(params) === asked) this.#asked.delete(params);
    });
    this.#asked.set(params, asked);
    if (this.#asked.size > CACHE_MAX) {
      const oldest = this.#asked.keys().next().value;
      if (oldest !== undefined) this.#asked.delete(oldest);
    }
    return asked;
  }
}

/** What shows: words, or `kanji` in place of them. `links`: the headwords' kanji can be clicked (a kanji dictionary is loaded). */
export interface EntryView {
  entries: DictEntry[];
  kanji?: KanjiEntry[];
  links?: boolean;
}

/** A lookup's answer as a view: its words, or the kanji it fell back to. */
export function viewOf(res: LookupResponse): EntryView {
  return {
    entries: res.entries,
    ...(res.kanji?.length ? { kanji: res.kanji } : {}),
    ...(res.kanjiLinks ? { links: true } : {}),
  };
}

/** A character from the kanji dictionaries; null when none has it or the server can't be reached. */
export async function lookUpKanji(c: string): Promise<KanjiEntry[] | null> {
  try {
    const { entries } = await api<KanjiResponse>(
      `/api/kanji?c=${encodeURIComponent(c)}`,
    );
    return entries.length ? entries : null;
  } catch {
    return null;
  }
}

/** A view's HTML, under a row back to `prev` (its word, or its kanji) if there is one. */
export function viewHtml(
  view: EntryView,
  prev: EntryView | null | undefined,
  anki: boolean,
): string {
  const to = escapeHtml(prev?.kanji?.[0]?.char ?? prev?.entries[0]?.term ?? '');
  const back = to
    ? `<button class="back" title="Back to ${to}">← ${to}</button>`
    : '';
  const body = view.kanji
    ? view.kanji.map(kanjiHtml)
    : view.entries.map((en, n) => entryHtml(en, n, anki, view.links));
  return `<div class="pz">${back}${body.join('')}</div>`;
}

/** What the parts of a view do when clicked. */
interface ViewActions {
  addToAnki(btn: HTMLButtonElement): void;
  openInAnki(btn: HTMLButtonElement): void;
  showKanji(c: string): void;
  /** A cross-reference (See also, Antonym). */
  follow(term: string, reading: string): void;
  goBack(): void;
}

/** Wire the clicks in a view drawn by `viewHtml` inside `el`. */
export function onViewClick(el: HTMLElement, act: ViewActions): void {
  el.addEventListener('click', e => {
    const btn = closestTo<HTMLButtonElement>(e, '.anki-add');
    const kanji = closestTo(e, '.kj')?.dataset.kanji;
    const ref = closestTo(e, '.ref')?.dataset;
    if (btn?.dataset.state === 'add') act.addToAnki(btn);
    else if (btn?.dataset.state === 'added') act.openInAnki(btn);
    else if (kanji) act.showKanji(kanji);
    else if (ref?.term) act.follow(ref.term, ref.reading ?? '');
    else if (closestTo(e, '.back')) act.goBack();
  });
}
