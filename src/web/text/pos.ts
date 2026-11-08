// Part-of-speech tags at the start of a gloss ("[noun, suru] distribution"), grouped for colouring.
// Keep the groups in step with Palette.TagGroup() in native/overlay/Theme.cs.

export type TagGroup = 'noun' | 'verb' | 'adj' | 'adv' | 'other';

const GROUPS: Record<string, TagGroup> = {
  noun: 'noun', pronoun: 'noun', numeric: 'noun', counter: 'noun',
  suru: 'verb', kuru: 'verb', zuru: 'verb', 'su-verb': 'verb', 'ri-verb': 'verb', 'nu-verb': 'verb', verb: 'verb', 'aux-verb': 'verb',
  transitive: 'verb', intransitive: 'verb',
  adjective: 'adj', 'na-adj': 'adj', 'no-adj': 'adj', adjectival: 'adj', taru: 'adj', 'ku-adj': 'adj', shiku: 'adj', nari: 'adj', 'aux-adj': 'adj',
  adverb: 'adv', 'to-adverb': 'adv',
};

export function tagGroup(tag: string): TagGroup {
  return GROUPS[tag] ?? (tag.includes('-dan') ? 'verb' : 'other'); // 5-dan, 1-dan, 5-dan (spec.), ...
}

/** Split "[noun, suru] distribution" into its tags and the gloss text. Glosses without a leading [...] have no tags. */
export function splitTags(gloss: string): { tags: string[]; text: string } {
  if (!gloss.startsWith('[')) return { tags: [], text: gloss };
  const close = gloss.indexOf(']');
  if (close < 0) return { tags: [], text: gloss };
  return { tags: gloss.slice(1, close).split(', ').filter(Boolean), text: gloss.slice(close + 1).trimStart() };
}
