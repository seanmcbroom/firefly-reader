// The bottom line of Settings: checking for a new version and installing it, each on a click. The installed app updates itself (the
// installer restarts it); a portable copy or a source checkout gets the release's page instead.
import type { UpdateProgress, UpdateResponse } from '../../../shared/api.ts';
import { $, api, flashError } from '../../lib/util.ts';

export class UpdateLine {
  readonly #button = $<HTMLButtonElement>('#btn-update');
  readonly #note = $('#update-note');
  /** The update the last check found, which the next click gets. */
  #found: UpdateResponse | null = null;

  constructor() {
    this.#button.addEventListener('click', () => {
      if (!this.#found) void this.#check();
      else if (this.#found.canInstall) void this.#install();
      else window.open(this.#found.url, '_blank', 'noopener');
    });
  }

  apply(p: UpdateProgress): void {
    if (p.stage === 'failed') {
      flashError('Could not update', new Error(p.error));
      this.#idle();
    } else
      this.#busy(
        p.stage === 'install' ? 'Installing…' : `Downloading ${p.pct}%`,
      );
  }

  async #check(): Promise<void> {
    this.#busy('Checking…');
    this.#note.textContent = '';
    try {
      const u = await api<UpdateResponse>('/api/update');
      if (u.available) this.#found = u;
      else this.#note.textContent = ' · up to date';
    } catch (e) {
      flashError('Could not check for updates', e);
    }
    this.#idle();
  }

  async #install(): Promise<void> {
    this.#busy('Downloading 0%');
    try {
      await api('/api/update', { method: 'POST' });
    } catch (e) {
      flashError('Could not update', e);
      this.#idle();
    }
  }

  #busy(text: string): void {
    this.#button.disabled = true;
    this.#button.textContent = text;
  }

  /** Ready for a click: to check, or to get what the check found. */
  #idle(): void {
    const u = this.#found;
    this.#button.disabled = false;
    this.#button.className = `btn small ${u ? 'primary' : 'ghost'}`;
    this.#button.textContent = !u
      ? 'Check for updates'
      : `${u.canInstall ? 'Update to' : 'Get'} ${u.latest}`;
  }
}
