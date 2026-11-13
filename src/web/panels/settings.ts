// Settings sheet: the text reader (engine, where MeikiOCR runs, its models), hold to read in Desktop mode (read area,
// unlocking the cursor), what the dictionary popup shows, Anki, Claude (the API key; tutor mode, in tutor-settings.ts), and
// starting with Windows. A section's status is the chip in its heading; its .note line shows only when something needs doing.
import {
  isError,
  type AnkiBackfillPreview,
  type AnkiBackfillProgress,
  type AnkiConfig,
  type AnkiSettingsResponse,
  type AnkiState,
  type AnkiStatusResponse,
  type ApiKeyResponse,
  type DictSettings,
  type ErrorResponse,
  type OcrSettingsResponse,
  type OverlaySettingsResponse,
  type PopupWidth,
  type ServerEvent,
  type StartupSettingsResponse,
} from '../../shared/api.ts';
import {
  $,
  ENGINE_LABEL,
  errorMessage,
  esc,
  flash,
  getJson,
  ok,
  postJson,
} from '../lib/util.ts';
import { registerSheet, toggleSheet } from './sheets.ts';
import { TutorSettingsForm } from './tutor-settings.ts';

/** Show a heading's status chip: its state's colour, a word or two, and the details as its tooltip. */
function setChip(
  el: HTMLElement,
  state: 'ok' | 'wait' | 'bad' | '',
  text: string,
  title = '',
): void {
  el.className = state ? `chip ${state}` : 'chip';
  el.textContent = text;
  el.title = title;
  el.hidden = false;
}

/** Show a section's note line, or hide it when there is nothing to say. */
function setNote(
  el: HTMLElement,
  text: string,
  tone: 'bad' | 'warn' | '' = '',
): void {
  el.className = tone ? `note ${tone}` : 'note';
  el.textContent = text;
  el.hidden = !text;
}

/** A likely template for a note field, judged from its name, so setup is mostly clicking Save. */
function suggest(field: string): string {
  const n = field.toLowerCase();
  if (/translat/.test(n)) return '{sentence-translation}';
  // "SentenceAudio" (Lapis and others): before the word audio rule below, and before "sentence" further down.
  if (/sentence.*(audio|sound)|(audio|sound).*sentence/.test(n))
    return '{sentence-audio}';
  // Not filled yet (word audio, pitch accent) or by another add-on (AnkiMorphs' am-score): left empty.
  if (/audio|sound|pitch|score|freq/.test(n)) return '';
  if (/^(expression|word|vocab|front|term|japanese)$/.test(n))
    return '{expression}';
  if (/kanji/.test(n)) return '{kanji}';
  if (/furigana/.test(n)) return '{furigana}';
  if (/reading|kana|pronunciation/.test(n)) return '{reading}';
  if (/sentence|context|example/.test(n)) return '{sentence}';
  if (/meaning|definition|glossary|back|english/.test(n)) return '{glossary}';
  if (/picture|image|screenshot|snapshot/.test(n)) return '{screenshot}';
  return '';
}

export class SettingsPanel {
  /** Called after Anki settings are saved, with whether add buttons should now show and card clips be recorded. */
  onSaved: ((state: AnkiState) => void) | null = null;
  /** Called after the Claude API key is saved or removed (tutor mode needs one, so its UI shows or hides with it). */
  onApiKeyChanged: (() => void) | null = null;

  readonly #panel = $('#settings-panel');
  readonly #ankiChip = $('#anki-chip');
  readonly #state = $('#anki-state');
  readonly #ankiForm = $('#anki-form');
  readonly #ankiSave = $<HTMLButtonElement>('#anki-save');
  readonly #deck = $<HTMLSelectElement>('#anki-deck');
  readonly #model = $<HTMLSelectElement>('#anki-model');
  readonly #fields = $('#anki-fields');
  readonly #tags = $<HTMLInputElement>('#anki-tags');
  readonly #dupes = $<HTMLInputElement>('#anki-dupes');
  readonly #backfillBtn = $<HTMLButtonElement>('#anki-backfill');
  readonly #backfillBox = $('#anki-backfill-box');
  readonly #backfillText = $('#anki-backfill-text');
  readonly #backfillGo = $<HTMLButtonElement>('#anki-backfill-go');
  readonly #backfillCancel = $<HTMLButtonElement>('#anki-backfill-cancel');
  #config: AnkiConfig | null = null;
  #ankiStatus: AnkiStatusResponse | null = null;
  /** A Claude API key is saved or set in Windows (card translations need one). */
  #hasKey = false;
  /** Why the capture card's audio isn't recorded for {sentence-audio}, or ''. */
  #audioProblem = '';
  readonly #ocrEngine = $<HTMLSelectElement>('#ocr-engine');
  readonly #ocrDevice = $<HTMLSelectElement>('#ocr-device');
  readonly #ocrDeviceRow = $('#ocr-device-row');
  readonly #freeCursor = $<HTMLSelectElement>('#free-cursor');
  readonly #readHeight = $<HTMLSelectElement>('#read-height');
  readonly #ocrChip = $('#ocr-chip');
  readonly #ocrState = $('#ocr-state');
  readonly #ocrMeiki = $('#ocr-meiki');
  readonly #ocrNote = $('#ocr-meiki-note');
  readonly #ocrProgress = $('#ocr-progress');
  readonly #ocrDownload = $<HTMLButtonElement>('#ocr-download');
  readonly #claudeChip = $('#claude-chip');
  readonly #claudeState = $('#claude-state');
  readonly #claudeKey = $<HTMLInputElement>('#claude-key');
  readonly #claudeSave = $<HTMLButtonElement>('#claude-save');
  readonly #claudeRemove = $<HTMLButtonElement>('#claude-remove');
  readonly #tutor = new TutorSettingsForm();
  readonly #startup = $<HTMLInputElement>('#start-with-windows');
  readonly #startupNote = $('#startup-note');
  readonly #dictExamples = $<HTMLInputElement>('#dict-examples');
  readonly #dictForms = $<HTMLInputElement>('#dict-forms');
  readonly #dictFurigana = $<HTMLInputElement>('#dict-furigana');
  readonly #dictPitch = $<HTMLInputElement>('#dict-pitch');
  readonly #popupSize = $<HTMLSelectElement>('#popup-size');
  readonly #popupWidth = $<HTMLSelectElement>('#popup-width');
  readonly #popupHeight = $<HTMLSelectElement>('#popup-height');
  readonly #popupEntries = $<HTMLSelectElement>('#popup-entries');

  constructor() {
    const opener = $('#btn-settings');
    registerSheet(this.#panel, opener);
    opener.addEventListener('click', () => this.toggle());
    $('#anki-refresh').addEventListener('click', () => {
      void this.refresh();
    });
    this.#ankiSave.addEventListener('click', () => {
      void this.#save();
    });
    this.#model.addEventListener('change', () => {
      void this.#loadFields(this.#model.value, true);
    });
    this.#backfillBtn.addEventListener('click', () => {
      void this.#backfillPreview();
    });
    this.#backfillCancel.addEventListener('click', () => {
      this.#backfillBox.hidden = true;
    });
    this.#backfillGo.addEventListener('click', () => {
      void this.#backfillStart();
    });
    this.#ocrEngine.addEventListener('change', () => {
      void this.#setOcr({ engine: this.#ocrEngine.value });
    });
    this.#ocrDevice.addEventListener('change', () => {
      void this.#setOcr({ device: this.#ocrDevice.value });
    });
    this.#readHeight.addEventListener('change', () => {
      void this.#saveOverlay({ readHeight: Number(this.#readHeight.value) });
    });
    this.#freeCursor.addEventListener('change', () => {
      void this.#saveOverlay({ freeCursor: this.#freeCursor.value });
    });
    this.#claudeSave.addEventListener('click', () => {
      void this.#saveKey(this.#claudeKey.value.trim());
    });
    this.#claudeKey.addEventListener('keydown', e => {
      if (e.key === 'Enter') void this.#saveKey(this.#claudeKey.value.trim());
    });
    this.#claudeRemove.addEventListener('click', () => {
      void this.#saveKey(null);
    });
    this.#startup.addEventListener('change', () => {
      void this.#setStartup(this.#startup.checked);
    });
    this.#dictExamples.addEventListener('change', () => {
      void this.#saveDict({ examples: this.#dictExamples.checked });
    });
    this.#dictForms.addEventListener('change', () => {
      void this.#saveDict({ forms: this.#dictForms.checked });
    });
    this.#dictFurigana.addEventListener('change', () => {
      void this.#saveDict({ furigana: this.#dictFurigana.checked });
    });
    this.#dictPitch.addEventListener('change', () => {
      void this.#saveDict({ pitch: this.#dictPitch.checked });
    });
    this.#popupSize.addEventListener('change', () => {
      void this.#saveDict({ textSize: Number(this.#popupSize.value) });
    });
    this.#popupWidth.addEventListener('change', () => {
      void this.#saveDict({ width: this.#popupWidth.value as PopupWidth });
    });
    this.#popupHeight.addEventListener('change', () => {
      void this.#saveDict({ maxHeight: Number(this.#popupHeight.value) });
    });
    this.#popupEntries.addEventListener('change', () => {
      void this.#saveDict({ entries: Number(this.#popupEntries.value) });
    });
    this.#ocrDownload.addEventListener('click', () => {
      this.#ocrDownload.disabled = true;
      this.#ocrProgress.textContent = 'Starting…';
      fetch('/api/ocr/models', { method: 'POST' }).catch((e: unknown) =>
        flash(`Could not start the download: ${errorMessage(e)}`, true),
      );
    });
  }

  toggle(): void {
    if (toggleSheet(this.#panel)) void this.refresh();
  }

  /** Server events: a text reader download's progress, the engine changing, or what the dictionary popup shows. */
  apply(ev: ServerEvent): void {
    if (ev.type === 'dict-settings') this.#renderDict(ev);
    else if (ev.type === 'anki-backfill') this.#backfillProgress(ev);
    else if (ev.type === 'ocr-models') {
      if (ev.error) this.#ocrProgress.textContent = ev.error;
      else if (ev.downloading) {
        this.#ocrProgress.textContent = `${ev.pct}%`;
        setChip(
          this.#ocrChip,
          'wait',
          'Downloading…',
          'Downloading the MeikiOCR models',
        );
      } else void this.#refreshOcr();
    } else if (ev.type === 'ocr-engine') void this.#refreshOcr();
  }

  /** Count what a backfill would change and ask for confirmation: it replaces the glossary of every matching tagged note. */
  async #backfillPreview(): Promise<void> {
    this.#backfillBtn.disabled = true;
    try {
      const p = ok(
        await postJson<AnkiBackfillPreview | ErrorResponse>(
          '/api/anki/backfill/preview',
          {},
        ),
      );
      const tags = p.tags.map(t => `<b>${esc(t)}</b>`).join(', ');
      if (p.problem) {
        this.#backfillText.innerHTML = `<span class="warn">${esc(p.problem)}</span>`;
        this.#backfillGo.hidden = true;
      } else {
        const skipped = p.notFound + p.readingMismatch + p.unreadable;
        this.#backfillText.innerHTML =
          `<b>${p.matched}</b> of ${p.notes} notes tagged ${tags} (note type <b>${esc(p.model)}</b>) will get a new glossary` +
          (skipped
            ? `; ${skipped} are left alone (${p.notFound} not in your dictionaries, ${p.readingMismatch} with another reading, ${p.unreadable} with no expression).`
            : '.') +
          `<br><span class="warn">This replaces what is in the glossary fields of those notes, including anything you edited there. ` +
          `Close Anki's card browser and make a backup first (File > Export, or copy the collection).</span>`;
        this.#backfillGo.hidden = p.matched === 0;
        this.#backfillGo.textContent = `Replace ${p.matched} glossaries`;
      }
      this.#backfillGo.disabled = false;
      this.#backfillCancel.disabled = false;
      this.#backfillCancel.textContent = 'Cancel';
      this.#backfillBox.hidden = false;
    } catch (e) {
      flash(`Backfill: ${errorMessage(e)}`, true);
    } finally {
      this.#backfillBtn.disabled = false;
    }
  }

  async #backfillStart(): Promise<void> {
    this.#backfillGo.disabled = true;
    this.#backfillCancel.disabled = true;
    this.#backfillText.textContent = 'Starting…';
    try {
      ok(await postJson<object | ErrorResponse>('/api/anki/backfill', {}));
    } catch (e) {
      this.#backfillCancel.disabled = false;
      flash(`Backfill: ${errorMessage(e)}`, true);
    }
  }

  #backfillProgress(p: AnkiBackfillProgress): void {
    if (p.finished || p.error) {
      this.#backfillCancel.disabled = false;
      this.#backfillCancel.textContent = 'Close';
      this.#backfillGo.hidden = true;
    }
    this.#backfillBox.hidden = false;
    this.#backfillText.textContent = p.error
      ? `Stopped after ${p.updated} updated: ${p.error}`
      : p.finished
        ? `Done: ${p.updated} glossaries replaced${p.skipped ? `, ${p.skipped} skipped (no definition found)` : ''}.`
        : `Replacing glossaries… ${p.done} of ${p.total}`;
  }

  #renderDict(s: DictSettings): void {
    this.#dictExamples.checked = s.examples;
    this.#dictForms.checked = s.forms;
    this.#dictFurigana.checked = s.furigana;
    this.#dictPitch.checked = s.pitch;
    selectValue(this.#popupSize, String(s.textSize));
    selectValue(this.#popupWidth, s.width);
    selectValue(this.#popupHeight, String(s.maxHeight));
    selectValue(this.#popupEntries, String(s.entries));
  }

  async #saveDict(patch: Partial<DictSettings>): Promise<void> {
    try {
      this.#renderDict(
        ok(
          await postJson<DictSettings | ErrorResponse>(
            '/api/dicts/settings',
            patch,
          ),
        ),
      ); // every page also gets a dict-settings event
    } catch (e) {
      flash(`Could not save: ${errorMessage(e)}`, true);
    }
  }

  async #refreshDict(): Promise<void> {
    try {
      this.#renderDict(await getJson<DictSettings>('/api/dicts/settings'));
    } catch {
      /* keep what is shown */
    }
  }

  async #saveOverlay(
    patch: Partial<Record<keyof OverlaySettingsResponse, unknown>>,
  ): Promise<void> {
    try {
      ok(
        await postJson<OverlaySettingsResponse | ErrorResponse>(
          '/api/overlay/settings',
          patch,
        ),
      );
    } catch (e) {
      flash(`Could not save: ${errorMessage(e)}`, true);
    }
  }

  async #refreshOverlay(): Promise<void> {
    try {
      const o = await getJson<OverlaySettingsResponse>('/api/overlay/settings');
      this.#freeCursor.value = o.freeCursor;
      this.#readHeight.value = String(o.readHeight);
    } catch {
      /* keep the defaults shown */
    }
  }

  async #setOcr(patch: { engine?: string; device?: string }): Promise<void> {
    try {
      this.#renderOcr(
        ok(
          await postJson<OcrSettingsResponse | ErrorResponse>(
            '/api/ocr/settings',
            patch,
          ),
        ),
      );
    } catch (e) {
      flash(`Could not switch: ${errorMessage(e)}`, true);
    }
  }

  async #refreshOcr(): Promise<void> {
    try {
      this.#renderOcr(await getJson<OcrSettingsResponse>('/api/ocr/settings'));
    } catch {
      /* server unreachable: leave as is */
    }
  }

  #renderOcr(s: OcrSettingsResponse): void {
    this.#ocrEngine.value = s.engine;
    this.#ocrDevice.value = s.device;
    const meiki = s.engine === 'meiki';
    this.#ocrDeviceRow.hidden = !meiki;
    // The download block shows only while MeikiOCR is the chosen engine and not yet set up; it stands in for the error.
    const m = s.meiki;
    const needsSetup = meiki && (!m.runtime || !m.installed || m.downloading);
    this.#ocrMeiki.hidden = !needsSetup;
    this.#ocrNote.textContent = !m.runtime
      ? 'MeikiOCR needs the onnxruntime-node package. Run "npm install" in the Yomiberry folder, then restart.'
      : 'MeikiOCR needs its models, about 31 MB.';
    this.#ocrDownload.disabled = !m.runtime || m.downloading;
    this.#ocrProgress.textContent =
      m.error ?? (m.downloading ? `${m.pct}%` : '');
    const label = ENGINE_LABEL[s.engine];
    const where = !meiki
      ? ''
      : s.device === 'gpu' && !s.gpuFallback
        ? ' on the GPU'
        : ' on the CPU';
    if (s.ready)
      setChip(this.#ocrChip, 'ok', 'Ready', `${label} is ready${where}`);
    else if (needsSetup) {
      setChip(
        this.#ocrChip,
        'wait',
        !m.runtime
          ? 'Needs setup'
          : m.downloading
            ? 'Downloading…'
            : 'Needs models',
        s.error ?? '',
      );
    } else if (s.error) setChip(this.#ocrChip, 'bad', 'Not working', s.error);
    else
      setChip(this.#ocrChip, 'wait', 'Starting…', `Starting ${label}${where}`);
    // The note: what went wrong, or why a reader set to the GPU runs on the CPU.
    if (s.error && !s.ready && !needsSetup)
      setNote(this.#ocrState, s.error, 'bad');
    else
      setNote(
        this.#ocrState,
        meiki && s.gpuFallback
          ? `The GPU couldn't be used, so it runs on the CPU: ${s.gpuFallback}`
          : '',
        'warn',
      );
  }

  /** Reload everything the sheet shows: overlay and popup settings, the text reader, the API key, startup, and Anki. */
  async refresh(): Promise<void> {
    void this.#refreshDict();
    void this.#refreshOcr();
    void this.#refreshOverlay();
    void this.#refreshKey();
    void this.#tutor.refresh();
    void this.#refreshStartup();
    setChip(this.#ankiChip, 'wait', 'Checking…');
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
      if (this.#model.value && status.connected)
        await this.#loadFields(this.#model.value, false);
      else this.#fields.replaceChildren();
    } catch (e) {
      setChip(this.#ankiChip, 'bad', 'Not working');
      setNote(this.#state, errorMessage(e), 'bad');
    }
  }

  async #refreshKey(): Promise<void> {
    try {
      this.#renderKey(await getJson<ApiKeyResponse>('/api/claude/key'));
    } catch {
      /* server unreachable: leave as is */
    }
  }

  /** Check and save a key (Claude is asked whether it accepts it), or remove the saved one (null). */
  async #saveKey(key: string | null): Promise<void> {
    if (key === '') {
      flash('Paste your Claude API key first', true);
      return;
    }
    this.#claudeSave.disabled = this.#claudeRemove.disabled = true;
    if (key) setNote(this.#claudeState, 'Checking the key with Claude…');
    try {
      this.#renderKey(
        ok(
          await postJson<ApiKeyResponse | ErrorResponse>('/api/claude/key', {
            apiKey: key,
          }),
        ),
      );
      this.#claudeKey.value = '';
      flash(key ? 'API key saved.' : 'API key removed.');
      this.onApiKeyChanged?.();
    } catch (e) {
      setNote(this.#claudeState, errorMessage(e), 'bad');
    } finally {
      this.#claudeSave.disabled = this.#claudeRemove.disabled = false;
    }
  }

  #renderKey(k: ApiKeyResponse): void {
    if (k.source === 'settings')
      setChip(
        this.#claudeChip,
        'ok',
        k.hint ? `Key ${k.hint}` : 'Key saved',
        'Using the key saved here',
      );
    else if (k.source === 'environment') {
      setChip(
        this.#claudeChip,
        'ok',
        'From Windows',
        `Using ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) from Windows${k.hint ? ` (${k.hint})` : ''}. A key saved here takes its place.`,
      );
    } else
      setChip(
        this.#claudeChip,
        '',
        'No key',
        'Card translations and tutor mode are off until you add a key',
      );
    setNote(this.#claudeState, '');
    this.#hasKey = k.source !== null;
    this.#tutor.hasKey = this.#hasKey;
    this.#renderAnkiNote();
    this.#claudeKey.placeholder =
      k.source === 'settings' ? 'Paste a new key to replace it' : 'sk-ant-…';
    this.#claudeRemove.hidden = k.source !== 'settings';
  }

  async #refreshStartup(): Promise<void> {
    try {
      this.#renderStartup(
        await getJson<StartupSettingsResponse>('/api/startup'),
      );
    } catch {
      /* server unreachable: leave as is */
    }
  }

  async #setStartup(enabled: boolean): Promise<void> {
    try {
      this.#renderStartup(
        ok(
          await postJson<StartupSettingsResponse | ErrorResponse>(
            '/api/startup',
            { enabled },
          ),
        ),
      );
    } catch (e) {
      flash(`Could not change startup: ${errorMessage(e)}`, true);
      void this.#refreshStartup(); // show what Windows actually has
    }
  }

  #renderStartup(s: StartupSettingsResponse): void {
    this.#startup.checked = s.enabled;
    this.#startup.disabled = !s.available;
    this.#startupNote.hidden = s.available; // only the installed or portable Yomiberry.exe can be started by Windows
  }

  /** Connected: the card settings. Not: only why and Refresh (fields aren't loaded then, so Save would clear them). */
  #renderStatus(s: AnkiStatusResponse): void {
    if (s.connected)
      setChip(
        this.#ankiChip,
        'ok',
        'Connected',
        `AnkiConnect v${s.version ?? '?'}`,
      );
    else setChip(this.#ankiChip, 'bad', 'Not reachable');
    this.#ankiStatus = s;
    this.#renderAnkiNote();
    this.#ankiForm.hidden = this.#ankiSave.hidden = !s.connected;
  }

  /** The capture card's audio can't be recorded for card clips (why), or can again (''). */
  setAudioProblem(problem: string): void {
    this.#audioProblem = problem;
    this.#renderAnkiNote();
  }

  /**
   * The Anki note: why Anki can't be reached, or what a saved field won't get (a translation without a Claude key, the game
   * audio of a capture card whose audio input wasn't found).
   */
  #renderAnkiNote(): void {
    const s = this.#ankiStatus;
    if (!s) return;
    if (!s.connected) {
      setNote(this.#state, s.error ?? "Can't reach Anki.", 'bad');
      return;
    }
    const translates = Object.values(this.#config?.fields ?? {}).some(t =>
      t.includes('{sentence-translation}'),
    );
    const notes = [
      translates && !this.#hasKey
        ? '{sentence-translation} stays empty until you add a Claude API key (below).'
        : '',
      this.#audioProblem,
    ];
    setNote(this.#state, notes.filter(Boolean).join(' '), 'warn');
  }

  #fill(
    select: HTMLSelectElement,
    options: string[],
    current: string,
    placeholder: string,
  ): void {
    const all =
      options.includes(current) || !current ? options : [current, ...options];
    select.innerHTML = [
      `<option value="">${esc(placeholder)}</option>`,
      ...all.map(o => `<option value="${esc(o)}">${esc(o)}</option>`),
    ].join('');
    select.value = current;
  }

  /** One template input per field of the chosen note type. Fields keep their saved template; new ones get a suggestion. */
  async #loadFields(model: string, modelChanged: boolean): Promise<void> {
    let out: { fields: string[] } | ErrorResponse;
    try {
      out = await getJson<{ fields: string[] } | ErrorResponse>(
        `/api/anki/fields?model=${encodeURIComponent(model)}`,
      );
    } catch (e) {
      out = { error: errorMessage(e) };
    }
    if (isError(out)) {
      this.#fields.textContent = out.error;
      return;
    }
    const saved =
      !modelChanged && this.#config?.model === model ? this.#config.fields : {};
    this.#fields.innerHTML = out.fields
      .map(
        f => `
      <label class="row"><span class="lbl field" title="${esc(f)}">${esc(f)}</span>
        <input type="text" data-field="${esc(f)}" list="anki-tokens" value="${esc(saved[f] ?? suggest(f))}" placeholder="leave empty to skip" spellcheck="false">
      </label>`,
      )
      .join('');
  }

  async #save(): Promise<void> {
    const fields: Record<string, string> = {};
    this.#fields
      .querySelectorAll<HTMLInputElement>('input[data-field]')
      .forEach(i => {
        if (i.value.trim()) fields[i.dataset.field ?? ''] = i.value.trim();
      });
    try {
      const out = ok(
        await postJson<AnkiSettingsResponse | ErrorResponse>(
          '/api/anki/settings',
          {
            deck: this.#deck.value,
            model: this.#model.value,
            fields,
            tags: this.#tags.value
              .split(',')
              .map(t => t.trim())
              .filter(Boolean),
            allowDuplicates: this.#dupes.checked,
          },
        ),
      );
      this.#config = out.config;
      this.#renderAnkiNote();
      flash(
        out.configured
          ? 'Anki settings saved. Entries now have a + button.'
          : 'Anki settings saved. Pick a deck, a note type and at least one field to turn on the + button.',
      );
      this.onSaved?.(out);
    } catch (e) {
      flash(`Could not save: ${errorMessage(e)}`, true);
    }
  }
}

/** Select `value`, adding it as an option first when it isn't one (a value set by hand in config.json). */
function selectValue(select: HTMLSelectElement, value: string): void {
  if (![...select.options].some(o => o.value === value))
    select.add(new Option(value, value));
  select.value = value;
}
