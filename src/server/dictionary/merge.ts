// Merge lookup results that share a headword and reading (e.g. 食べる/たべる from Jitendex and from 研究社) into one entry with a
// section per dictionary, Yomitan's "group by term" style. Used for the Desktop overlay's popup.
import type { DictEntry, DictSection } from '../../shared/api.ts';

type Group = DictEntry & { sections: DictSection[] };

/** Add one dictionary's glosses to a group: a new section, or (the same dictionary again) appended without exact duplicates. */
function addSection(group: Group, dict: string, glosses: string[]): void {
  const same = group.sections.find((s) => s.dict === dict);
  if (same) same.glosses = [...same.glosses, ...glosses.filter((g) => !same.glosses.includes(g))];
  else group.sections.push({ dict, glosses });
}

export function mergeByHeadword(entries: DictEntry[]): DictEntry[] {
  const groups: Group[] = [];
  const byKey = new Map<string, Group>();
  for (const e of entries) {
    const key = `${e.term}\u0000${e.reading}`;
    const group = byKey.get(key);
    if (group) {
      addSection(group, e.dict, e.glosses);
      group.seen ??= e.seen;
    } else {
      const fresh: Group = { ...e, sections: [{ dict: e.dict, glosses: e.glosses }] };
      byKey.set(key, fresh);
      groups.push(fresh); // the group keeps the place of its best-ranked entry
    }
  }

  // Some dictionaries (研究社) list a word without a reading. When exactly one group has the same kanji with a reading, that is
  // the same word: fold it in. With several readings (日本語: にほんご, にっぽんご) it would be a guess, so it stays separate.
  const kept = groups.filter((g) => {
    if (g.reading) return true;
    const withReading = groups.filter((o) => o !== g && o.term === g.term && o.reading);
    const target = withReading.length === 1 ? withReading[0] : undefined;
    if (!target) return true;
    for (const s of g.sections) addSection(target, s.dict, s.glosses);
    return false;
  });

  return kept.map(({ sections, ...rest }) => {
    const glosses = sections.flatMap((s) => s.glosses);
    // A word found in only one dictionary stays a plain entry.
    return sections.length > 1 ? { ...rest, glosses, dict: sections.map((s) => s.dict).join(' · '), sections } : { ...rest, glosses };
  });
}
