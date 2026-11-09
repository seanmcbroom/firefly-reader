// An entry's original rows, read back from the dictionary zip when an Anki card is made, so the card can show the
// dictionary's own formatting as Yomitan does. The cache keeps only where each row is (`k`, see build.ts), so this costs no
// memory until a card is added; then one term bank is inflated and only the wanted row is parsed.
import type { TermRow } from './build.ts';
import { openZip, type ZipFile } from './zip.ts';

/** One row of an entry as the dictionary has it, with what a card needs to draw it. */
export interface OriginalRow {
  /** The dictionary's zip name and title. */
  id: string;
  dict: string;
  row: TermRow;
  /** The dictionary's styles.css, if it has one. */
  css: string | null;
  /** Its tag bank's sort order for each tag name (Yomitan lists a row's tags in this order). */
  tagOrder: ReadonlyMap<string, number>;
  /** A file from the zip (a picture the row shows), or null. */
  file: (zipPath: string) => Buffer | null;
}

/** A row to read: which zip (its file and title), which term bank, which row in it. */
export interface RowRef {
  id: string;
  title: string;
  file: string;
  bank: number;
  row: number;
}

/** The opaque `src` item an entry carries: "<bank>:<row>:<zip name>". */
export const makeRef = (bank: number, row: number, id: string): string =>
  `${bank}:${row}:${id}`;

export function parseRef(
  ref: unknown,
): { id: string; bank: number; row: number } | null {
  const m = typeof ref === 'string' ? /^(\d+):(\d+):(.+)$/s.exec(ref) : null;
  return m?.[3] ? { id: m[3], bank: Number(m[1]), row: Number(m[2]) } : null;
}

const OPEN_SQUARE = 0x5b,
  CLOSE_SQUARE = 0x5d,
  OPEN_CURLY = 0x7b,
  CLOSE_CURLY = 0x7d,
  QUOTE = 0x22,
  BACKSLASH = 0x5c;

/**
 * The `n`th array or object in the JSON array `buf` (a term bank), without parsing the rest. Brackets, quotes and backslashes
 * are ASCII and never part of a multi-byte UTF-8 character, so the bytes can be scanned as they are.
 */
export function arrayElement(buf: Buffer, n: number): Buffer | null {
  const open = buf.indexOf(OPEN_SQUARE);
  if (open < 0) return null;
  let depth = 0,
    index = -1,
    start = 0,
    inString = false;
  for (let i = open + 1; i < buf.length; i++) {
    const c = buf[i];
    if (inString) {
      if (c === BACKSLASH) i++;
      else if (c === QUOTE) inString = false;
    } else if (c === QUOTE) inString = true;
    else if (c === OPEN_SQUARE || c === OPEN_CURLY) {
      if (depth === 0) {
        index++;
        start = i;
      }
      depth++;
    } else if (c === CLOSE_SQUARE || c === CLOSE_CURLY) {
      if (depth === 0) return null; // the end of the bank
      depth--;
      if (depth === 0 && index === n) return buf.subarray(start, i + 1);
    }
  }
  return null;
}

/** name -> order from the zip's tag banks ([name, category, order, notes, score] rows). */
function tagOrders(zip: ZipFile): Map<string, number> {
  const out = new Map<string, number>();
  for (const name of zip.names.filter(n => /^tag_bank_\d+\.json$/.test(n))) {
    try {
      for (const t of JSON.parse(
        zip.read(name)?.toString('utf8') ?? '[]',
      ) as unknown[][]) {
        if (typeof t[0] === 'string' && typeof t[2] === 'number')
          out.set(t[0], t[2]);
      }
    } catch {
      /* a broken tag bank only loses the tag order */
    }
  }
  return out;
}

/** One file from a zip, opened just for it (pictures are rare: Jitendex has a few hundred). */
function readOne(file: string, zipPath: string): Buffer | null {
  let zip: ZipFile | null = null;
  try {
    zip = openZip(file);
    return zip.read(zipPath);
  } catch {
    return null;
  } finally {
    zip?.close();
  }
}

/**
 * Read `refs` back from their zips, in order. Each zip is opened once and each term bank inflated once. A row that is no
 * longer `term` (the zip was replaced since the lookup) or can't be read is left out.
 */
export function readRows(refs: RowRef[], term: string): OriginalRow[] {
  const zips = new Map<string, ZipFile | null>();
  const banks = new Map<string, Buffer | null>();
  const styles = new Map<string, string | null>();
  const orders = new Map<string, Map<string, number>>();
  const out: OriginalRow[] = [];
  try {
    for (const ref of refs) {
      try {
        let zip = zips.get(ref.id);
        if (zip === undefined) {
          try {
            zip = openZip(ref.file);
          } catch {
            zip = null;
          }
          zips.set(ref.id, zip);
        }
        if (!zip) continue;
        const bankKey = `${ref.id}\u0000${ref.bank}`;
        let bank = banks.get(bankKey);
        if (bank === undefined) {
          bank = zip.read(`term_bank_${ref.bank}.json`);
          banks.set(bankKey, bank);
        }
        const raw = bank && arrayElement(bank, ref.row);
        if (!raw) continue;
        const row = JSON.parse(raw.toString('utf8')) as unknown;
        if (!Array.isArray(row) || row[0] !== term) continue;
        if (!styles.has(ref.id)) {
          styles.set(ref.id, zip.read('styles.css')?.toString('utf8') ?? null);
          orders.set(ref.id, tagOrders(zip));
        }
        const file = ref.file;
        out.push({
          id: ref.id,
          dict: ref.title,
          row: row as TermRow,
          css: styles.get(ref.id) ?? null,
          tagOrder: orders.get(ref.id) ?? new Map<string, number>(),
          file: p => readOne(file, p),
        });
      } catch {
        /* a broken row only loses its formatting: the card falls back to the plain glosses */
      }
    }
  } finally {
    for (const zip of zips.values()) zip?.close();
  }
  return out;
}
