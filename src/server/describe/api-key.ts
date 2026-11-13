// The Claude API key for scene descriptions and card translations: one saved from Settings, else ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) from the
// environment. The saved key lives in its own file under data/ (gitignored), never in config.json, which a dev checkout commits.
import fs from 'node:fs';
import path from 'node:path';
import type { ApiKeyResponse } from '../../shared/api.ts';

const hint = (key: string): string =>
  key.length > 8 ? `…${key.slice(-4)}` : '';

export class ApiKeyStore {
  readonly #file: string;
  #saved: string | null;

  constructor(file: string) {
    this.#file = file;
    let saved: string | null = null;
    try {
      saved = fs.readFileSync(file, 'utf8').trim() || null;
    } catch {
      /* none saved */
    }
    this.#saved = saved;
  }

  /** The key saved in Settings, which the client is given explicitly; null lets the SDK read the environment. */
  get saved(): string | null {
    return this.#saved;
  }

  /** Is there any key to ask Claude with? */
  get available(): boolean {
    return Boolean(
      this.#saved ??
      process.env.ANTHROPIC_API_KEY ??
      process.env.ANTHROPIC_AUTH_TOKEN,
    );
  }

  status(): ApiKeyResponse {
    if (this.#saved) return { source: 'settings', hint: hint(this.#saved) };
    const env =
      process.env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN;
    return env
      ? { source: 'environment', hint: hint(env) }
      : { source: null, hint: '' };
  }

  /** Save a key, or forget the saved one (null): the environment's key, if any, applies again. */
  save(key: string | null): void {
    if (key) {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true });
      fs.writeFileSync(this.#file, key + '\n', { mode: 0o600 });
    } else {
      fs.rmSync(this.#file, { force: true });
    }
    this.#saved = key;
  }
}
