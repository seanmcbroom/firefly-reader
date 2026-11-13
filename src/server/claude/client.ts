// The Claude API client, shared by scene descriptions and card translations, with the key check and short error reasons.
import Anthropic from '@anthropic-ai/sdk';

let client: Anthropic | null = null;
let clientKey: string | null = null;

/** A client for the saved key, or (no saved key) one that reads ANTHROPIC_API_KEY from the environment. */
export function clientFor(key: string | null): Anthropic {
  if (!client || clientKey !== key) {
    client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
    clientKey = key;
  }
  return client;
}

/**
 * Server-side fallback (another model answers when this one is overloaded), for every model that has it: Haiku has none,
 * and asking for it there is an error.
 */
export function fallbackParams(
  model: string,
): Partial<
  Pick<Anthropic.Beta.Messages.MessageCreateParams, 'betas' | 'fallbacks'>
> {
  return model.startsWith('claude-haiku-')
    ? {}
    : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
}

/** A short reason for a failed call, to show the user; `where` says where the model is set. */
export function reason(e: unknown, model: string, where: string): string {
  if (e instanceof Anthropic.AuthenticationError)
    return 'Claude did not accept the API key';
  if (e instanceof Anthropic.NotFoundError)
    return `the key has no access to ${model} (${where})`;
  if (e instanceof Anthropic.RateLimitError)
    return 'Claude is busy (rate limit), try again in a moment';
  if (e instanceof Anthropic.APIConnectionError) return 'Claude is unreachable';
  if (e instanceof Anthropic.APIError) return `Claude error ${e.status ?? ''}`;
  return (e as Error).message;
}

/**
 * Check a key before it is saved by asking for the configured model's details: the Models API costs nothing, and it proves both
 * that Claude accepts the key and that the key can use the model. Throws a readable error otherwise.
 */
export async function checkApiKey(key: string, model: string): Promise<void> {
  try {
    await new Anthropic({ apiKey: key, maxRetries: 1 }).models.retrieve(model);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError)
      throw new Error(
        'Claude did not accept this key. Check that it was copied whole.',
        { cause: e },
      );
    if (e instanceof Anthropic.PermissionDeniedError)
      throw new Error('This key is not allowed to use the Claude API.', {
        cause: e,
      });
    if (e instanceof Anthropic.NotFoundError)
      throw new Error(`This key has no access to ${model}.`, { cause: e });
    if (e instanceof Anthropic.APIConnectionError)
      throw new Error(
        'Could not reach Claude to check the key. Are you online?',
        { cause: e },
      );
    throw e;
  }
}
