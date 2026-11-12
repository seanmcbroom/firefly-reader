// History of looked-up words with a counter, so words that keep coming back stand out.
// One small JSON file (data/lookups.json), rewritten shortly after each change; nothing runs while idle.
import fs from 'node:fs';
import path from 'node:path';
import type { DictEntry, LookupItem } from '../../shared/api.ts';

/** The same word reported again this soon is hover jitter, not a new lookup. */
const REPEAT_WINDOW_MS = 3000;
const SAVE_DELAY_MS = 300;

function lookupKey(term: string, reading: string): string {
  return `${term}|${reading}`;
}

export class LookupStore {
  readonly #file: string;
  readonly #items = new Map<string, LookupItem>();
  #lastKey = '';
  #lastAt = 0;
  #timer: NodeJS.Timeout | null = null;

  constructor(file: string) {
    this.#file = file;
    try {
      for (const it of JSON.parse(
        fs.readFileSync(file, 'utf8'),
      ) as LookupItem[])
        this.#items.set(it.key, it);
    } catch {
      /* no history yet, or an unreadable file: start empty */
    }
  }

  list(): LookupItem[] {
    return [...this.#items.values()];
  }

  #count(term: string, reading: string): number {
    return this.#items.get(lookupKey(term, reading))?.count ?? 0;
  }

  /** Tell each entry how often it has been looked up before (`seen`). The popups don't show it; the Lookups tab lists the counts. */
  annotate(entries: DictEntry[]): DictEntry[] {
    return entries.map(e => {
      const seen = this.#count(e.term, e.reading);
      return seen ? { ...e, seen } : e;
    });
  }

  /** Count one lookup. Returns the updated item, or null when it was a repeat inside the jitter window. */
  record(word: {
    term: string;
    reading: string;
    gloss: string;
  }): LookupItem | null {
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
      fs.mkdirSync(path.dirname(this.#file), { recursive: true });
      fs.writeFileSync(this.#file, JSON.stringify(this.list()));
    } catch (e) {
      console.error(`[lookups] could not save: ${(e as Error).message}`);
    }
  }
}
