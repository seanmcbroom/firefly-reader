// The tags at the start of a plain gloss line: "[noun, u:kana, f:food] oden". A part-of-speech tag is bare; misc (m:), field
// (f:), dialect (d:) and "kana" (u:, JMdict uk: usually written in kana) tags carry their kind as a prefix. Jitendex's
// structured senses keep their tags apart (DictSense); these lines are what other dictionaries, Anki's plain glossary and the
// lookup history use. plainGlosses() (src/server/dictionary/jitendex.ts) writes them, the page and Anki read them here, and
// the native popup reads them in Palette.TagKind() (native/overlay/Theme.cs): keep that in step.
import type { TagKind } from './api.ts';

/** The letter of each kind of tag: the gloss line prefix ("m:"), and the dictionary cache's tag codes ("p:n", "m:col"). */
export const TAG_LETTER: Record<TagKind, string> = {
  pos: 'p',
  misc: 'm',
  field: 'f',
  dialect: 'd',
  kana: 'u',
};

const KIND_OF = Object.fromEntries(
  Object.entries(TAG_LETTER).map(([kind, letter]) => [letter, kind]),
) as Record<string, TagKind>;

/** A tag as a gloss line writes it: "noun", "m:colloquial". */
export function tagText(kind: TagKind, label: string): string {
  return kind === 'pos' ? label : `${TAG_LETTER[kind]}:${label}`;
}

/** A gloss line's tag: its kind and the label to show ("u:kana" -> kana, "kana"). */
export function parseTag(tag: string): { kind: TagKind; label: string } {
  const kind = tag[1] === ':' ? KIND_OF[tag[0] ?? ''] : undefined;
  return kind && kind !== 'pos'
    ? { kind, label: tag.slice(2) }
    : { kind: 'pos', label: tag };
}

/** Split "[noun, suru] distribution" into its tags and the gloss text. A gloss without a leading [...] has no tags. */
export function splitTags(gloss: string): { tags: string[]; text: string } {
  if (!gloss.startsWith('[')) return { tags: [], text: gloss };
  const close = gloss.indexOf(']');
  if (close < 0) return { tags: [], text: gloss };
  return {
    tags: gloss.slice(1, close).split(', ').filter(Boolean),
    text: gloss.slice(close + 1).trimStart(),
  };
}
