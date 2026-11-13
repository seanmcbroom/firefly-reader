// Tutor mode: one answer per question, written by Claude from the screen, the lines read lately and the chosen master prompt.
// The answer streams: everyone watching (the page's panel and Tutor tab through the `tutor` event, the Desktop helper through
// `onText`) gets the text so far at most every EMIT_MS. One answer at a time; nothing runs between questions.
import type Anthropic from '@anthropic-ai/sdk';
import type {
  TutorAnswer,
  TutorSettings,
  TutorState,
} from '../../shared/api.ts';
import type { ApiKeyStore } from '../claude/api-key.ts';
import { clientFor, fallbackParams, reason } from '../claude/client.ts';
import type { Events } from '../events.ts';

/** Answers kept for the Tutor tab (this session only, in memory). */
const MAX_ANSWERS = 20;
/** How often, at most, a growing answer is passed on. */
const EMIT_MS = 150;
/** The recent lines sent with a question are cut to about this many characters, oldest first. */
const MAX_LINES_CHARS = 3000;

/** A question: the screen as base64 JPEG (dropped when the screenshot setting is off) and the lines read lately, oldest first. */
export interface TutorQuestion {
  image?: string;
  lines: string[];
}

/** The newest `n` lines, oldest first, cut from the oldest end to about MAX_LINES_CHARS. */
function recentLines(lines: string[], n: number): string[] {
  const out = lines.filter(l => l.trim()).slice(-n);
  let chars = out.reduce((s, l) => s + l.length, 0);
  while (out.length > 1 && chars > MAX_LINES_CHARS)
    chars -= out.shift()?.length ?? 0;
  return out;
}

export class Tutor {
  readonly #config: () => TutorSettings;
  readonly #keys: ApiKeyStore;
  readonly #events: Events;
  /** Newest first. */
  readonly #answers: TutorAnswer[] = [];
  #ids = 0;
  #running: { id: number; stop: AbortController } | null = null;

  constructor(config: () => TutorSettings, keys: ApiKeyStore, events: Events) {
    this.#config = config;
    this.#keys = keys;
    this.#events = events;
  }

  /** Turned on in Settings and a key to ask with: only then is anything about the tutor shown or registered. */
  get on(): boolean {
    return this.#config().enabled && this.#keys.available;
  }

  /** What the page and the helper are told: on or off, and whether a question sends the screen. */
  state(): TutorState {
    return { on: this.on, screenshot: this.#config().screenshot };
  }

  /** This session's answers, newest first. */
  answers(): TutorAnswer[] {
    return this.#answers.map(a => ({ ...a }));
  }

  /**
   * Start answering `q` (a running answer is stopped first). Returns the answer at once; its text follows through the `tutor`
   * event and `onText`, the last time with `done`.
   */
  ask(q: TutorQuestion, onText?: (a: TutorAnswer) => void): TutorAnswer {
    this.#running?.stop.abort();
    const cfg = this.#config();
    const prompt = cfg.prompts.find(p => p.id === cfg.prompt) ?? cfg.prompts[0];
    const answer: TutorAnswer = {
      id: ++this.#ids,
      at: Date.now(),
      prompt: prompt?.name ?? '',
      model: cfg.model,
      text: '',
      done: false,
    };
    this.#answers.unshift(answer);
    this.#answers.length = Math.min(this.#answers.length, MAX_ANSWERS);
    const publish = (): void => {
      this.#events.emit({ type: 'tutor', ...answer });
      onText?.({ ...answer });
    };
    const image = cfg.screenshot ? q.image : undefined;
    const lines = recentLines(q.lines, cfg.lines);
    if (!this.on || !prompt || (!image && !lines.length)) {
      answer.error = !this.on
        ? 'Tutor mode is off, or there is no Claude API key (Settings > Claude)'
        : !prompt
          ? 'There is no tutor prompt (Settings > Claude)'
          : 'Nothing to ask about yet: read some text first (the screenshot is turned off)';
      answer.done = true;
      publish();
      return { ...answer };
    }
    const stop = new AbortController();
    const running = { id: answer.id, stop };
    this.#running = running;
    publish();
    void this.#stream(
      answer,
      cfg,
      prompt.text,
      image,
      lines,
      stop.signal,
      publish,
    ).finally(() => {
      if (this.#running === running) this.#running = null;
    });
    return { ...answer };
  }

  /** Stop answer `id` if it is still being written (its panel was closed): no more tokens are spent on it. */
  cancel(id: number): void {
    if (this.#running?.id === id) this.#running.stop.abort();
  }

  async #stream(
    answer: TutorAnswer,
    cfg: TutorSettings,
    system: string,
    image: string | undefined,
    lines: string[],
    signal: AbortSignal,
    publish: () => void,
  ): Promise<void> {
    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [];
    if (image)
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: image },
      });
    content.push({
      type: 'text',
      text: lines.length
        ? `The lines I read lately, oldest first:\n${lines.join('\n')}`
        : 'I have not read any lines yet; the screenshot is all there is.',
    });
    const t0 = Date.now();
    let timer: NodeJS.Timeout | null = null;
    let last = 0;
    const flush = (): void => {
      timer = null;
      last = Date.now();
      publish();
    };
    try {
      const stream = clientFor(this.#keys.saved).beta.messages.stream(
        {
          model: cfg.model,
          max_tokens: cfg.maxTokens,
          output_config: { effort: cfg.effort },
          ...fallbackParams(cfg.model),
          system,
          messages: [{ role: 'user', content }],
        },
        { signal },
      );
      stream.on('text', delta => {
        answer.text += delta;
        timer ??= setTimeout(flush, Math.max(0, EMIT_MS - (Date.now() - last)));
      });
      const message = await stream.finalMessage();
      if (message.stop_reason === 'refusal')
        answer.error = 'Claude declined to answer about this screen';
      else if (message.stop_reason === 'max_tokens')
        answer.text +=
          '\n…(cut off: a longer answer length is in Settings > Claude)';
      else if (!answer.text.trim()) answer.error = 'Claude gave no answer';
      console.log(`[tutor] ${Date.now() - t0} ms (${message.model})`);
    } catch (e) {
      if (signal.aborted) {
        answer.stopped = true;
        console.log(`[tutor] answer ${answer.id} stopped`);
      } else {
        answer.error = reason(e, cfg.model, 'Settings > Claude');
        const detail =
          e instanceof Error && e.message !== answer.error
            ? `: ${e.message}`
            : '';
        console.error(`[tutor] failed, ${answer.error}${detail}`);
      }
    }
    if (timer) clearTimeout(timer);
    answer.done = true;
    publish();
  }
}
