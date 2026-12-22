// Frequency rows: read from a zip's term_meta rows, written to the cache (freq.txt, freq.idx), and found there again.
import fs from 'node:fs';
import path from 'node:path';
import { readLine } from './cache-files.ts';

/**
 * One frequency row of a term, as freq.txt keeps it: [reading ('' when the row names none: every reading), value, the
 * dictionary's own text for it when that is not just the number (Jiten's "2571㋕": the rank written in kana)].
 */
export type FreqRow = [string, number, string?];

/** A frequency's value and its own text: a number, a string ("12k" counts as 12), or { value, displayValue }. */
function freqValue(f: unknown): [number, string?] | null {
  if (typeof f === 'number') return Number.isFinite(f) ? [f] : null;
  if (typeof f === 'string') {
    const n = parseFloat(f);
    return Number.isFinite(n) ? [n, f] : null;
  }
  const o = f as { value?: unknown; displayValue?: unknown } | null;
  if (!o || typeof o.value !== 'number' || !Number.isFinite(o.value))
    return null;
  return typeof o.displayValue === 'string'
    ? [o.value, o.displayValue]
    : [o.value];
}

/** The frequency row in a term_meta row's data: a value, or { reading, frequency: value }. Null when it has no number. */
export function parseFreq(data: unknown): FreqRow | null {
  const d = data as { reading?: unknown; frequency?: unknown } | null;
  const withReading =
    d !== null && typeof d === 'object' && typeof d.reading === 'string';
  const v = freqValue(withReading ? d.frequency : data);
  if (!v) return null;
  const [value, text] = v;
  const row: FreqRow = [withReading ? String(d.reading) : '', value];
  if (text !== undefined && text !== String(value)) row.push(text);
  return row;
}

/** Terms compare as JavaScript strings do (UTF-16 code units): the order freq.txt is sorted in and searched by. */
const compareTerms = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Write the frequency rows, one term a line ("term<TAB>[rows]") sorted by term, to freq.txt, and where each line starts (and
 * where the file ends) to freq.idx as 32-bit numbers, so a lookup can binary search the file without loading it.
 */
export function writeFreq(
  cacheDir: string,
  freq: Map<string, FreqRow[]>,
): void {
  const terms = [...freq.keys()].sort(compareTerms);
  const offsets = new Uint32Array(terms.length + 1);
  const parts: Buffer[] = [];
  let at = 0;
  for (const [i, term] of terms.entries()) {
    offsets[i] = at;
    const line = Buffer.from(`${term}\t${JSON.stringify(freq.get(term))}\n`);
    parts.push(line);
    at += line.length;
  }
  offsets[terms.length] = at;
  fs.writeFileSync(path.join(cacheDir, 'freq.txt'), Buffer.concat(parts));
  fs.writeFileSync(path.join(cacheDir, 'freq.idx'), offsets);
}

/** An open freq.txt, and where its lines start (one more than it has: the last is the file's end). */
export interface FreqFile {
  fd: number;
  offsets: Uint32Array;
  count: number;
}

/** freq.txt and freq.idx of a cache. */
export function openFreq(cacheDir: string): FreqFile {
  const idx = fs.readFileSync(path.join(cacheDir, 'freq.idx'));
  // A copy, so the numbers are aligned whatever Buffer pool the file landed in.
  const offsets = new Uint32Array(
    idx.buffer.slice(idx.byteOffset, idx.byteOffset + idx.length),
  );
  return {
    fd: fs.openSync(path.join(cacheDir, 'freq.txt'), 'r'),
    offsets,
    count: offsets.length - 1,
  };
}

/** A term's frequency rows: a binary search of freq.txt, reading one line per step. */
export function freqRows(f: FreqFile, term: string): FreqRow[] {
  let lo = 0,
    hi = f.count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const at = f.offsets[mid] ?? 0;
    const len = (f.offsets[mid + 1] ?? at) - at - 1;
    const line = readLine(f.fd, at, len);
    const tab = line.indexOf('\t');
    const c = compareTerms(line.slice(0, tab), term);
    if (c === 0) return JSON.parse(line.slice(tab + 1)) as FreqRow[];
    if (c < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return [];
}
