// AI scene description via the Claude API.
import type { DescribeRequest, DescribeResult } from '../../shared/api.ts';
import type { DescribeConfig } from '../config.ts';
import type { ApiKeyStore } from './api-key.ts';
import { clientFor, fallbackParams } from './client.ts';

export async function describeScene(
  req: DescribeRequest,
  cfg: DescribeConfig,
  keys: ApiKeyStore,
): Promise<DescribeResult> {
  if (!keys.available)
    throw new Error('No Claude API key: add one in Settings > Claude.');
  const t0 = Date.now();

  let prompt = cfg.prompt;
  if (req.context)
    prompt += `\n\nThe most recent dialogue line I OCR'd was:\n${req.context}`;

  const response = await clientFor(keys.saved).beta.messages.create({
    model: cfg.model,
    max_tokens: cfg.maxTokens,
    output_config: { effort: cfg.effort },
    ...fallbackParams(cfg.model),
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
  return {
    text,
    model: response.model,
    truncated: response.stop_reason === 'max_tokens',
    ms: Date.now() - t0,
  };
}
