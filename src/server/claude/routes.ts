// The Claude API key, shared by the tutor and card translations.
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';
import { checkApiKey } from './client.ts';

export const claudeRoutes: Routes = {
  'GET /api/claude/key': ({ apiKey }, _req, res) =>
    json(res, 200, apiKey.status()),

  /** `{ apiKey: "sk-ant-…" }` checks and saves a key; `{ apiKey: null }` forgets the saved one. */
  'POST /api/claude/key': async ({ config, apiKey, events }, req, res) => {
    const b = await readJson<{ apiKey?: unknown }>(req);
    if (b.apiKey === null) {
      apiKey.save(null);
      events.emit({
        type: 'tutor-state',
        on: config.tutor.enabled && apiKey.available,
        screenshot: config.tutor.screenshot,
      });
      return json(res, 200, apiKey.status());
    }
    const key = typeof b.apiKey === 'string' ? b.apiKey.trim() : '';
    if (!key || /\s/.test(key))
      return json(res, 400, {
        error: 'Paste the whole key: one line, starting with sk-ant-.',
      });
    try {
      // The model the key will be used with first: the tutor's, else the translations'.
      await checkApiKey(
        key,
        config.tutor.enabled ? config.tutor.model : config.translate.model,
      );
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
    apiKey.save(key);
    console.log('[claude] API key saved');
    events.emit({
      type: 'tutor-state',
      on: config.tutor.enabled,
      screenshot: config.tutor.screenshot,
    });
    json(res, 200, apiKey.status());
  },
};
