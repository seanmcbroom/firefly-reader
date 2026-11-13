// A card's sentence in English ({sentence-translation}), by Claude. Asked only when a card whose fields use the token is added.
import Anthropic from '@anthropic-ai/sdk';
import type { TranslateConfig } from '../config.ts';
import type { ApiKeyStore } from './api-key.ts';
import { clientFor } from './client.ts';

/** Sentences translated lately, so several cards from one line cost one call. */
const CACHE_MAX = 50;
/** Thinking is always on for the default model, and it counts towards this. A sentence's translation is far shorter. */
const MAX_TOKENS = 4000;

/** A short reason for a failed call, for the line shown under the card's entry. */
function reason(e: unknown, model: string): string {
  if (e instanceof Anthropic.AuthenticationError)
    return 'Claude did not accept the API key';
  if (e instanceof Anthropic.NotFoundError)
    return `the key has no access to ${model} (config.json "translate")`;
  if (e instanceof Anthropic.RateLimitError)
    return 'Claude is busy (rate limit), try again in a moment';
  if (e instanceof Anthropic.APIConnectionError) return 'Claude is unreachable';
  if (e instanceof Anthropic.APIError) return `Claude error ${e.status ?? ''}`;
  return (e as Error).message;
}

export class Translator {
  readonly #config: () => TranslateConfig;
  readonly #keys: ApiKeyStore;
  readonly #cache = new Map<string, Promise<string>>();

  constructor(config: () => TranslateConfig, keys: ApiKeyStore) {
    this.#config = config;
    this.#keys = keys;
  }

  /** The sentence in English; '' when there is no Claude key. Rejects with a short reason when Claude fails or declines. */
  translate(sentence: string): Promise<string> {
    const s = sentence.trim();
    if (!s || !this.#keys.available) return Promise.resolve('');
    let p = this.#cache.get(s);
    if (!p) {
      const asked = this.#ask(s);
      p = asked;
      this.#cache.set(s, asked);
      // A failure is logged (the card shows only the short reason) and not remembered: the next card from this sentence asks again.
      asked.catch((e: unknown) => {
        const err = e as Error;
        const detail =
          err.cause instanceof Error ? `: ${err.cause.message}` : '';
        console.error(`[translate] failed, ${err.message}${detail}`);
        if (this.#cache.get(s) === asked) this.#cache.delete(s);
      });
      if (this.#cache.size > CACHE_MAX) {
        const oldest = this.#cache.keys().next().value;
        if (oldest !== undefined) this.#cache.delete(oldest);
      }
    }
    return p;
  }

  async #ask(sentence: string): Promise<string> {
    const cfg = this.#config();
    const t0 = Date.now();
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await clientFor(this.#keys.saved).beta.messages.create({
        model: cfg.model,
        max_tokens: MAX_TOKENS,
        output_config: { effort: cfg.effort },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: cfg.prompt,
        messages: [{ role: 'user', content: sentence }],
      });
    } catch (e) {
      throw new Error(reason(e, cfg.model), { cause: e });
    }
    if (response.stop_reason === 'refusal')
      throw new Error('Claude declined to translate this sentence');
    const text = response.content
      .flatMap(b => (b.type === 'text' ? [b.text] : []))
      .join('\n')
      .trim();
    console.log(`[translate] ${Date.now() - t0} ms (${response.model})`);
    if (!text) throw new Error('Claude gave no translation');
    return text;
  }
}
