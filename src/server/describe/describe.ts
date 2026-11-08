// AI scene description via the Claude API.
import Anthropic from '@anthropic-ai/sdk';
import type { DescribeRequest, DescribeResult } from '../../shared/api.ts';
import type { DescribeConfig } from '../config.ts';

let client: Anthropic | null = null;

export function describeAvailable(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN);
}

export async function describeScene(req: DescribeRequest, cfg: DescribeConfig): Promise<DescribeResult> {
  if (!describeAvailable()) {
    throw new Error('ANTHROPIC_API_KEY is not set. Set it (e.g. `setx ANTHROPIC_API_KEY sk-ant-...`), then restart Blueberry.');
  }
  client ??= new Anthropic();
  const t0 = Date.now();

  let prompt = cfg.prompt;
  if (req.context) prompt += `\n\nThe most recent dialogue line I OCR'd was:\n${req.context}`;

  const response = await client.beta.messages.create({
    model: cfg.model,
    max_tokens: cfg.maxTokens,
    output_config: { effort: cfg.effort },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: req.mediaType, data: req.image } },
        { type: 'text', text: prompt },
      ],
    }],
  });

  if (response.stop_reason === 'refusal') throw new Error('Claude declined to describe this scene.');
  const text = response.content
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n')
    .trim();
  return { text, model: response.model, truncated: response.stop_reason === 'max_tokens', ms: Date.now() - t0 };
}
