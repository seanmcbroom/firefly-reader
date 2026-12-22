// The Yomitan dictionary format: what is in a dictionary zip (index.json, term_bank_N.json, term_meta_bank_N.json,
// tag_bank_N.json, styles.css, pictures) and the shape of its rows. Read by the cache build (build.ts) and, for Anki cards,
// when rows are read back (original.ts).
import path from 'node:path';
import type { DictBadge } from '../../shared/api.ts';
import type { ContentNode } from './jitendex.ts';
import type { ZipArchive } from './zip.ts';

/** One gloss of a term row. A redirect ([term, reasons]) says the row is a form of another term. */
export type Gloss =
  | string
  | { type: 'text'; text: string }
  | { type: 'structured-content'; content: ContentNode }
  | { type: 'image'; [k: string]: unknown }
  | [string, string[]]; // e.g. ["悪どい", ["redirected from 惡どい"]]

/** A term bank row: [term, reading, definitionTags, rules, score, glossary, sequence, termTags]. */
export type TermRow = [
  string,
  string,
  string | null,
  string,
  number,
  Gloss[],
  number,
  string,
];

/** A tag bank row: [name, category, order, notes, score]. */
type TagRow = [string, string, number, string, number];

/** index.json: the dictionary's name and revision, and (an updatable one) where newer revisions are announced. */
export interface IndexJson {
  title?: string;
  revision?: string;
  attribution?: string;
  isUpdatable?: boolean;
  indexUrl?: string;
  downloadUrl?: string;
  /** A frequency dictionary's: rank-based (1 is the most frequent) or occurrence-based (a count: higher is more frequent). */
  frequencyMode?: string;
}

type BankKind = 'term' | 'term_meta' | 'tag' | 'kanji';

/** The zip's banks of one kind (term_bank_1.json, term_bank_2.json…), in the zip's order. */
export function bankNames(zip: ZipArchive, kind: BankKind): string[] {
  const name = new RegExp(`^${kind}_bank_\\d+\\.json$`);
  return zip.names.filter(n => name.test(n));
}

/** term_bank_12.json -> 12: the bank a cache line's `k` names. */
export const bankNumber = (name: string): number =>
  Number(/^[a-z_]+_bank_(\d+)\.json$/.exec(name)?.[1] ?? NaN);

/** A JSON file of the zip, parsed; null when there is no such file. Malformed JSON throws. */
export function readZipJson(zip: ZipArchive, name: string): unknown {
  const data = zip.read(name);
  return data ? (JSON.parse(data.toString('utf8')) as unknown) : null;
}

/** Every row of the zip's banks of one kind, a bank at a time. A broken bank only loses its own rows. */
export function* bankRows(zip: ZipArchive, kind: BankKind): Generator<unknown> {
  for (const name of bankNames(zip, kind)) {
    let rows: unknown;
    try {
      rows = readZipJson(zip, name);
    } catch {
      continue;
    }
    if (Array.isArray(rows)) yield* rows as unknown[];
  }
}

export const tagRows = (zip: ZipArchive): TagRow[] =>
  [...bankRows(zip, 'tag')] as TagRow[];

/** A tag bank entry: its category (popular, archaism…) and what it means. */
export interface BadgeInfo {
  cat: string;
  notes?: string;
}

/** A tag as the popups get it, described from its dictionary's tag bank. */
export function describeTag(
  badges: Record<string, BadgeInfo>,
  label: string,
): DictBadge {
  const info = Object.hasOwn(badges, label) ? badges[label] : undefined;
  return {
    label,
    cat: info?.cat ?? '',
    ...(info?.notes ? { title: info.notes } : {}),
  };
}

/** A dictionary zip's name without .zip (any case): its cache folder, and its title when index.json gives none. */
export const zipStem = (file: string): string =>
  path.basename(file).replace(/\.zip$/i, '');
