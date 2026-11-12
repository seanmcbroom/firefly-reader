// Merge lookup results that share a headword and reading (e.g. 食べる/たべる from Jitendex and from 研究社) into one entry with a
// section per dictionary, Yomitan's "group by term" style. Used for the Desktop overlay's popup.
import type { DictEntry, DictSection } from '../../shared/api.ts';

type Group = DictEntry & {
  sections: DictSection[];
  seqs: Map<string, number | undefined>;
};

const sectionOf = (e: DictEntry | DictSection): DictSection => ({
  dict: e.dict,
  glosses: e.glosses,
  ...(e.senses ? { senses: e.senses } : {}),
  ...(e.blocks ? { blocks: e.blocks } : {}),
  ...(e.forms ? { forms: e.forms } : {}),
  ...(e.src ? { src: e.src } : {}),
});

/** Add one dictionary's part to a group: a new section, or (the same dictionary again) appended without exact duplicates. */
function addSection(group: Group, part: DictSection, seq?: number): void {
  const same = group.sections.find(s => s.dict === part.dict);
  if (!same) {
    group.sections.push(sectionOf(part));
    group.seqs.set(part.dict, seq);
    return;
  }
  same.glosses = [
    ...same.glosses,
    ...part.glosses.filter(g => !same.glosses.includes(g)),
  ];
  if (part.senses) same.senses = [...(same.senses ?? []), ...part.senses];
  if (part.blocks) same.blocks = [...(same.blocks ?? []), ...part.blocks];
  same.forms ??= part.forms;
  if (part.src) same.src = [...(same.src ?? []), ...part.src];
}

export function mergeByHeadword(entries: DictEntry[]): DictEntry[] {
  const groups: Group[] = [];
  const byKey = new Map<string, Group>();
  for (const e of entries) {
    const key = `${e.term}\u0000${e.reading}`;
    const group = byKey.get(key);
    // Two JMdict entries with one spelling and reading (a different `seq`) stay apart, each with its own forms table.
    const separate =
      group !== undefined &&
      e.seq !== undefined &&
      group.seqs.has(e.dict) &&
      group.seqs.get(e.dict) !== e.seq;
    if (group && !separate) {
      addSection(group, e, e.seq);
      group.seen ??= e.seen;
    } else {
      const fresh: Group = {
        ...e,
        sections: [sectionOf(e)],
        seqs: new Map([[e.dict, e.seq]]),
      };
      if (!group) byKey.set(key, fresh); // other dictionaries join the first group for this headword
      groups.push(fresh); // the group keeps the place of its best-ranked entry
    }
  }

  // Some dictionaries (研究社) list a word without a reading. When exactly one group has the same kanji with a reading, that is
  // the same word: fold it in. With several readings (日本語: にほんご, にっぽんご) it would be a guess, so it stays separate.
  const kept = groups.filter(g => {
    if (g.reading) return true;
    const withReading = groups.filter(
      o => o !== g && o.term === g.term && o.reading,
    );
    const target = withReading.length === 1 ? withReading[0] : undefined;
    if (!target) return true;
    for (const s of g.sections) addSection(target, s);
    return false;
  });

  return kept.map(({ sections, seqs: _seqs, src: _src, ...rest }) => {
    const glosses = sections.flatMap(s => s.glosses);
    // Every row the entry now stands for, in order (an Anki card shows them all).
    const srcs = sections.flatMap(s => s.src ?? []);
    const src = srcs.length ? { src: srcs } : {};
    // A word found in only one dictionary stays a plain entry.
    if (sections.length > 1)
      return {
        ...rest,
        glosses,
        dict: sections.map(s => s.dict).join(' · '),
        sections,
        ...src,
      };
    const only = sections[0];
    return {
      ...rest,
      glosses,
      ...(only?.senses ? { senses: only.senses } : {}),
      ...(only?.blocks ? { blocks: only.blocks } : {}),
      ...(only?.forms ? { forms: only.forms } : {}),
      ...src,
    };
  });
}
