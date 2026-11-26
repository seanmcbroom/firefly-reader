// Scene description of a video frame, and the Claude API key it uses. A failed call to Claude answers 502.
import {
  errorMessage,
  type ApiKeyRequest,
  type DescribeRequest,
  type DescribeResult,
} from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { HttpError, json, readJson, upstream } from '../http/server.ts';
import { oneOf, str } from '../http/validate.ts';
import { checkApiKey, describeScene } from './describe.ts';

const MEDIA_TYPES = ['image/jpeg', 'image/png'] as const;

export const describeRoutes: Routes = {
  'POST /api/describe': async ({ config, apiKey }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof DescribeRequest, unknown>>>(req);
    const body: DescribeRequest = {
      image: str('image', b.image, true),
      mediaType: oneOf('mediaType', MEDIA_TYPES, b.mediaType),
      context: typeof b.context === 'string' ? b.context : '',
    };
    if (!apiKey.available)
      throw new HttpError(
        400,
        'No Claude API key: add one in Settings > Scene description.',
      );
    await upstream(
      res,
      async () =>
        (await describeScene(
          body,
          config.describe,
          apiKey,
        )) satisfies DescribeResult,
    );
  },

  'GET /api/describe/key': ({ apiKey }, _req, res) =>
    json(res, 200, apiKey.status()),

  // { apiKey: "sk-ant-…" } checks and saves a key; { apiKey: null } forgets the saved one.
  'POST /api/describe/key': async ({ config, apiKey }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof ApiKeyRequest, unknown>>>(req);
    if (b.apiKey === null) {
      apiKey.save(null);
      return json(res, 200, apiKey.status());
    }
    const key = typeof b.apiKey === 'string' ? b.apiKey.trim() : '';
    if (!key || /\s/.test(key))
      throw new HttpError(
        400,
        'Paste the whole key: one line, starting with sk-ant-.',
      );
    try {
      await checkApiKey(key, config.describe.model);
    } catch (e) {
      throw new HttpError(400, errorMessage(e));
    }
    apiKey.save(key);
    console.log('[describe] API key saved');
    json(res, 200, apiKey.status());
  },
};
