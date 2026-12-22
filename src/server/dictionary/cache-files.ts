// Reading the cache's files (docs/dictionary.md lists them): the small ones whole, single lines of the big ones by offset.
import fs from 'node:fs';

/** A cache file, or null when it is missing or unreadable (the cache is then rebuilt). */
export function readCacheJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** `len` bytes at `at` of an open file, as text: one line, without its line break. */
export function readLine(fd: number, at: number, len: number): string {
  const buf = Buffer.allocUnsafe(len);
  fs.readSync(fd, buf, 0, len, at);
  return buf.toString('utf8');
}

/** The JSON line at `at`. */
export const readJsonLine = <T>(fd: number, at: number, len: number): T =>
  JSON.parse(readLine(fd, at, len)) as T;
