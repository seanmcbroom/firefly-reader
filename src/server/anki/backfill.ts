// The glossary backfill (Settings > Anki): finds the notes Firefly made, by tag and note type, and rebuilds their glossary
// fields from the dictionaries loaded now. docs/anki.md explains how a note is matched to a word.
import {
  errorMessage,
  type AnkiBackfillPreview,
  type AnkiBackfillProgress,
  type AnkiConfig,
  type DictEntry,
} from '../../shared/api.ts';
import { hasKanji } from '../../shared/furigana.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import { mergeByHeadword } from '../dictionary/merge.ts';
import type { GlossaryMedia } from './glossary.ts';

/** What a backfill uses of `Anki` (anki.ts). */
export interface BackfillHost {
  dict: Dictionary;
  /** The card settings, as they are now. */
  config: () => AnkiConfig;
  /** An AnkiConnect call. */
  invoke: <T>(action: string, params?: Record<string, unknown>) => Promise<T>;
  /** The note fields of a card for `entry`; the pictures they show are added to `media`. */
  fill: (entry: DictEntry, media: GlossaryMedia) => Record<string, string>;
}

/** The text of a note field: tags dropped, entities undone (a field made from {expression} is HTML-escaped). */
function fieldText(html: string | undefined): string {
  return (html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/** Escapes what Anki's search treats specially inside a quoted value. */
export const searchValue = (s: string): string => s.replace(/[\\"*_]/g, '\\$&');

const GLOSSARY_TOKEN = /\{glossary(-brief|-first|-yomitan)?\}/;

interface NoteInfo {
  noteId: number;
  tags: string[];
  fields: Record<string, { value: string }>;
}

/**
 * The note fields a backfill reads (expression, reading, and kanji if a field has it) and rewrites (glossary), from the card
 * field templates.
 */
function backfillFields(c: AnkiConfig): {
  expression?: string;
  reading?: string;
  kanji?: string;
  glossary: string[];
} {
  const named = (token: string): string | undefined =>
    Object.entries(c.fields).find(([, t]) => t.trim() === token)?.[0];
  return {
    expression: named('{expression}'),
    reading: named('{reading}'),
    kanji: named('{kanji}'),
    glossary: Object.entries(c.fields)
      .filter(([, t]) => GLOSSARY_TOKEN.test(t))
      .map(([name]) => name),
  };
}

/** Why a backfill can't run with these card settings, or null. */
function backfillProblem(
  c: AnkiConfig,
  f: ReturnType<typeof backfillFields>,
): string | null {
  if (!c.model) return 'Choose a note type first.';
  if (!c.tags.length) return 'Set a tag first: only notes with it are changed.';
  if (!f.glossary.length) return 'No field uses {glossary}.';
  if (!f.expression || !f.reading)
    return 'Notes are matched by two fields: one set to {expression} and one set to {reading}.';
  return null;
}

/** One note a backfill will rewrite, with the entry that gives it a glossary. */
interface BackfillJob {
  noteId: number;
  entry: DictEntry;
}

/**
 * The notes a backfill may touch: those with every card tag and the card note type, matched by expression and reading to a
 * loaded dictionary entry. Nothing else in the collection is looked at.
 */
export async function scanNotes(host: BackfillHost): Promise<{
  preview: AnkiBackfillPreview;
  jobs: BackfillJob[];
}> {
  const c = host.config();
  const preview: AnkiBackfillPreview = {
    notes: 0,
    matched: 0,
    notFound: 0,
    readingMismatch: 0,
    ambiguous: 0,
    unreadable: 0,
    tags: c.tags,
    model: c.model,
  };
  const f = backfillFields(c);
  const problem = backfillProblem(c, f);
  if (problem || !f.expression || !f.reading)
    return { preview: { ...preview, problem: problem ?? '' }, jobs: [] };
  const query = [
    `note:"${searchValue(c.model)}"`,
    ...c.tags.map(t => `tag:"${searchValue(t)}"`),
  ].join(' ');
  const ids = await host.invoke<number[]>('findNotes', { query });
  preview.notes = ids.length;
  const jobs: BackfillJob[] = [];
  const wanted = c.tags.map(t => t.toLowerCase());
  for (let i = 0; i < ids.length; i += 200) {
    const infos = await host.invoke<NoteInfo[]>('notesInfo', {
      notes: ids.slice(i, i + 200),
    });
    for (const n of infos) {
      const have = n.tags.map(t => t.toLowerCase());
      if (!wanted.every(t => have.includes(t))) continue; // the search said so; checked again before writing
      const term = fieldText(n.fields[f.expression]?.value);
      const reading = fieldText(n.fields[f.reading]?.value);
      if (!term) {
        preview.unreadable++;
        continue;
      }
      const kanji = f.kanji ? fieldText(n.fields[f.kanji]?.value) : '';
      const head = headword(host.dict, term, reading, kanji);
      if (head === null) {
        preview.ambiguous++;
        continue;
      }
      const found = spelled(host.dict, head, reading);
      if (!found.length) {
        preview.notFound++;
        continue;
      }
      // The word as the native popup shows it: one entry with a section per dictionary, a reading-less dictionary's folded
      // in. A reading-less entry (or note) stands for the headword itself.
      const entry = mergeByHeadword(found).find(
        e => (e.reading || e.term) === (reading || term),
      );
      if (!entry) {
        preview.readingMismatch++;
        continue;
      }
      jobs.push({ noteId: n.noteId, entry });
      preview.matched++;
    }
  }
  return { preview, jobs };
}

/**
 * The dictionary entries spelled `term`, read `reading` when any are, and those of dictionaries that give no reading (研究社),
 * which lookupExact leaves out once some are read that way (asked without the reading, it could cut the one read that way
 * off: it keeps 10 per dictionary).
 */
function spelled(dict: Dictionary, term: string, reading: string): DictEntry[] {
  const exactly = (r?: string): DictEntry[] =>
    dict.lookupExact(term, r).entries.filter(e => e.term === term);
  const own = exactly(reading || undefined);
  const bare = own.some(e => !e.reading)
    ? []
    : exactly().filter(e => !e.reading);
  return [...own, ...bare];
}

/**
 * The headword a note is about. Usually its expression. An expression in kana only (かける, たくさん) that no entry is
 * spelled as is matched reading to reading, in the first dictionary (in your order) with an entry read that way: its word
 * (沢山). Spellings of one word (相変わらず, 相変らず) share the dictionary's sequence number and count once; when several
 * words are read alike, the note's {kanji} field chooses (掛ける, not 欠ける). Null when it can't: the backfill won't guess.
 */
function headword(
  dict: Dictionary,
  term: string,
  reading: string,
  kanji: string,
): string | null {
  if (hasKanji(term) || spelled(dict, term, reading).length) return term;
  const want = reading || term;
  const keys = reading && reading !== term ? [term, reading] : [term];
  const read = keys
    .flatMap(k => dict.lookupExact(k).entries)
    .filter(e => e.reading === want);
  const first = read[0]?.dict;
  if (first === undefined) return term; // nothing read that way: counted as not found
  const words = new Map<string, DictEntry[]>(); // one word's spellings, best first
  for (const e of read) {
    if (e.dict !== first) continue;
    const id = e.seq === undefined ? `t:${e.term}` : `q:${e.seq}`;
    words.set(id, [...(words.get(id) ?? []), e]);
  }
  let found = [...words.values()];
  if (found.length > 1 && hasKanji(kanji))
    found = found.filter(w => w.some(e => e.term === kanji));
  const [word] = found;
  return found.length === 1 && word?.[0] ? word[0].term : null;
}

/**
 * Rebuilds the glossary fields of the notes `scanNotes` matches, from the dictionaries loaded now, replacing
 * what they hold. Other fields are left alone, and a note whose glossary would come out empty is skipped, not blanked.
 * Resolves with the final progress (its `error` set when it stopped part way); one run at a time (Anki.backfill).
 */
export async function runBackfill(
  host: BackfillHost,
  progress: (p: AnkiBackfillProgress) => void,
): Promise<AnkiBackfillProgress> {
  const p: AnkiBackfillProgress = {
    done: 0,
    total: 0,
    updated: 0,
    skipped: 0,
  };
  try {
    const { jobs } = await scanNotes(host);
    p.total = jobs.length;
    const glossary = backfillFields(host.config()).glossary;
    const stored = new Set<string>();
    progress({ ...p });
    for (const job of jobs) {
      const media: GlossaryMedia = new Map();
      const filled = host.fill(job.entry, media);
      const fields = Object.fromEntries(
        glossary.map(name => [name, filled[name] ?? '']),
      );
      if (
        Object.values(fields).some(v => !fieldText(v) && !v.includes('<img'))
      ) {
        p.skipped++;
      } else {
        for (const [filename, data] of media) {
          if (stored.has(filename)) continue;
          await host.invoke('storeMediaFile', {
            filename,
            data: data.toString('base64'),
          });
          stored.add(filename);
        }
        await host.invoke('updateNoteFields', {
          note: { id: job.noteId, fields },
        });
        p.updated++;
      }
      p.done++;
      if (p.done % 5 === 0) progress({ ...p });
    }
    p.finished = true;
    return p;
  } catch (e) {
    p.error = errorMessage(e);
    return p;
  }
}
