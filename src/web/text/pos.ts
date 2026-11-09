// Tags at the start of a plain gloss line ("[noun, u:kana, f:food] oden"). Their colours are Jitendex's own, one per kind of
// tag: part of speech (bare), misc (m:), field (f:) and dialect (d:), plus a red one for "kana" (u:, JMdict uk: usually written in
// kana). Jitendex entries also come with structured senses (DictSense) whose tags already carry their kind; these lines are
// what other dictionaries, Anki and the lookup history use. The prefixes are written by plainGlosses() in
// src/server/dictionary/jitendex.ts. Keep in step with Palette.TagKind() in native/overlay/Theme.cs.
import type { TagKind } from '../../shared/api.ts';

export type { TagKind };

const KINDS: Record<string, TagKind> = {
  m: 'misc',
  f: 'field',
  d: 'dialect',
  u: 'kana',
};

/** A stored tag's kind and the label to show ("u:kana" -> kana, "kana"). */
export function parseTag(tag: string): { kind: TagKind; label: string } {
  const kind = tag[1] === ':' ? KINDS[tag[0] ?? ''] : undefined;
  return kind ? { kind, label: tag.slice(2) } : { kind: 'pos', label: tag };
}

/** Split "[noun, suru] distribution" into its tags and the gloss text. Glosses without a leading [...] have no tags. */
export function splitTags(gloss: string): { tags: string[]; text: string } {
  if (!gloss.startsWith('[')) return { tags: [], text: gloss };
  const close = gloss.indexOf(']');
  if (close < 0) return { tags: [], text: gloss };
  return {
    tags: gloss.slice(1, close).split(', ').filter(Boolean),
    text: gloss.slice(close + 1).trimStart(),
  };
}
