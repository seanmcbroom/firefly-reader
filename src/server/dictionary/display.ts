// What a popup gets for a lookup: the entries with what Settings > Dictionary popup leaves out removed, at most `entries` of
// them. Used by GET /api/lookup (the page) and the overlay helper's lookups.
import type { DictSettings, LookupResponse } from '../../shared/api.ts';
import type { Dictionary } from './dictionary.ts';
import { trimForDisplay } from './jitendex.ts';
import { mergeByHeadword } from './merge.ts';

interface PopupQuery {
  /** The text from the hovered character on (the longest word at its start is found), or with `exact` a word to show. */
  q: string;
  /** Exactly `q` (a click on a cross-reference), narrowed to this reading when one is given. */
  exact?: boolean;
  reading?: string;
  /** One entry per headword and reading, with a section per dictionary (the native popup's layout). */
  merge?: boolean;
}

export function popupEntries(
  dict: Dictionary,
  settings: DictSettings,
  { q, exact, reading, merge }: PopupQuery,
): LookupResponse {
  const lookedUp = exact ? dict.lookupExact(q, reading) : dict.lookup(q);
  const found = dict.hasKanji
    ? { ...lookedUp, kanjiLinks: true as const }
    : lookedUp;
  if (!merge)
    return {
      ...found,
      entries: trimForDisplay(
        found.entries.slice(0, settings.entries),
        settings,
      ),
    };
  const merged = mergeByHeadword(trimForDisplay(found.entries, settings));
  return { ...found, entries: merged.slice(0, settings.entries) };
}
