// Dictionaries panel (download the free default ones, add / update / remove Yomitan zips, order them and turn them on or off) and the
// "no dictionary" banner.
import {
  errorMessage,
  type DictAddResponse,
  type DictBuild,
  type DictInfo,
  type DictOrderRequest,
  type DictPref,
  type DictUpdateResponse,
  type DictsResponse,
} from '../../shared/api.ts';
import {
  defaultDict,
  missingDefaults,
  type DefaultDict,
  type DefaultDictId,
} from '../../shared/default-dicts.ts';
import { escapeHtml } from '../../shared/html.ts';
import { $, api, flash, flashError } from '../lib/util.ts';
import { openSheet, registerSheet } from './sheets.ts';

/** How a dictionary being downloaded or built is named before it is installed. */
const nameOf = (id: string): string => defaultDict(id)?.name ?? id;

/** What each default dictionary is, where it is offered. */
const ABOUT: Record<DefaultDictId, { what: string; more: string }> = {
  'jitendex-yomitan.zip': {
    what: 'Words, Japanese–English',
    more: 'From JMdict, with example sentences from Tatoeba, spelling tables and notes. About 40 MB to download (170 MB on disk once set up). CC BY-SA 4.0, by Stephen Kraus.',
  },
  'KANJIDIC_english.zip': {
    what: 'Kanji',
    more: 'Click a kanji in a word for its meanings, readings and stroke count. Under 1 MB (5 MB on disk). CC BY-SA 4.0, by the EDRDG.',
  },
  'jiten_freq_global.zip': {
    what: 'Word frequency',
    more: 'How common each word is in the anime, games, novels and other media on jiten.moe; common words come first. About 8 MB (35 MB on disk). CC BY-SA 4.0, by Jiten.',
  },
};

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
  readonly #banner = $('#dict-banner');
  readonly #bannerText = $('#dict-banner-text');
  readonly #bannerGet = $<HTMLButtonElement>('#dict-banner-get');
  readonly #bannerAdd = $<HTMLButtonElement>('#dict-banner-add');
  readonly #button = $('#btn-dicts');
  readonly #input = $<HTMLInputElement>('#dict-file');
  #state: DictsResponse = { items: [], building: [] };
  #uploading: string[] = [];
  /** Default dictionaries just asked for, until the server says they are downloading. */
  #asking = new Set<DefaultDictId>();
  /** Dictionaries whose update check is under way. */
  #checking = new Set<string>();
  /** The sheet opened by itself once, on a first run with nothing installed. */
  #prompted = false;

  constructor() {
    registerSheet(this.#panel, this.#button);
    this.#bannerAdd.addEventListener('click', () => this.open());
    this.#bannerGet.addEventListener('click', () => void this.#getDefaults());
    this.#offer.addEventListener('click', e => {
      const get = (e.target as Element).closest<HTMLElement>('[data-get]');
      if (get) void this.#getDefaults(get.dataset.get);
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

  set(state: DictsResponse): void {
    this.#state = state;
    this.#render();
  }

  /** On a first run (nothing installed or on its way), open the sheet once: it is where the fix is. */
  promptIfEmpty(): void {
    const { items, building } = this.#state;
    if (this.#prompted || items.length || building.length) return;
    this.#prompted = true;
    this.open();
  }

  /** Download and install a default dictionary, or every one not installed yet. Progress comes back as `dict` events. */
  async #getDefaults(only?: string): Promise<void> {
    const wanted = this.#offered().filter(d => !only || d.id === only);
    for (const d of wanted) this.#asking.add(d.id);
    this.#render();
    await Promise.all(
      wanted.map(async ({ id, name }) => {
        try {
          await api<DictAddResponse>(
            `/api/dicts/default?id=${encodeURIComponent(id)}`,
            { method: 'POST' },
          );
        } catch (e) {
          flashError(`Could not download ${name}`, e);
        } finally {
          this.#asking.delete(id);
        }
      }),
    );
    this.#render();
  }

  /** The default dictionaries to offer: not installed, on their way or just asked for. */
  #offered(): DefaultDict[] {
    return missingDefaults(this.#state).filter(d => !this.#asking.has(d.id));
  }

  #renderOffer(): void {
    const offered = this.#offered();
    const all = offered.length > 1;
    this.#offer.hidden = !offered.length;
    this.#offer.innerHTML =
      (all
        ? '<div class="offer-head"><h3>Free dictionaries</h3><button class="btn primary small" data-get>Download all</button></div>'
        : '') +
      offered
        .map(
          ({ id, name }) => `
        <div class="offer">
          <div class="offer-head"><h3>${name} <span class="muted">${ABOUT[id].what}</span></h3><button class="btn ${all ? 'secondary' : 'primary'} small" data-get="${id}" aria-label="Download ${name}">Download</button></div>
          <p class="muted">${ABOUT[id].more}</p>
        </div>`,
        )
        .join('');
  }

  async #checkUpdate(id: string): Promise<void> {
    this.#checking.add(id);
    this.#render();
    const title = this.#state.items.find(d => d.id === id)?.title ?? id;
    try {
      const r = await api<DictUpdateResponse>(
        `/api/dicts/update?id=${encodeURIComponent(id)}`,
        { method: 'POST' },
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
        await api<DictAddResponse>(
          `/api/dicts?name=${encodeURIComponent(file.name)}`,
          { body: file },
        );
      } catch (e) {
        flashError(file.name, e);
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
        await api<DictsResponse>('/api/dicts/order', {
          json: { dicts: prefs } satisfies DictOrderRequest,
        }),
      );
    } catch (e) {
      flashError('Could not change the dictionaries', e);
      this.#render(); // put the checkbox back
    }
  }

  async #remove(id: string): Promise<void> {
    try {
      this.set(
        await api<DictsResponse>(`/api/dicts?id=${encodeURIComponent(id)}`, {
          method: 'DELETE',
        }),
      );
    } catch (e) {
      flashError('Could not remove', e);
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
    this.#renderOffer();
    this.#list.innerHTML =
      rows.join('') ||
      (this.#offer.hidden
        ? '<p class="placeholder">No dictionaries installed.</p>'
        : '');
    this.#note.hidden = items.length === 0;

    // The banner stays until a dictionary with words is ready: a kanji or frequency one alone (they finish first) finds none.
    const none = !items.some(d => d.enabled && d.words);
    const busy = building.find(b => defaultDict(b.id)?.words !== false);
    const allOff = none && !busy && items.some(d => d.words);
    this.#banner.hidden = !none;
    this.#button.classList.toggle('warn', none);
    this.#bannerGet.hidden = Boolean(
      busy || this.#uploading.length || this.#asking.size || allOff,
    );
    this.#bannerAdd.textContent = allOff ? 'Dictionaries' : 'Add your own';
    this.#bannerText.textContent = allOff
      ? 'Every word dictionary is turned off, so lookups find nothing.'
      : busy
        ? `${busy.stage === 'download' ? 'Downloading' : 'Setting up'} ${nameOf(busy.id)}${busy.pct > 0 ? ` (${busy.pct}%)` : ''}. Lookups start working when it finishes.`
        : this.#uploading.length
          ? 'Uploading your dictionary…'
          : 'Look up words with Jitendex, a free Japanese–English dictionary, plus kanji and word frequencies.';
  }
}
