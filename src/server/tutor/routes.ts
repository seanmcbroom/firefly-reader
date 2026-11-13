// Tutor mode: ask about the screen (the answer streams through the `tutor` event), stop an answer, and this session's answers.
import type {
  TutorAnswersResponse,
  TutorAskResponse,
} from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';

export const tutorRoutes: Routes = {
  'GET /api/tutor': ({ tutor }, _req, res) => {
    const out: TutorAnswersResponse = { answers: tutor.answers() };
    json(res, 200, out);
  },

  /** `{ image?, lines }`: answers `{ id }` at once; the text follows as `tutor` events. */
  'POST /api/tutor': async ({ tutor }, req, res) => {
    if (!tutor.on)
      return json(res, 409, {
        error:
          'Turn on tutor mode and add a Claude API key in Settings > Claude.',
      });
    const b = await readJson<{ image?: unknown; lines?: unknown }>(req);
    const lines = Array.isArray(b.lines)
      ? b.lines.filter((l): l is string => typeof l === 'string')
      : [];
    const image = typeof b.image === 'string' && b.image ? b.image : undefined;
    const out: TutorAskResponse = { id: tutor.ask({ image, lines }).id };
    json(res, 200, out);
  },

  /** `{ id }`: stop that answer if it is still being written (its panel was closed). */
  'POST /api/tutor/cancel': async ({ tutor }, req, res) => {
    const b = await readJson<{ id?: unknown }>(req);
    if (typeof b.id !== 'number')
      return json(res, 400, { error: 'id must be a number' });
    tutor.cancel(b.id);
    json(res, 200, {});
  },
};
