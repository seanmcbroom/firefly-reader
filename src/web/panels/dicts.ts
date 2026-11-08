// Dictionaries panel (add / remove Yomitan zips) and the "no dictionary installed" banner.
import type { DictsResponse, ErrorResponse } from '../../shared/api.ts';
import { $, errorMessage, esc, flash, getJson, ok } from '../lib/util.ts';
import { openSheet, registerSheet, toggleSheet } from './sheets.ts';

export class DictPanel {
  readonly #panel = $('#dict-panel');
  readonly #list = $('#dict-list');
  readonly #banner = $('#dict-banner');
  readonly #bannerText = $('#dict-banner-text');
  readonly #button = $('#btn-dicts');
  readonly #input = $<HTMLInputElement>('#dict-file');
  #state: DictsResponse = { items: [], building: [] };
  #uploading: string[] = [];

  constructor() {
    registerSheet(this.#panel, this.#button);
    this.#button.addEventListener('click', () => this.toggle());
    $('#dict-banner-add').addEventListener('click', () => this.open());
    $('#dict-pick').addEventListener('click', () => this.#input.click());
    this.#input.addEventListener('change', () => {
      void this.#upload([...(this.#input.files ?? [])]);
      this.#input.value = '';
    });
    this.#list.addEventListener('click', (e) => {
      const id = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-remove]')?.dataset.remove : undefined;
      if (id) void this.#remove(id);
    });
    const drop = $('#dict-drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      void this.#upload([...(e.dataTransfer?.files ?? [])]);
    });
    this.#render();
  }

  open(): void { openSheet(this.#panel); }
  toggle(): void { toggleSheet(this.#panel); }

  get empty(): boolean { return this.#state.items.length === 0 && this.#state.building.length === 0; }

  set(state: DictsResponse): void {
    this.#state = state;
    this.#render();
  }

  async #upload(files: File[]): Promise<void> {
    for (const file of files) {
      if (!file.name.toLowerCase().endsWith('.zip')) { flash(`${file.name}: not a .zip`, true); continue; }
      this.#uploading.push(file.name);
      this.#render();
      try {
        ok(await getJson<{ id: string } | ErrorResponse>(`/api/dicts?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file }));
      } catch (e) {
        flash(`${file.name}: ${errorMessage(e)}`, true);
      } finally {
        this.#uploading = this.#uploading.filter((n) => n !== file.name);
        this.#render();
      }
    }
  }

  async #remove(id: string): Promise<void> {
    try {
      this.set(ok(await getJson<DictsResponse | ErrorResponse>(`/api/dicts?id=${encodeURIComponent(id)}`, { method: 'DELETE' })));
    } catch (e) {
      flash(`Could not remove: ${errorMessage(e)}`, true);
    }
  }

  #render(): void {
    const { items, building } = this.#state;
    const rows = [
      ...items.map((d) => `
        <div class="dictrow"><span>${esc(d.title)}</span><span class="muted">${d.entries.toLocaleString()} entries</span>
        <button class="btn ghost small" data-remove="${esc(d.id)}" title="Remove ${esc(d.title)}">Remove</button></div>`),
      ...building.map((b) => `
        <div class="dictrow"><span>${esc(b.id)}</span><span class="muted">${b.pct > 0 ? `building ${b.pct}%` : 'loading…'}</span></div>`),
      ...this.#uploading.map((n) => `<div class="dictrow"><span>${esc(n)}</span><span class="muted">uploading…</span></div>`),
    ];
    this.#list.innerHTML = rows.join('') || '<p class="muted">No dictionaries installed.</p>';

    const none = items.length === 0;
    this.#banner.hidden = !none;
    this.#button.classList.toggle('warn', none);
    this.#bannerText.textContent = building.length || this.#uploading.length
      ? 'Setting up your dictionary. Lookups start working when it finishes.'
      : 'Add a dictionary to look up words.';
  }
}
