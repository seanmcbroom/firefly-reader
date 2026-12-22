// The free dictionaries Firefly offers to download (none is bundled): the Dictionaries sheet lists the ones not installed yet,
// and the "no dictionary" banner gets them all. Where each comes from is in src/server/dictionary/remote.ts.
import type { DictsResponse } from './api.ts';

/** `words`: lookups find words with it (DictInfo.words, before it is installed). */
export const DEFAULT_DICTS = [
  { id: 'jitendex-yomitan.zip', name: 'Jitendex', words: true },
  { id: 'KANJIDIC_english.zip', name: 'KANJIDIC', words: false },
  { id: 'jiten_freq_global.zip', name: 'Jiten', words: false },
] as const;

export type DefaultDict = (typeof DEFAULT_DICTS)[number];
/** The zip name a default dictionary is saved under: the name its own site gives it. */
export type DefaultDictId = DefaultDict['id'];

export const defaultDict = (id: string): DefaultDict | undefined =>
  DEFAULT_DICTS.find(d => d.id === id);

/**
 * The default dictionaries that are neither installed nor on their way. One added by hand under another file name counts as
 * installed: its title starts with the name as a whole word ("Jitendex.org [2026-11-23]" is Jitendex, not Jiten).
 */
export function missingDefaults({
  items,
  building,
}: DictsResponse): DefaultDict[] {
  return DEFAULT_DICTS.filter(
    ({ id, name }) =>
      !building.some(b => b.id === id) &&
      !items.some(d => d.id === id || new RegExp(`^${name}\\b`).test(d.title)),
  );
}
