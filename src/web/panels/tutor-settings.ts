// Settings > Claude > Tutor mode: turned on here (it is off by default), and what it asks with: the master prompts (several,
// one in use; a built-in one can be reset), the model, its effort, the answer length, and what a question sends. Every change
// is saved at once, like the rest of Settings, one save after the other.
import type {
  Effort,
  ErrorResponse,
  TutorPrompt,
  TutorSettings,
  TutorSettingsResponse,
} from '../../shared/api.ts';
import { $, errorMessage, getJson, ok, postJson } from '../lib/util.ts';

/** Select `value`, adding it (as `label`) when the list doesn't offer it: a value set by hand in config.json. */
function pick(select: HTMLSelectElement, value: string, label: string): void {
  if (![...select.options].some(o => o.value === value))
    select.add(new Option(label, value));
  select.value = value;
}

export class TutorSettingsForm {
  readonly #on = $<HTMLInputElement>('#tutor-on');
  readonly #form = $('#tutor-form');
  readonly #prompt = $<HTMLSelectElement>('#tutor-prompt');
  readonly #name = $<HTMLInputElement>('#tutor-name');
  readonly #text = $<HTMLTextAreaElement>('#tutor-text');
  readonly #reset = $<HTMLButtonElement>('#tutor-reset');
  readonly #new = $<HTMLButtonElement>('#tutor-new');
  readonly #delete = $<HTMLButtonElement>('#tutor-delete');
  readonly #model = $<HTMLSelectElement>('#tutor-model');
  readonly #effort = $<HTMLSelectElement>('#tutor-effort');
  readonly #length = $<HTMLSelectElement>('#tutor-length');
  readonly #shot = $<HTMLInputElement>('#tutor-shot');
  readonly #lines = $<HTMLSelectElement>('#tutor-lines');
  readonly #note = $('#tutor-note');
  #s: TutorSettings | null = null;
  #builtIn: TutorPrompt[] = [];
  #hasKey = false;
  /** The save in flight: the next one starts from what it saved. */
  #saving: Promise<unknown> = Promise.resolve();
  /** Saves waiting or in flight: the form is redrawn after the last one only, so it never undoes a change still queued. */
  #queued = 0;

  constructor() {
    // Each change is read when it is made (a redraw in between would put the saved value back).
    const bind = (
      el: HTMLElement,
      change: () => Partial<TutorSettings>,
    ): void =>
      el.addEventListener('change', () => {
        const patch = change();
        void this.#save(() => patch);
      });
    bind(this.#on, () => ({ enabled: this.#on.checked }));
    bind(this.#prompt, () => ({ prompt: this.#prompt.value }));
    bind(this.#model, () => ({ model: this.#model.value }));
    bind(this.#effort, () => ({ effort: this.#effort.value as Effort }));
    bind(this.#length, () => ({ maxTokens: Number(this.#length.value) }));
    bind(this.#shot, () => ({ screenshot: this.#shot.checked }));
    bind(this.#lines, () => ({ lines: Number(this.#lines.value) }));
    this.#name.addEventListener('change', () => {
      void this.#editPrompt({ name: this.#name.value });
    });
    this.#text.addEventListener('change', () => {
      void this.#editPrompt({ text: this.#text.value });
    });
    this.#name.addEventListener('input', () => this.#showReset());
    this.#text.addEventListener('input', () => this.#showReset());
    this.#reset.addEventListener('click', () => {
      const b = this.#builtInOf(this.#prompt.value);
      if (b) void this.#editPrompt({ name: b.name, text: b.text });
    });
    this.#new.addEventListener('click', () => {
      void this.#newPrompt();
    });
    this.#delete.addEventListener('click', () => {
      void this.#save(s => {
        const prompts = s.prompts.filter(p => p.id !== s.prompt);
        return prompts.length ? { prompts, prompt: prompts[0]?.id ?? '' } : {};
      });
    });
  }

  /** Whether a Claude API key is set: tutor mode does nothing without one, and says so. */
  set hasKey(has: boolean) {
    this.#hasKey = has;
    this.#renderNote('');
  }

  async refresh(): Promise<void> {
    try {
      this.#render(await getJson<TutorSettingsResponse>('/api/tutor/settings'));
    } catch {
      /* server unreachable: leave as is */
    }
  }

  /** Change the prompt in use. */
  #editPrompt(patch: Partial<TutorPrompt>): Promise<boolean> {
    return this.#save(s => ({
      prompts: s.prompts.map(p => (p.id === s.prompt ? { ...p, ...patch } : p)),
    }));
  }

  /** A new prompt starting from the one in use, then its name ready to type over. */
  async #newPrompt(): Promise<void> {
    const id = `p${Date.now().toString(36)}`;
    const saved = await this.#save(s => ({
      prompts: [
        ...s.prompts,
        {
          id,
          name: 'New prompt',
          text: s.prompts.find(p => p.id === s.prompt)?.text ?? '',
        },
      ],
      prompt: id,
    }));
    if (saved) {
      this.#name.focus();
      this.#name.select();
    }
  }

  /** Save the settings with `patch` (worked out from the latest saved settings, after any save in flight). */
  #save(patch: (s: TutorSettings) => Partial<TutorSettings>): Promise<boolean> {
    this.#queued++;
    const run = this.#saving.then(async () => {
      const s = this.#s;
      if (!s) return false;
      try {
        const r = ok(
          await postJson<TutorSettingsResponse | ErrorResponse>(
            '/api/tutor/settings',
            { ...s, ...patch(s) },
          ),
        );
        this.#s = r.settings;
        if (this.#queued === 1) this.#render(r);
        return true;
      } catch (e) {
        this.#renderNote(errorMessage(e));
        return false;
      } finally {
        this.#queued--;
      }
    });
    this.#saving = run;
    return run;
  }

  #render(r: TutorSettingsResponse): void {
    const s = r.settings;
    this.#s = s;
    this.#builtIn = r.builtIn;
    this.#on.checked = s.enabled;
    this.#form.hidden = !s.enabled;
    this.#prompt.replaceChildren(
      ...s.prompts.map(p => new Option(p.name, p.id)),
    );
    this.#prompt.value = s.prompt;
    const cur = s.prompts.find(p => p.id === s.prompt);
    this.#name.value = cur?.name ?? '';
    this.#text.value = cur?.text ?? '';
    this.#delete.disabled = s.prompts.length < 2;
    pick(this.#model, s.model, s.model);
    pick(this.#effort, s.effort, s.effort);
    pick(this.#length, String(s.maxTokens), `${s.maxTokens} tokens`);
    this.#shot.checked = s.screenshot;
    pick(this.#lines, String(s.lines), `The last ${s.lines} lines read`);
    this.#showReset();
    this.#renderNote('');
  }

  #builtInOf(id: string): TutorPrompt | undefined {
    return this.#builtIn.find(b => b.id === id);
  }

  /** "Reset to the original" for a built-in prompt that was changed. */
  #showReset(): void {
    const b = this.#builtInOf(this.#prompt.value);
    this.#reset.hidden =
      !b || (b.text === this.#text.value && b.name === this.#name.value);
  }

  /** Why a change wasn't saved, else what tutor mode still needs (a key), else nothing. */
  #renderNote(error: string): void {
    const text =
      error ||
      (this.#s?.enabled && !this.#hasKey
        ? 'Tutor mode needs a Claude API key (above).'
        : '');
    this.#note.className = error ? 'note bad' : 'note warn';
    this.#note.textContent = text;
    this.#note.hidden = !text;
  }
}
