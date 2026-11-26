// Settings > Scene description: the Claude API key (checked with Claude before it is saved), or the one from the environment.
import type { ApiKeyRequest, ApiKeyResponse } from '../../../shared/api.ts';
import { errorMessage } from '../../../shared/api.ts';
import { $, api, flash, setChip, setNote } from '../../lib/util.ts';
import { load } from './section.ts';

const ENDPOINT = '/api/describe/key';

export class ClaudeSection {
  /** Called after the key is saved or removed (the scene description UI shows or hides with it). */
  onChanged: (() => void) | null = null;

  readonly #chip = $('#claude-chip');
  readonly #note = $('#claude-state');
  readonly #key = $<HTMLInputElement>('#claude-key');
  readonly #save = $<HTMLButtonElement>('#claude-save');
  readonly #remove = $<HTMLButtonElement>('#claude-remove');

  constructor() {
    this.#save.addEventListener('click', () => {
      void this.#saveKey(this.#key.value.trim());
    });
    this.#key.addEventListener('keydown', e => {
      if (e.key === 'Enter') void this.#saveKey(this.#key.value.trim());
    });
    this.#remove.addEventListener('click', () => {
      void this.#saveKey(null);
    });
  }

  refresh(): Promise<void> {
    return load<ApiKeyResponse>(ENDPOINT, k => this.#render(k));
  }

  /** Check and save a key (Claude is asked whether it accepts it), or remove the saved one (null). */
  async #saveKey(key: string | null): Promise<void> {
    if (key === '') {
      flash('Paste your Claude API key first', true);
      return;
    }
    this.#save.disabled = this.#remove.disabled = true;
    if (key) setNote(this.#note, 'Checking the key with Claude…');
    try {
      this.#render(
        await api<ApiKeyResponse>(ENDPOINT, {
          json: { apiKey: key } satisfies ApiKeyRequest,
        }),
      );
      this.#key.value = '';
      flash(
        key ? 'API key saved. Scene descriptions are on.' : 'API key removed.',
      );
      this.onChanged?.();
    } catch (e) {
      setNote(this.#note, errorMessage(e), 'bad');
    } finally {
      this.#save.disabled = this.#remove.disabled = false;
    }
  }

  #render(k: ApiKeyResponse): void {
    if (k.source === 'settings')
      setChip(
        this.#chip,
        'ok',
        k.hint ? `Key ${k.hint}` : 'Key saved',
        'Using the key saved here',
      );
    else if (k.source === 'environment')
      setChip(
        this.#chip,
        'ok',
        'From Windows',
        `Using ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) from Windows${k.hint ? ` (${k.hint})` : ''}. A key saved here takes its place.`,
      );
    else
      setChip(
        this.#chip,
        '',
        'No key',
        'Scene descriptions are off until you add a key',
      );
    setNote(this.#note, '');
    this.#key.placeholder =
      k.source === 'settings' ? 'Paste a new key to replace it' : 'sk-ant-…';
    this.#remove.hidden = k.source !== 'settings';
  }
}
