// Dictionaries panel (download Jitendex, add / update / remove Yomitan zips, order them and turn them on or off) and the
// "no dictionary" banner.
import {
  JITENDEX_ID,
  errorMessage,
  type DictBuild,
  type DictInfo,
  type DictPref,
  type DictUpdateResponse,
  type DictsResponse,
  type ErrorResponse,
} from '../../shared/api.ts';
import { escapeHtml } from '../../shared/html.ts';
import { $, flash, getJson, ok, postJson } from '../lib/util.ts';
import { openSheet, registerSheet, toggleSheet } from './sheets.ts';

/** How a dictionary being downloaded or built is named before it is installed. */
const nameOf = (id: string): string => (id === JITENDEX_ID ? 'Jitendex' : id);

/** "downloading 42%", "building 30%", or "loading…" while a finished cache is read. */
function progress(b: DictBuild): string {
  if (b.stage === 'download') return `downloading ${b.pct}%`;
  return b.pct > 0 ? `building ${b.pct}%` : 'loading…';
}

export class DictPanel {
  readonly #panel = $('#dict-panel');
  readonly #list = $('#dict-list');
  readonly #note = $('#dict-order-note');
  readonly #offer = $('#dict-offer');
  readonly #get = $<HTMLButtonElement>('#dict-get');
  readonly #banner = $('#dict-banner');
  readonly #bannerText = $('#dict-banner-text');
  readonly #bannerGet = $<HTMLButtonElement>('#dict-banner-get');
  readonly #bannerAdd = $<HTMLButtonElement>('#dict-banner-add');
  readonly #button = $('#btn-dicts');
  readonly #input = $<HTMLInputElement>('#dict-file');
  #state: DictsResponse = { items: [], building: [] };
  #uploading: string[] = [];
  /** Dictionaries whose update check is under way. */
  #checking = new Set<string>();

  constructor() {
    registerSheet(this.#panel, this.#button);
    this.#button.addEventListener('click', () => this.toggle());
    this.#bannerAdd.addEventListener('click', () => this.open());
    this.#bannerGet.addEventListener('click', () => {
      void this.#getJitendex();
    });
    this.#get.addEventListener('click', () => {
      void this.#getJitendex();
    });
    $('#dict-pick').addEventListener('click', () => this.#input.click());
    this.#input.addEventListener('change', () => {
      void this.#upload([...(this.#input.files ?? [])]);
      this.#input.value = '';
    });
    this.#list.addEventListener('click', e => {
      const el = e.target instanceof Element ? e.target : null;
      const remove = el?.closest<HTMLElement>('[data-remove]')?.dataset.remove;
      if (remove) {
        void this.#remove(remove);
        return;
      }
      const update = el?.closest<HTMLElement>('[data-update]')?.dataset.update;
      if (update) {
        void this.#checkUpdate(update);
        return;
      }
      const move = el?.closest<HTMLButtonElement>('[data-move]');
      if (move?.dataset.move)
        this.#move(move.dataset.move, Number(move.dataset.dir));
    });
    this.#list.addEventListener('change', e => {
      const box = e.target instanceof HTMLInputElement ? e.target : null;
      const id = box?.dataset.toggle;
      if (box && id)
        void this.#arrange(
          this.#state.items.map(d => ({
            id: d.id,
            enabled: d.id === id ? box.checked : d.enabled,
          })),
        );
    });
    const drop = $('#dict-drop');
    drop.addEventListener('dragover', e => {
      e.preventDefault();
      drop.classList.add('over');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', e => {
      e.preventDefault();
      drop.classList.remove('over');
      void this.#upload([...(e.dataTransfer?.files ?? [])]);
    });
    this.#render();
  }

  open(): void {
    openSheet(this.#panel);
  }
  toggle(): void {
    toggleSheet(this.#panel);
  }

  get empty(): boolean {
    return this.#state.items.length === 0 && this.#state.building.length === 0;
  }

  set(state: DictsResponse): void {
    this.#state = state;
    this.#render();
  }

  /** Download and install the default dictionary. Progress comes back as `dict` events. */
  async #getJitendex(): Promise<void> {
    this.#get.disabled = this.#bannerGet.disabled = true;
    try {
      ok(
        await getJson<{ id: string } | ErrorResponse>('/api/dicts/jitendex', {
          method: 'POST',
        }),
      );
    } catch (e) {
      flash(`Could not download Jitendex: ${errorMessage(e)}`, true);
    } finally {
      this.#render();
    }
  }

  async #checkUpdate(id: string): Promise<void> {
    this.#checking.add(id);
    this.#render();
    const title = this.#state.items.find(d => d.id === id)?.title ?? id;
    try {
      const r = ok(
        await getJson<DictUpdateResponse | ErrorResponse>(
          `/api/dicts/update?id=${encodeURIComponent(id)}`,
          { method: 'POST' },
        ),
      );
      flash(
        r.status === 'updating'
          ? `Updating ${title} to ${r.latest}…`
          : `${title} is up to date (${r.revision})`,
      );
    } catch (e) {
      flash(errorMessage(e), true);
    } finally {
      this.#checking.delete(id);
      this.#render();
    }
  }

  async #upload(files: File[]): Promise<void> {
    for (const file of files) {
      if (!file.name.toLowerCase().endsWith('.zip')) {
        flash(`${file.name}: not a .zip`, true);
        continue;
      }
      this.#uploading.push(file.name);
      this.#render();
      try {
        ok(
          await getJson<{ id: string } | ErrorResponse>(
            `/api/dicts?name=${encodeURIComponent(file.name)}`,
            { method: 'POST', body: file },
          ),
        );
      } catch (e) {
        flash(`${file.name}: ${errorMessage(e)}`, true);
      } finally {
        this.#uploading = this.#uploading.filter(n => n !== file.name);
        this.#render();
      }
    }
  }

  /** Move a dictionary one place up (-1) or down (1). */
  #move(id: string, dir: number): void {
    const prefs: DictPref[] = this.#state.items.map(d => ({
      id: d.id,
      enabled: d.enabled,
    }));
    const i = prefs.findIndex(p => p.id === id);
    const j = i + dir;
    const a = prefs[i],
      b = prefs[j];
    if (!a || !b) return;
    prefs[i] = b;
    prefs[j] = a;
    void this.#arrange(prefs);
  }

  /** Save the order and switches. Turning one on loads it again; its progress comes back as `dict` events. */
  async #arrange(prefs: DictPref[]): Promise<void> {
    try {
      this.set(
        ok(
          await postJson<DictsResponse | ErrorResponse>('/api/dicts/order', {
            dicts: prefs,
          }),
        ),
      );
    } catch (e) {
      flash(`Could not change the dictionaries: ${errorMessage(e)}`, true);
      this.#render(); // put the checkbox back
    }
  }

  async #remove(id: string): Promise<void> {
    try {
      this.set(
        ok(
          await getJson<DictsResponse | ErrorResponse>(
            `/api/dicts?id=${encodeURIComponent(id)}`,
            { method: 'DELETE' },
          ),
        ),
      );
    } catch (e) {
      flash(`Could not remove: ${errorMessage(e)}`, true);
    }
  }

  /**
   * An installed dictionary: its on/off switch, name and size (or "off"), its revision, buttons to move it up and down, to
   * update and remove it (or an update's progress), its credits. `last`: it is the bottom one; `frozen`: something is
   * loading, so the order stays put meanwhile.
   */
  #row(
    d: DictInfo,
    i: number,
    last: boolean,
    busy: DictBuild | undefined,
    frozen: boolean,
  ): string {
    const id = escapeHtml(d.id),
      title = escapeHtml(d.title);
    const on = d.enabled || busy !== undefined;
    const toggle =
      `<input type="checkbox" class="dicton" data-toggle="${id}" ${d.enabled ? 'checked' : ''} ${busy ? 'disabled' : ''}` +
      ` title="${d.enabled ? 'On. Turn off to unload it' : 'Off. Turn on to load it'}" aria-label="Use ${title}">`;
    const move =
      '<span class="dictmove">' +
      `<button class="btn ghost small" data-move="${id}" data-dir="-1" ${i === 0 || frozen ? 'disabled' : ''} title="Move up" aria-label="Move ${title} up">↑</button>` +
      `<button class="btn ghost small" data-move="${id}" data-dir="1" ${last || frozen ? 'disabled' : ''} title="Move down" aria-label="Move ${title} down">↓</button>` +
      '</span>';
    const actions = busy
      ? `<span class="muted">${progress(busy)}</span>`
      : `${d.enabled && d.updatable ? `<button class="btn ghost small" data-update="${id}" ${this.#checking.has(d.id) ? 'disabled' : ''} title="Check for a newer revision">${this.#checking.has(d.id) ? 'Checking…' : 'Update'}</button>` : ''}` +
        `<button class="btn ghost small" data-remove="${id}" title="Remove ${title}">Remove</button>`;
    const credits = d.attribution
      ? `<details class="credits"><summary>Credits</summary><p>${escapeHtml(d.attribution)}</p></details>`
      : '';
    const size = on
      ? `${d.entries.toLocaleString()} entries${d.revision && !d.title.includes(d.revision) ? ` · ${escapeHtml(d.revision)}` : ''}`
      : 'off, not loaded';
    return `
      <div class="dictrow item${on ? '' : ' off'}">
        ${toggle}
        <div class="dictname"><span title="${title}">${title}</span><span class="muted">${size}</span></div>
        ${move}
        <span class="dictacts">${actions}</span>
        ${credits}
      </div>`;
  }

  #render(): void {
    const { items, building } = this.#state;
    const installed = new Set(items.map(d => d.id));
    const frozen = building.length > 0;
    const rows = [
      ...items.map((d, i) =>
        this.#row(
          d,
          i,
          i === items.length - 1,
          building.find(b => b.id === d.id),
          frozen,
        ),
      ),
      ...building
        .filter(b => !installed.has(b.id))
        .map(
          b => `
        <div class="dictrow"><div class="dictname"><span>${escapeHtml(nameOf(b.id))}</span></div><span class="muted">${progress(b)}</span></div>`,
        ),
      ...this.#uploading.map(
        n =>
          `<div class="dictrow"><div class="dictname"><span>${escapeHtml(n)}</span></div><span class="muted">uploading…</span></div>`,
      ),
    ];
    // The default dictionary is offered until it is installed (or on its way).
    const jitendex = building.find(b => b.id === JITENDEX_ID);
    const hasJitendex =
      installed.has(JITENDEX_ID) ||
      items.some(d => d.title.startsWith('Jitendex'));
    this.#offer.hidden = hasJitendex || Boolean(jitendex);
    this.#get.disabled = false;
    this.#list.innerHTML =
      rows.join('') ||
      (this.#offer.hidden
        ? '<p class="muted">No dictionaries installed.</p>'
        : '');
    this.#note.hidden = items.length === 0;

    const none = items.length === 0;
    const allOff = !none && !building.length && items.every(d => !d.enabled);
    this.#banner.hidden = !none && !allOff;
    this.#button.classList.toggle('warn', none || allOff);
    const busy = building[0];
    this.#bannerGet.hidden = Boolean(busy || this.#uploading.length || allOff);
    this.#bannerGet.disabled = false;
    this.#bannerAdd.textContent = allOff ? 'Dictionaries' : 'Add your own';
    this.#bannerText.textContent = allOff
      ? 'Every dictionary is turned off, so lookups find nothing.'
      : busy
        ? `${busy.stage === 'download' ? 'Downloading' : 'Setting up'} ${nameOf(busy.id)}${busy.pct > 0 ? ` (${busy.pct}%)` : ''}. Lookups start working when it finishes.`
        : this.#uploading.length
          ? 'Uploading your dictionary…'
          : 'Look up words with Jitendex, a free Japanese–English dictionary.';
  }
}
