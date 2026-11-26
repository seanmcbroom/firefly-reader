// History of looked-up words with a counter, so words that keep coming back stand out. A lookup is counted when a popup (the
// page's or the helper's) stays up long enough. One small JSON file (data/lookups.json), rewritten shortly after each change;
// nothing runs while idle.
import { errorMessage, type LookupItem } from '../../shared/api.ts';
import { readJsonFile, writeJsonFile } from '../files.ts';

/** The same word as the last one, reported again this soon, is hover jitter, not a new lookup. */
const REPEAT_WINDOW_MS = 3000;
const SAVE_DELAY_MS = 300;

function lookupKey(term: string, reading: string): string {
  return `${term}|${reading}`;
}

export class LookupStore {
  /** Called with each lookup that was counted. */
  onRecord: ((item: LookupItem) => void) | null = null;

  readonly #file: string;
  readonly #items = new Map<string, LookupItem>();
  #lastKey = '';
  #lastAt = 0;
  #timer: NodeJS.Timeout | null = null;

  constructor(file: string) {
    this.#file = file;
    try {
      for (const it of readJsonFile<LookupItem[]>(file) ?? [])
        this.#items.set(it.key, it);
    } catch {
      /* an unreadable file: start empty */
    }
  }

  list(): LookupItem[] {
    return [...this.#items.values()];
  }

  /** Count one lookup. Returns the updated item, or null for no word or a repeat inside the jitter window. */
  record(word: {
    term: string;
    reading: string;
    gloss: string;
  }): LookupItem | null {
    if (!word.term) return null;
    const key = lookupKey(word.term, word.reading);
    const now = Date.now();
    if (key === this.#lastKey && now - this.#lastAt < REPEAT_WINDOW_MS)
      return null;
    this.#lastKey = key;
    this.#lastAt = now;
    const item = this.#items.get(key) ?? {
      key,
      term: word.term,
      reading: word.reading,
      gloss: word.gloss,
      count: 0,
      first: now,
      last: now,
    };
    item.count++;
    item.last = now;
    if (word.gloss) item.gloss = word.gloss;
    this.#items.set(key, item);
    this.#save();
    this.onRecord?.(item);
    return item;
  }

  remove(key: string): void {
    if (this.#items.delete(key)) this.#save();
  }

  clear(): void {
    this.#items.clear();
    this.#save();
  }

  /** Write any pending change now (shutdown). */
  flush(): void {
    if (!this.#timer) return;
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#write();
  }

  #save(): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = null;
      this.#write();
    }, SAVE_DELAY_MS);
  }

  #write(): void {
    try {
      writeJsonFile(this.#file, this.list());
    } catch (e) {
      console.error(`[lookups] could not save: ${errorMessage(e)}`);
    }
  }
}
