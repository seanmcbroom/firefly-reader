// Tutor mode: ask about the screen (the answer streams through the `tutor` event), stop an answer, this session's answers, and
// its settings (Settings > Claude).
import {
  type Effort,
  type TutorAnswersResponse,
  type TutorAskResponse,
  type TutorPrompt,
  type TutorSettings,
  type TutorSettingsResponse,
} from '../../shared/api.ts';
import { updateConfig } from '../config.ts';
import type { AppContext, Routes } from '../http/context.ts';
import { json, readJson } from '../http/server.ts';
import { BUILT_IN_PROMPTS } from './defaults.ts';

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const MAX_PROMPTS = 12;
const MAX_NAME = 40;
const MAX_TEXT = 4000;

/**
 * Tutor mode was turned on or off, its key came or went, or what it sends changed: tell the page (`tutor-state`) and the
 * helper (which registers the tutor key only while the tutor is on, so games keep it otherwise).
 */
export function announceTutor({
  tutor,
  overlay,
  events,
}: Pick<AppContext, 'tutor' | 'overlay' | 'events'>): void {
  overlay.setTutor();
  events.emit({ type: 'tutor-state', ...tutor.state() });
}

const settingsResponse = (s: TutorSettings): TutorSettingsResponse => ({
  settings: s,
  builtIn: BUILT_IN_PROMPTS.map(p => ({ ...p })),
});

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** The settings in `b`, or why they can't be saved. */
function parseSettings(b: Record<string, unknown>): TutorSettings | string {
  if (typeof b.enabled !== 'boolean' || typeof b.screenshot !== 'boolean')
    return 'enabled and screenshot must be true or false';
  if (
    typeof b.model !== 'string' ||
    !/^[a-z0-9][a-z0-9.-]{1,63}$/i.test(b.model)
  )
    return 'Choose a model';
  const effort = EFFORTS.find(e => e === b.effort);
  if (!effort) return `effort must be one of ${EFFORTS.join(', ')}`;
  if (!isInt(b.maxTokens, 500, 64000))
    return 'The answer length must be 500 to 64000 tokens';
  if (!isInt(b.lines, 0, 10)) return 'Send 0 to 10 lines';
  if (!b.screenshot && b.lines === 0)
    return 'Send the screen or some lines: the tutor needs something to look at';
  if (!Array.isArray(b.prompts) || !b.prompts.length)
    return 'Keep at least one prompt';
  if (b.prompts.length > MAX_PROMPTS)
    return `Keep at most ${MAX_PROMPTS} prompts`;
  const prompts: TutorPrompt[] = [];
  for (const p of b.prompts as Record<string, unknown>[]) {
    const id = typeof p.id === 'string' ? p.id : '';
    const name = typeof p.name === 'string' ? p.name.trim() : '';
    const text = typeof p.text === 'string' ? p.text.trim() : '';
    if (!/^[a-z0-9-]{1,40}$/i.test(id) || prompts.some(q => q.id === id))
      return 'Each prompt needs its own id';
    if (!name || name.length > MAX_NAME)
      return `Give each prompt a name of up to ${MAX_NAME} characters`;
    if (!text || text.length > MAX_TEXT)
      return `"${name}" needs its text (up to ${MAX_TEXT} characters)`;
    prompts.push({ id, name, text });
  }
  if (typeof b.prompt !== 'string' || !prompts.some(p => p.id === b.prompt))
    return 'Choose one of the prompts';
  return {
    enabled: b.enabled,
    model: b.model,
    effort,
    maxTokens: b.maxTokens,
    screenshot: b.screenshot,
    lines: b.lines,
    prompt: b.prompt,
    prompts,
  };
}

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

  'GET /api/tutor/settings': ({ config }, _req, res) =>
    json(res, 200, settingsResponse(config.tutor)),

  /** The whole TutorSettings: checked, saved to config.json, and announced to the page and the helper. */
  'POST /api/tutor/settings': async (ctx, req, res) => {
    const parsed = parseSettings(await readJson<Record<string, unknown>>(req));
    if (typeof parsed === 'string') return json(res, 400, { error: parsed });
    updateConfig(ctx.config, ctx.dataDir, { tutor: parsed });
    announceTutor(ctx);
    json(res, 200, settingsResponse(parsed));
  },
};
