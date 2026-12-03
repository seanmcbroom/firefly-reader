// A scratch folder for one test, removed when it ends. Tests never touch the repo's own config.json, data/ or dict/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

export function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firefly-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Silence console.warn / console.error for one test, returning the calls' first arguments. */
export function quiet(
  t: TestContext,
  method: 'warn' | 'error' = 'warn',
): () => string[] {
  const mock = t.mock.method(console, method, () => {});
  return () => mock.mock.calls.map(c => String(c.arguments[0]));
}
