// JSON files in the data folder (config.json, data/lookups.json) and the dictionary cache.
import fs from 'node:fs';
import path from 'node:path';

/** The parsed JSON in `file`, or null when there is no such file. Malformed JSON throws: the caller decides what that means. */
export function readJsonFile<T>(file: string): T | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return JSON.parse(text) as T;
}

/** Write `value` as JSON to a temporary file and rename it over `file`, so a crash never leaves half a file. */
export function writeJsonFile(file: string, value: unknown, indent = 0): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify(value, null, indent) + (indent ? '\n' : ''),
  );
  fs.renameSync(tmp, file);
}
