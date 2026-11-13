// Tutor mode's defaults: the built-in master prompts, and the settings a config.json without `tutor` gets (carried over from
// the scene description it replaces, `describe`, when that was set up by hand).
import type { Effort, TutorPrompt, TutorSettings } from '../../shared/api.ts';

/** Plain text only: the Desktop panel draws the answer as it comes, with no Markdown. */
const PLAIN = 'Answer in English, in plain text without Markdown.';

export const BUILT_IN_PROMPTS: readonly TutorPrompt[] = [
  {
    id: 'scene',
    name: 'Scene and story',
    text: `You are a Japanese tutor sitting beside me while I play a video game in Japanese to learn the language. You get a screenshot of the game and the lines I read lately. Briefly tell me what is happening and anything that helps me follow the story. Quote the Japanese on screen with readings for kanji in hiragana, and explain a few useful words or grammar points. ${PLAIN} Keep it short.`,
  },
  {
    id: 'line',
    name: 'Line breakdown',
    text: `You are a Japanese tutor helping me read a video game in Japanese. Take the most recent line I read (the screenshot shows where it is): give a natural translation, then go through it word by word with readings in hiragana and meanings, then explain the grammar that matters. ${PLAIN}`,
  },
  {
    id: 'kanji',
    name: 'Kanji and readings',
    text: `You are a Japanese tutor helping me read a video game in Japanese. List the words written with kanji on screen and in the lines I read, one per line, each with its reading in hiragana and a short meaning. ${PLAIN}`,
  },
];

export const DEFAULT_TUTOR: TutorSettings = {
  enabled: false,
  model: 'claude-opus-5-5',
  effort: 'low',
  maxTokens: 4000,
  screenshot: true,
  lines: 3,
  prompt: 'scene',
  prompts: BUILT_IN_PROMPTS.map(p => ({ ...p })),
};

/** The prompt scene descriptions shipped with: a config.json still holding it was never edited. */
const OLD_DESCRIBE_PROMPT =
  'Describe what is happening in this video game scene for a Japanese learner.';

/** The scene description's settings (config.json `describe`, before tutor mode). */
interface OldDescribe {
  model?: string;
  effort?: Effort;
  maxTokens?: number;
  prompt?: string;
}

/**
 * The tutor settings for a config.json: its own `tutor` merged over the defaults, else carried over from `describe`. Someone
 * who wrote a `describe` section used scene descriptions on purpose, so the tutor is on for them, with their prompt first.
 */
export function tutorSettings(
  tutor: Partial<TutorSettings> | undefined,
  describe: OldDescribe | undefined,
): TutorSettings {
  if (tutor) return normalize({ ...DEFAULT_TUTOR, ...tutor });
  if (!describe) return normalize({ ...DEFAULT_TUTOR });
  const own =
    describe.prompt && describe.prompt !== OLD_DESCRIBE_PROMPT
      ? [{ id: 'mine', name: 'My prompt', text: describe.prompt }]
      : [];
  return normalize({
    ...DEFAULT_TUTOR,
    enabled: true,
    model: describe.model ?? DEFAULT_TUTOR.model,
    effort: describe.effort ?? DEFAULT_TUTOR.effort,
    maxTokens: describe.maxTokens ?? DEFAULT_TUTOR.maxTokens,
    prompt: own[0]?.id ?? DEFAULT_TUTOR.prompt,
    prompts: [...own, ...DEFAULT_TUTOR.prompts],
  });
}

/** Never without a prompt, and the selected one exists. */
function normalize(s: TutorSettings): TutorSettings {
  const prompts = s.prompts.length ? s.prompts : DEFAULT_TUTOR.prompts;
  const prompt = prompts.some(p => p.id === s.prompt)
    ? s.prompt
    : (prompts[0]?.id ?? '');
  return { ...s, prompts, prompt };
}
