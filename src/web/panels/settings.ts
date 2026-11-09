// Settings sheet: the Desktop overlay (free cursor, read strip), what the dictionary popup shows, the text reader (engine,
// MeikiOCR models), the Claude API key for scene descriptions, Anki, and starting with Windows.
import {
  isError, type AnkiConfig, type AnkiSettingsResponse, type AnkiStatusResponse, type ApiKeyResponse, type DictSettings, type ErrorResponse,
  type OcrSettingsResponse, type OverlaySettingsResponse, type ServerEvent, type StartupSettingsResponse,
} from '../../shared/api.ts';
import { $, ENGINE_LABEL, errorMessage, esc, flash, getJson, ok, postJson } from '../lib/util.ts';
import { registerSheet, toggleSheet } from './sheets.ts';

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
  /** Called after the Claude API key is saved or removed (the status bar's Scene AI chip follows it). */
  onApiKeyChanged: (() => void) | null = null;

  readonly #panel = $('#settings-panel');
  readonly #state = $('#anki-state');
  readonly #deck = $<HTMLSelectElement>('#anki-deck');
  readonly #model = $<HTMLSelectElement>('#anki-model');
  readonly #fields = $('#anki-fields');
  readonly #tags = $<HTMLInputElement>('#anki-tags');
  readonly #dupes = $<HTMLInputElement>('#anki-dupes');
  #config: AnkiConfig | null = null;
  readonly #ocrEngine = $<HTMLSelectElement>('#ocr-engine');
  readonly #ocrDevice = $<HTMLSelectElement>('#ocr-device');
  readonly #ocrDeviceRow = $('#ocr-device-row');
  readonly #freeCursor = $<HTMLSelectElement>('#free-cursor');
  readonly #readHeight = $<HTMLSelectElement>('#read-height');
  readonly #ocrState = $('#ocr-state');
  readonly #ocrMeiki = $('#ocr-meiki');
  readonly #ocrNote = $('#ocr-meiki-note');
  readonly #ocrProgress = $('#ocr-progress');
  readonly #ocrDownload = $<HTMLButtonElement>('#ocr-download');
  readonly #claudeState = $('#claude-state');
  readonly #claudeKey = $<HTMLInputElement>('#claude-key');
  readonly #claudeSave = $<HTMLButtonElement>('#claude-save');
  readonly #claudeRemove = $<HTMLButtonElement>('#claude-remove');
  readonly #startup = $<HTMLInputElement>('#start-with-windows');
  readonly #startupNote = $('#startup-note');
  readonly #dictExamples = $<HTMLInputElement>('#dict-examples');
  readonly #dictForms = $<HTMLInputElement>('#dict-forms');

  constructor() {
    const opener = $('#btn-settings');
    registerSheet(this.#panel, opener);
    opener.addEventListener('click', () => this.toggle());
    $('#anki-refresh').addEventListener('click', () => { void this.refresh(); });
    $('#anki-save').addEventListener('click', () => { void this.#save(); });
    this.#model.addEventListener('change', () => { void this.#loadFields(this.#model.value, true); });
    this.#ocrEngine.addEventListener('change', () => { void this.#setOcr({ engine: this.#ocrEngine.value }); });
    this.#ocrDevice.addEventListener('change', () => { void this.#setOcr({ device: this.#ocrDevice.value }); });
    this.#readHeight.addEventListener('change', () => { void this.#saveOverlay({ readHeight: Number(this.#readHeight.value) }); });
    this.#freeCursor.addEventListener('change', () => { void this.#saveOverlay({ freeCursor: this.#freeCursor.value }); });
    this.#claudeSave.addEventListener('click', () => { void this.#saveKey(this.#claudeKey.value.trim()); });
    this.#claudeKey.addEventListener('keydown', (e) => { if (e.key === 'Enter') void this.#saveKey(this.#claudeKey.value.trim()); });
    this.#claudeRemove.addEventListener('click', () => { void this.#saveKey(null); });
    this.#startup.addEventListener('change', () => { void this.#setStartup(this.#startup.checked); });
    this.#dictExamples.addEventListener('change', () => { void this.#saveDict({ examples: this.#dictExamples.checked }); });
    this.#dictForms.addEventListener('change', () => { void this.#saveDict({ forms: this.#dictForms.checked }); });
    this.#ocrDownload.addEventListener('click', () => {
      this.#ocrDownload.disabled = true;
      this.#ocrProgress.textContent = 'Starting…';
      fetch('/api/ocr/models', { method: 'POST' }).catch((e: unknown) => flash(`Could not start the download: ${errorMessage(e)}`, true));
    });
  }

  toggle(): void {
    if (toggleSheet(this.#panel)) void this.refresh();
  }

  /** Server events: a text reader download's progress, the engine changing, or what the dictionary popup shows. */
  apply(ev: ServerEvent): void {
    if (ev.type === 'dict-settings') this.#renderDict(ev);
    else if (ev.type === 'ocr-models') {
      if (ev.error) this.#ocrProgress.textContent = ev.error;
      else if (ev.downloading) this.#ocrProgress.textContent = `Downloading… ${ev.pct}%`;
      else void this.#refreshOcr();
    } else if (ev.type === 'ocr-engine') void this.#refreshOcr();
  }

  #renderDict(s: DictSettings): void {
    this.#dictExamples.checked = s.examples;
    this.#dictForms.checked = s.forms;
  }

  async #saveDict(patch: Partial<DictSettings>): Promise<void> {
    try {
      this.#renderDict(ok(await postJson<DictSettings | ErrorResponse>('/api/dicts/settings', patch))); // every page also gets a dict-settings event
    } catch (e) {
      flash(`Could not save: ${errorMessage(e)}`, true);
    }
  }

  async #refreshDict(): Promise<void> {
    try { this.#renderDict(await getJson<DictSettings>('/api/dicts/settings')); } catch { /* keep what is shown */ }
  }

  async #saveOverlay(patch: Partial<Record<keyof OverlaySettingsResponse, unknown>>): Promise<void> {
    try {
      ok(await postJson<OverlaySettingsResponse | ErrorResponse>('/api/overlay/settings', patch));
    } catch (e) {
      flash(`Could not save: ${errorMessage(e)}`, true);
    }
  }

  async #refreshOverlay(): Promise<void> {
    try {
      const o = await getJson<OverlaySettingsResponse>('/api/overlay/settings');
      this.#freeCursor.value = o.freeCursor;
      this.#readHeight.value = String(o.readHeight);
    } catch { /* keep the defaults shown */ }
  }

  async #setOcr(patch: { engine?: string; device?: string }): Promise<void> {
    try {
      this.#renderOcr(ok(await postJson<OcrSettingsResponse | ErrorResponse>('/api/ocr/settings', patch)));
    } catch (e) {
      flash(`Could not switch: ${errorMessage(e)}`, true);
    }
  }

  async #refreshOcr(): Promise<void> {
    try { this.#renderOcr(await getJson<OcrSettingsResponse>('/api/ocr/settings')); } catch { /* server unreachable: leave as is */ }
  }

  #renderOcr(s: OcrSettingsResponse): void {
    this.#ocrEngine.value = s.engine;
    this.#ocrDevice.value = s.device;
    this.#ocrDeviceRow.hidden = s.engine !== 'meiki';
    const label = ENGINE_LABEL[s.engine];
    // MeikiOCR says where it runs; set to the GPU but on the CPU, it says why.
    const where = s.engine !== 'meiki' ? '' : s.device === 'gpu' && !s.gpuFallback ? ' on the GPU' : ' on the CPU';
    const why = s.engine === 'meiki' && s.gpuFallback ? ` The GPU could not be used: ${s.gpuFallback}` : '';
    this.#ocrState.className = s.ready ? (why ? '' : 'ok') : s.error ? 'bad' : '';
    this.#ocrState.textContent = (s.ready ? `${label} is ready${where}.` : (s.error ?? `Starting ${label}${where}…`)) + why;
    // The download block is only relevant while MeikiOCR is the chosen engine and not yet set up.
    const m = s.meiki;
    const needsSetup = s.engine === 'meiki' && (!m.runtime || !m.installed || m.downloading);
    this.#ocrMeiki.hidden = !needsSetup;
    this.#ocrNote.textContent = !m.runtime
      ? 'MeikiOCR needs the onnxruntime-node package. Run "npm install" in the Yomiberry folder, then restart.'
      : 'Two models, about 31 MB from Hugging Face (LGPL-3.0). Horizontal text only; vertical text is not supported yet.';
    this.#ocrDownload.disabled = !m.runtime || m.downloading;
    this.#ocrProgress.textContent = m.error ?? (m.downloading ? `Downloading… ${m.pct}%` : '');
  }

  /** Reload everything the sheet shows: overlay and popup settings, the text reader, the API key, startup, and Anki. */
  async refresh(): Promise<void> {
    void this.#refreshDict();
    void this.#refreshOcr();
    void this.#refreshOverlay();
    void this.#refreshKey();
    void this.#refreshStartup();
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

  async #refreshKey(): Promise<void> {
    try { this.#renderKey(await getJson<ApiKeyResponse>('/api/describe/key')); } catch { /* server unreachable: leave as is */ }
  }

  /** Check and save a key (Claude is asked whether it accepts it), or remove the saved one (null). */
  async #saveKey(key: string | null): Promise<void> {
    if (key === '') { flash('Paste your Claude API key first', true); return; }
    this.#claudeSave.disabled = this.#claudeRemove.disabled = true;
    if (key) { this.#claudeState.className = 'muted'; this.#claudeState.textContent = 'Checking the key with Claude…'; }
    try {
      this.#renderKey(ok(await postJson<ApiKeyResponse | ErrorResponse>('/api/describe/key', { apiKey: key })));
      this.#claudeKey.value = '';
      flash(key ? 'API key saved. Scene descriptions are on.' : 'API key removed.');
      this.onApiKeyChanged?.();
    } catch (e) {
      this.#claudeState.className = 'bad';
      this.#claudeState.textContent = errorMessage(e);
    } finally {
      this.#claudeSave.disabled = this.#claudeRemove.disabled = false;
    }
  }

  #renderKey(k: ApiKeyResponse): void {
    this.#claudeState.className = k.source ? 'ok' : 'muted';
    this.#claudeState.textContent = k.source === 'settings' ? `Using the key saved here (${k.hint}).`
      : k.source === 'environment' ? `Using ANTHROPIC_API_KEY from Windows (${k.hint}). A key saved here takes its place.`
        : 'No key yet: scene descriptions are off.';
    this.#claudeKey.placeholder = k.source === 'settings' ? 'Paste a new key to replace it' : 'sk-ant-…';
    this.#claudeRemove.hidden = k.source !== 'settings';
  }

  async #refreshStartup(): Promise<void> {
    try { this.#renderStartup(await getJson<StartupSettingsResponse>('/api/startup')); } catch { /* server unreachable: leave as is */ }
  }

  async #setStartup(enabled: boolean): Promise<void> {
    try {
      this.#renderStartup(ok(await postJson<StartupSettingsResponse | ErrorResponse>('/api/startup', { enabled })));
    } catch (e) {
      flash(`Could not change startup: ${errorMessage(e)}`, true);
      void this.#refreshStartup(); // show what Windows actually has
    }
  }

  #renderStartup(s: StartupSettingsResponse): void {
    this.#startup.checked = s.enabled;
    this.#startup.disabled = !s.available;
    this.#startupNote.textContent = s.available
      ? 'It starts in the tray, without opening its window.'
      : 'Only the installed or portable Yomiberry can start with Windows; this one runs from its source folder.';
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
      const out = ok(await postJson<AnkiSettingsResponse | ErrorResponse>('/api/anki/settings', {
        deck: this.#deck.value, model: this.#model.value, fields,
        tags: this.#tags.value.split(',').map((t) => t.trim()).filter(Boolean), allowDuplicates: this.#dupes.checked,
      }));
      this.#config = out.config;
      flash(out.configured ? 'Anki settings saved. Entries now have a + button.' : 'Anki settings saved. Pick a deck, a note type and at least one field to turn on the + button.');
      this.onSaved?.(out.configured);
    } catch (e) {
      flash(`Could not save: ${errorMessage(e)}`, true);
    }
  }
}
