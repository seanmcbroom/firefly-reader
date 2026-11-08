// Settings sheet. For now: Anki (where cards go and what goes on them).
import type { AnkiConfig, AnkiSettingsResponse, AnkiStatusResponse, ErrorResponse, OcrSettingsResponse, ServerEvent } from '../../shared/api.ts';
import { isError } from '../../shared/api.ts';
import { $, errorMessage, esc, flash, getJson } from '../lib/util.ts';

/** A likely template for a note field, judged from its name, so setup is mostly clicking Save. */
function suggest(field: string): string {
  const n = field.toLowerCase();
  if (/^(expression|word|vocab|front|term|japanese|kanji)$/.test(n)) return '{expression}';
  if (/reading|kana|furigana|pronunciation/.test(n)) return '{reading}';
  if (/sentence|context|example/.test(n)) return '{sentence}';
  if (/meaning|definition|glossary|back|english/.test(n)) return '{glossary}';
  if (/picture|image|screenshot|snapshot/.test(n)) return '{screenshot}';
  return '';
}

export class SettingsPanel {
  /** Called after Anki settings are saved, with whether add buttons should now show. */
  onSaved: ((configured: boolean) => void) | null = null;

  readonly #panel = $('#settings-panel');
  readonly #state = $('#anki-state');
  readonly #deck = $<HTMLSelectElement>('#anki-deck');
  readonly #model = $<HTMLSelectElement>('#anki-model');
  readonly #fields = $('#anki-fields');
  readonly #tags = $<HTMLInputElement>('#anki-tags');
  readonly #dupes = $<HTMLInputElement>('#anki-dupes');
  #config: AnkiConfig | null = null;
  readonly #ocrEngine = $<HTMLSelectElement>('#ocr-engine');
  readonly #freeCursor = $<HTMLSelectElement>('#free-cursor');
  readonly #readHeight = $<HTMLSelectElement>('#read-height');
  readonly #ocrState = $('#ocr-state');
  readonly #ocrMeiki = $('#ocr-meiki');
  readonly #ocrNote = $('#ocr-meiki-note');
  readonly #ocrProgress = $('#ocr-progress');
  readonly #ocrDownload = $<HTMLButtonElement>('#ocr-download');

  constructor() {
    $('#anki-refresh').addEventListener('click', () => { void this.refresh(); });
    $('#anki-save').addEventListener('click', () => { void this.#save(); });
    this.#model.addEventListener('change', () => { void this.#loadFields(this.#model.value, true); });
    this.#ocrEngine.addEventListener('change', () => { void this.#setEngine(this.#ocrEngine.value); });
    this.#readHeight.addEventListener('change', () => {
      void fetch('/api/overlay/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ readHeight: Number(this.#readHeight.value) }),
      }).catch((e: unknown) => flash(`Could not save: ${errorMessage(e)}`, true));
    });
    this.#freeCursor.addEventListener('change', () => {
      void fetch('/api/overlay/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ freeCursor: this.#freeCursor.value }),
      }).catch((e: unknown) => flash(`Could not save: ${errorMessage(e)}`, true));
    });
    this.#ocrDownload.addEventListener('click', () => {
      this.#ocrDownload.disabled = true;
      this.#ocrProgress.textContent = 'Starting…';
      void fetch('/api/ocr/models', { method: 'POST' });
    });
  }

  get isOpen(): boolean { return !this.#panel.hidden; }

  toggle(): void {
    if (this.isOpen) { this.#panel.hidden = true; return; }
    document.querySelectorAll<HTMLElement>('.sheet').forEach((s) => { s.hidden = true; });
    this.#panel.hidden = false;
    void this.refresh();
  }

  /** Server events about the text reader: a download's progress, or the engine changing. */
  apply(ev: ServerEvent): void {
    if (ev.type === 'ocr-models') {
      if (ev.error) this.#ocrProgress.textContent = ev.error;
      else if (ev.downloading) this.#ocrProgress.textContent = `Downloading… ${ev.pct}%`;
      else void this.#refreshOcr();
    } else if (ev.type === 'ocr-engine') void this.#refreshOcr();
  }

  async #setEngine(engine: string): Promise<void> {
    try {
      const out = await getJson<OcrSettingsResponse | ErrorResponse>('/api/ocr/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine }),
      });
      if (isError(out)) throw new Error(out.error);
      this.#renderOcr(out);
    } catch (e) {
      flash(`Could not switch: ${errorMessage(e)}`, true);
    }
  }

  async #refreshOcr(): Promise<void> {
    try { this.#renderOcr(await getJson<OcrSettingsResponse>('/api/ocr/settings')); } catch { /* server unreachable: leave as is */ }
  }

  #renderOcr(s: OcrSettingsResponse): void {
    this.#ocrEngine.value = s.engine;
    const label = s.engine === 'meiki' ? 'MeikiOCR' : 'Windows OCR';
    this.#ocrState.className = s.ready ? 'ok' : s.error ? 'bad' : '';
    this.#ocrState.textContent = s.ready ? `${label} is ready.` : (s.error ?? `Starting ${label}…`);
    // The download block is only relevant while MeikiOCR is the chosen engine and not yet set up.
    const m = s.meiki;
    const needsSetup = s.engine === 'meiki' && (!m.runtime || !m.installed || m.downloading);
    this.#ocrMeiki.hidden = !needsSetup;
    this.#ocrNote.textContent = !m.runtime
      ? 'MeikiOCR needs the onnxruntime-node package. Run "npm install" in the Blueberry folder, then restart.'
      : 'Two models, about 31 MB from Hugging Face (LGPL-3.0). It runs on the CPU. Horizontal text only; vertical text is not supported yet.';
    this.#ocrDownload.disabled = !m.runtime || m.downloading;
    this.#ocrProgress.textContent = m.error ?? (m.downloading ? `Downloading… ${m.pct}%` : '');
  }

  async refresh(): Promise<void> {
    void this.#refreshOcr();
    void getJson<{ freeCursor: string; readHeight: number }>('/api/overlay/settings').then((o) => { this.#freeCursor.value = o.freeCursor; this.#readHeight.value = String(o.readHeight); }).catch(() => { /* keep the default */ });
    this.#state.textContent = 'Checking Anki…';
    try {
      const [settings, status] = await Promise.all([
        getJson<AnkiSettingsResponse>('/api/anki/settings'),
        getJson<AnkiStatusResponse>('/api/anki/status'),
      ]);
      this.#config = settings.config;
      this.#renderStatus(status);
      const saved = settings.config;
      this.#fill(this.#deck, status.decks, saved.deck, 'Choose a deck');
      this.#fill(this.#model, status.models, saved.model, 'Choose a note type');
      this.#tags.value = saved.tags.join(', ');
      this.#dupes.checked = saved.allowDuplicates;
      if (this.#model.value && status.connected) await this.#loadFields(this.#model.value, false);
      else this.#fields.replaceChildren();
    } catch (e) {
      this.#state.textContent = errorMessage(e);
    }
  }

  #renderStatus(s: AnkiStatusResponse): void {
    this.#state.className = s.connected ? 'ok' : 'bad';
    this.#state.textContent = s.connected
      ? `Connected to Anki (AnkiConnect v${s.version ?? '?'}).`
      : (s.error ?? "Can't reach Anki.");
    this.#deck.disabled = this.#model.disabled = !s.connected;
  }

  #fill(select: HTMLSelectElement, options: string[], current: string, placeholder: string): void {
    const all = options.includes(current) || !current ? options : [current, ...options];
    select.innerHTML = [`<option value="">${esc(placeholder)}</option>`, ...all.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`)].join('');
    select.value = current;
  }

  /** One template input per field of the chosen note type. Fields keep their saved template; new ones get a suggestion. */
  async #loadFields(model: string, modelChanged: boolean): Promise<void> {
    const out = await getJson<{ fields: string[] } | ErrorResponse>(`/api/anki/fields?model=${encodeURIComponent(model)}`);
    if (isError(out)) { this.#fields.textContent = out.error; return; }
    const saved = !modelChanged && this.#config?.model === model ? this.#config.fields : {};
    this.#fields.innerHTML = out.fields.map((f) => `
      <label class="fieldrow"><span>${esc(f)}</span>
        <input type="text" data-field="${esc(f)}" list="anki-tokens" value="${esc(saved[f] ?? suggest(f))}" placeholder="leave empty to skip" spellcheck="false">
      </label>`).join('');
  }

  async #save(): Promise<void> {
    const fields: Record<string, string> = {};
    this.#fields.querySelectorAll<HTMLInputElement>('input[data-field]').forEach((i) => {
      if (i.value.trim()) fields[i.dataset.field ?? ''] = i.value.trim();
    });
    try {
      const out = await getJson<AnkiSettingsResponse | ErrorResponse>('/api/anki/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deck: this.#deck.value, model: this.#model.value, fields,
          tags: this.#tags.value.split(',').map((t) => t.trim()).filter(Boolean), allowDuplicates: this.#dupes.checked,
        }),
      });
      if (isError(out)) throw new Error(out.error);
      this.#config = out.config;
      flash(out.configured ? 'Anki settings saved. Entries now have a + button.' : 'Anki settings saved. Pick a deck, a note type and at least one field to turn on the + button.');
      this.onSaved?.(out.configured);
    } catch (e) {
      flash(`Could not save: ${errorMessage(e)}`, true);
    }
  }
}
