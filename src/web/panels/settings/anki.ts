// Settings > Anki: the deck, note type, a template per field, tags and duplicates, and the glossary backfill of existing
// cards. The card settings show only while AnkiConnect answers: their fields can't be listed otherwise, so Save would clear them.
import {
  errorMessage,
  type Accepted,
  type AnkiBackfillPreview,
  type AnkiBackfillProgress,
  type AnkiConfig,
  type AnkiFieldsResponse,
  type AnkiSettingsResponse,
  type AnkiStatusResponse,
} from '../../../shared/api.ts';
import { escapeHtml } from '../../../shared/html.ts';
import { $, api, flash, flashError, setChip, setNote } from '../../lib/util.ts';

/** A likely template for a note field, judged from its name, so setup is mostly clicking Save. */
function suggest(field: string): string {
  const n = field.toLowerCase();
  // Not filled yet (audio, pitch accent, a translation) or by another add-on (AnkiMorphs' am-score): left empty.
  if (/translat|audio|sound|pitch|score/.test(n)) return '';
  if (/freq/.test(n))
    return /s$/.test(n) ? '{frequencies}' : '{frequency-harmonic-rank}';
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

/** Fill a dropdown with `options` after a placeholder, keeping `current` (listed first when Anki no longer has it). */
function fill(
  select: HTMLSelectElement,
  options: string[],
  current: string,
  placeholder: string,
): void {
  const all =
    options.includes(current) || !current ? options : [current, ...options];
  select.replaceChildren(
    new Option(placeholder, ''),
    ...all.map(o => new Option(o, o)),
  );
  select.value = current;
}

export class AnkiSection {
  readonly #chip = $('#anki-chip');
  readonly #note = $('#anki-state');
  readonly #form = $('#anki-form');
  readonly #save = $<HTMLButtonElement>('#anki-save');
  readonly #deck = $<HTMLSelectElement>('#anki-deck');
  readonly #model = $<HTMLSelectElement>('#anki-model');
  readonly #fields = $('#anki-fields');
  readonly #tags = $<HTMLInputElement>('#anki-tags');
  readonly #dupes = $<HTMLInputElement>('#anki-dupes');
  readonly #backfillButton = $<HTMLButtonElement>('#anki-backfill');
  readonly #backfillBox = $('#anki-backfill-box');
  readonly #backfillText = $('#anki-backfill-text');
  readonly #backfillGo = $<HTMLButtonElement>('#anki-backfill-go');
  readonly #backfillCancel = $<HTMLButtonElement>('#anki-backfill-cancel');
  /** The saved card settings, so a note type's fields keep their templates. */
  #saved: AnkiConfig | null = null;

  constructor() {
    $('#anki-refresh').addEventListener('click', () => {
      void this.refresh();
    });
    this.#save.addEventListener('click', () => {
      void this.#saveCard();
    });
    this.#model.addEventListener('change', () => {
      void this.#loadFields(this.#model.value, true);
    });
    this.#backfillButton.addEventListener('click', () => {
      void this.#backfillPreview();
    });
    this.#backfillCancel.addEventListener('click', () => {
      this.#backfillBox.hidden = true;
    });
    this.#backfillGo.addEventListener('click', () => {
      void this.#backfillStart();
    });
  }

  /** Ask AnkiConnect again: its decks and note types, and the saved card settings. */
  async refresh(): Promise<void> {
    setChip(this.#chip, 'wait', 'Checking…');
    try {
      const [settings, status] = await Promise.all([
        api<AnkiSettingsResponse>('/api/anki/settings'),
        api<AnkiStatusResponse>('/api/anki/status'),
      ]);
      const saved = (this.#saved = settings.config);
      this.#renderConnection(status);
      fill(this.#deck, status.decks, saved.deck, 'Choose a deck');
      fill(this.#model, status.models, saved.model, 'Choose a note type');
      this.#tags.value = saved.tags.join(', ');
      this.#dupes.checked = saved.allowDuplicates;
      if (this.#model.value && status.connected)
        await this.#loadFields(this.#model.value, false);
      else this.#fields.replaceChildren();
    } catch (e) {
      setChip(this.#chip, 'bad', 'Not working');
      setNote(this.#note, errorMessage(e), 'bad');
    }
  }

  /** A running backfill's progress (the `anki-backfill` event). */
  backfillProgress(p: AnkiBackfillProgress): void {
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

  /** Connected: the card settings. Not: only why, and Refresh. */
  #renderConnection(s: AnkiStatusResponse): void {
    if (s.connected)
      setChip(
        this.#chip,
        'ok',
        'Connected',
        `AnkiConnect v${s.version ?? '?'}`,
      );
    else setChip(this.#chip, 'bad', 'Not reachable');
    setNote(
      this.#note,
      s.connected ? '' : (s.error ?? "Can't reach Anki."),
      'bad',
    );
    this.#form.hidden = this.#save.hidden = !s.connected;
  }

  /** One template input per field of the chosen note type. Fields keep their saved template; new ones get a suggestion. */
  async #loadFields(model: string, modelChanged: boolean): Promise<void> {
    let fields: string[];
    try {
      ({ fields } = await api<AnkiFieldsResponse>(
        `/api/anki/fields?model=${encodeURIComponent(model)}`,
      ));
    } catch (e) {
      this.#fields.textContent = errorMessage(e);
      return;
    }
    const saved =
      !modelChanged && this.#saved?.model === model ? this.#saved.fields : {};
    this.#fields.innerHTML = fields
      .map(
        f => `
      <label class="row"><span class="lbl field" title="${escapeHtml(f)}">${escapeHtml(f)}</span>
        <input type="text" data-field="${escapeHtml(f)}" list="anki-tokens" value="${escapeHtml(saved[f] ?? suggest(f))}" placeholder="leave empty to skip" spellcheck="false">
      </label>`,
      )
      .join('');
  }

  async #saveCard(): Promise<void> {
    const fields: Record<string, string> = {};
    this.#fields
      .querySelectorAll<HTMLInputElement>('input[data-field]')
      .forEach(i => {
        if (i.value.trim()) fields[i.dataset.field ?? ''] = i.value.trim();
      });
    const card: Partial<AnkiConfig> = {
      deck: this.#deck.value,
      model: this.#model.value,
      fields,
      tags: this.#tags.value
        .split(',')
        .map(t => t.trim())
        .filter(Boolean),
      allowDuplicates: this.#dupes.checked,
    };
    try {
      const out = await api<AnkiSettingsResponse>('/api/anki/settings', {
        json: card,
      });
      this.#saved = out.config;
      flash(
        out.configured
          ? 'Anki settings saved. Entries now have a + button.'
          : 'Anki settings saved. Pick a deck, a note type and at least one field to turn on the + button.',
      );
    } catch (e) {
      flashError('Could not save', e);
    }
  }

  /** Count what a backfill would change and ask for confirmation: it replaces the glossary of every matching tagged note. */
  async #backfillPreview(): Promise<void> {
    this.#backfillButton.disabled = true;
    try {
      const p = await api<AnkiBackfillPreview>('/api/anki/backfill/preview', {
        method: 'POST',
      });
      const tags = p.tags.map(t => `<b>${escapeHtml(t)}</b>`).join(', ');
      if (p.problem) {
        this.#backfillText.innerHTML = `<span class="warn">${escapeHtml(p.problem)}</span>`;
        this.#backfillGo.hidden = true;
      } else {
        const skipped =
          p.notFound + p.readingMismatch + p.ambiguous + p.unreadable;
        this.#backfillText.innerHTML =
          `<b>${p.matched}</b> of ${p.notes} notes tagged ${tags} (note type <b>${escapeHtml(p.model)}</b>) will get a new glossary` +
          (skipped
            ? `; ${skipped} are left alone (${p.notFound} not in your dictionaries, ${p.readingMismatch} with another reading, ${p.ambiguous} read like several words, ${p.unreadable} with no expression).`
            : '.') +
          `<br><span class="warn">This replaces what is in the glossary fields of those notes, including anything you edited there, ` +
          `with {glossary} as the popup looks now. ` +
          `Close Anki's card browser and make a backup first (File > Export, or copy the collection).</span>`;
        this.#backfillGo.hidden = p.matched === 0;
        this.#backfillGo.textContent = `Replace ${p.matched} glossaries`;
      }
      this.#backfillGo.disabled = false;
      this.#backfillCancel.disabled = false;
      this.#backfillCancel.textContent = 'Cancel';
      this.#backfillBox.hidden = false;
    } catch (e) {
      flashError('Backfill', e);
    } finally {
      this.#backfillButton.disabled = false;
    }
  }

  async #backfillStart(): Promise<void> {
    this.#backfillGo.disabled = true;
    this.#backfillCancel.disabled = true;
    this.#backfillText.textContent = 'Starting…';
    try {
      await api<Accepted>('/api/anki/backfill', { method: 'POST' });
    } catch (e) {
      this.#backfillCancel.disabled = false;
      flashError('Backfill', e);
    }
  }
}
