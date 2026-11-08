// Scene description of a video frame.
import type { DescribeRequest } from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';
import { describeScene } from './describe.ts';

export const describeRoutes: Routes = {
  'POST /api/describe': async ({ config }, req, res) => {
    const body = await readJson<DescribeRequest>(req);
    try {
      json(res, 200, await describeScene(body, config.describe));
    } catch (e) {
      const message = (e as Error).message;
      console.error('[describe]', message);
      json(res, 500, { error: message });
    }
  },
};
