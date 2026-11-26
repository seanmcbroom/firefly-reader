// AI scene description via the Claude API.
import Anthropic from '@anthropic-ai/sdk';
import type { DescribeRequest, DescribeResult } from '../../shared/api.ts';
import type { DescribeConfig } from '../config.ts';
import type { ApiKeyStore } from './api-key.ts';

let client: Anthropic | null = null;
let clientKey: string | null = null;

/** A client for the saved key, or (no saved key) one that reads ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN from the environment. */
function clientFor(key: string | null): Anthropic {
  if (!client || clientKey !== key) {
    client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
    clientKey = key;
  }
  return client;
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

export async function describeScene(
  req: DescribeRequest,
  cfg: DescribeConfig,
  keys: ApiKeyStore,
): Promise<DescribeResult> {
  if (!keys.available)
    throw new Error(
      'No Claude API key: add one in Settings > Scene description.',
    );
  const t0 = Date.now();

  let prompt = cfg.prompt;
  if (req.context)
    prompt += `\n\nThe most recent dialogue line I OCR'd was:\n${req.context}`;

  const response = await clientFor(keys.saved).beta.messages.create({
    model: cfg.model,
    max_tokens: cfg.maxTokens,
    output_config: { effort: cfg.effort },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: req.mediaType,
              data: req.image,
            },
          },
          { type: 'text', text: prompt },
        ],
      },
    ],
  });

  if (response.stop_reason === 'refusal')
    throw new Error('Claude declined to describe this scene.');
  const text = response.content
    .flatMap(b => (b.type === 'text' ? [b.text] : []))
    .join('\n')
    .trim();
  console.log(`[describe] ${response.model}, ${Date.now() - t0} ms`); // the model that answered (a fallback may stand in)
  return { text, truncated: response.stop_reason === 'max_tokens' };
}
