// Scene description of a video frame, and the Claude API key it uses.
import { errorMessage, type DescribeRequest } from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';
import { checkApiKey, describeScene } from './describe.ts';

export const describeRoutes: Routes = {
  'POST /api/describe': async ({ config, apiKey }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof DescribeRequest, unknown>>>(req);
    if (typeof b.image !== 'string' || !b.image)
      return json(res, 400, { error: 'image (base64) is required' });
    if (b.mediaType !== 'image/jpeg' && b.mediaType !== 'image/png')
      return json(res, 400, {
        error: 'mediaType must be "image/jpeg" or "image/png"',
      });
    const body: DescribeRequest = {
      image: b.image,
      mediaType: b.mediaType,
      context: typeof b.context === 'string' ? b.context : '',
    };
    try {
      json(res, 200, await describeScene(body, config.describe, apiKey));
    } catch (e) {
      const message = errorMessage(e);
      console.error('[describe]', message);
      json(res, 500, { error: message });
    }
  },

  'GET /api/describe/key': ({ apiKey }, _req, res) =>
    json(res, 200, apiKey.status()),

  /** `{ apiKey: "sk-ant-…" }` checks and saves a key; `{ apiKey: null }` forgets the saved one. */
  'POST /api/describe/key': async ({ config, apiKey }, req, res) => {
    const b = await readJson<{ apiKey?: unknown }>(req);
    if (b.apiKey === null) {
      apiKey.save(null);
      return json(res, 200, apiKey.status());
    }
    const key = typeof b.apiKey === 'string' ? b.apiKey.trim() : '';
    if (!key || /\s/.test(key))
      return json(res, 400, {
        error: 'Paste the whole key: one line, starting with sk-ant-.',
      });
    try {
      await checkApiKey(key, config.describe.model);
    } catch (e) {
      return json(res, 400, { error: errorMessage(e) });
    }
    apiKey.save(key);
    console.log('[describe] API key saved');
    json(res, 200, apiKey.status());
  },
};
