# Dictionaries

`src/server/dictionary/`. Firefly reads [Yomitan](https://github.com/yomidevs/yomitan) dictionary zips. None is bundled:
three free ones (Jitendex, KANJIDIC and Jiten's frequency list, all CC BY-SA 4.0) are offered for download until installed.
Each zip is converted once into an on-disk cache, and only a small index stays in memory.

## Files

| File | What |
| --- | --- |
| `zip.ts` | minimal zip reader (stored and deflate entries, no zip64): `readZip` for a zip in memory, `openZip` to read just one entry from the file |
| `yomitan.ts` | the format: row types (`TermRow`, `TagRow`, `Gloss`, `IndexJson`), banks and their rows (`bankRows`), tags described from the tag bank (`describeTag`), `zipStem` |
| `build.ts` | zip → cache, run in a worker thread; `CachedEntry`, `BuildResult`, `CACHE_VERSION` |
| `freq.ts` | frequency rows: parsed, written to `freq.txt`/`freq.idx`, found there |
| `kanji.ts` | a kanji dictionary's characters: written to `kanji.jsonl`/`kanji.json`, found there as `KanjiEntry` |
| `cache-files.ts` | reading a cache's files: small ones whole, one line of a big one by offset |
| `jitendex.ts` | Jitendex's structured content → `DictSense`/`DictForms`; tag codes; `trimForDisplay` |
| `dictionary.ts` | `Dictionary`: the installed list, loading, on/off, order, lookups |
| `deinflect.ts` | Yomitan-style deinflection rules |
| `merge.ts` | merging entries with one headword and reading across dictionaries (native popup) |
| `display.ts` | `popupEntries`: what a popup gets for a lookup (used by the route and the overlay) |
| `original.ts` | reading an entry's original rows back from its zip (Anki cards) |
| `remote.ts` | where the default dictionaries are downloaded from, and Yomitan's update check |
| `routes.ts` | the routes ([http-api.md](http-api.md#dictionaries-dictionaryroutests)) |

## The Yomitan format, briefly

A dictionary zip holds `index.json` (title, revision, attribution, and optionally `indexUrl`/`downloadUrl` for updates),
`term_bank_N.json` (rows `[term, reading, definitionTags, rules, score, glossary, sequence, termTags]`),
`term_meta_bank_N.json` (frequency or pitch rows), `tag_bank_N.json` (`[name, category, order, notes, score]`), optionally
`styles.css` and pictures. A gloss is a string, `{type:"text"}`, `{type:"structured-content", content}` (an HTML-like tree),
or `[term, reasons]` (a redirect: this row is a form of another term).

## Adding a dictionary

- **Upload**: `POST /api/dicts?name=<file>.zip` streams the body to `dict/<name>` (no size limit; `zipFileName` refuses names
  Windows can't store or that could leave `dict/`), answers 202, then `Dictionary.install(id)`.
- **The default ones** (`DEFAULT_DICTS`, `src/shared/default-dicts.ts`): `POST /api/dicts/default?id=<zip name>` downloads the
  latest zip (`remote.ts`: the address the dictionary's own index.json announces, else a fixed one), then installs it. The
  Dictionaries sheet offers those not installed yet (`missingDefaults`: by zip name, or by title for one added by hand), one
  by one or all at once. To add one: its zip name and title in `DEFAULT_DICTS`, its addresses in `remote.ts`, its
  description in `panels/dicts.ts`, and its credit in the Credits sheet and the README.
- **Words or not**: a kanji, frequency or pitch dictionary alone finds no words (`DictInfo.words` is false), so the page's
  banner and status chip and the desktop's warning (`whyEmpty`) stay until one with words is loaded.
- **Update**: `POST /api/dicts/update?id=` fetches the dictionary's `indexUrl` (https only), compares revisions part by part
  (`isNewer`: numerically where both parts are numbers) and, if newer, downloads and installs it. An installed copy keeps
  answering until the new one is downloaded. Only on a click: there are no background checks.
- `install(id)` = `add(id)`, deleting the zip if it can't be read (so it doesn't fail again at every start).
- Progress: `#building` holds `{ stage: 'download' | 'build', pct }` per id; every change calls `onChange` → a `dict` event
  with the full list, plus `error` when something failed.
- A dictionary that is downloading or building can't be removed, turned on or off, or re-added: the routes answer **409**.

## The cache

`dict/.cache/<zip name>/`, written by `build.ts` in a worker thread (`buildInWorker`, 4 GB heap: Jitendex's term banks are
about 500 MB of JSON) so lookups and events keep flowing during a build.

| File | What |
| --- | --- |
| `entries.jsonl` | one `CachedEntry` per line (below) |
| `index.json` | `{ term or reading: [offset, length, offset, length, …] }` into `entries.jsonl` |
| `meta.json` | `stamp`, plus the `BuildResult`: title, count, `pitchCount`, revision, attribution, `indexUrl`/`downloadUrl`, `badges` (the tag bank), `tags` (Jitendex's sense tags) |
| `pitch.json` | `{ term: [[reading, [downstep positions]], …] }`, only for a dictionary with pitch rows |
| `freq.txt` | a frequency dictionary's rows, one term a line, sorted by term (JavaScript string order): `term<TAB>[[reading or "", value, its own text if not just the number], …]` |
| `freq.idx` | where each line of `freq.txt` starts, and where the file ends, as 32-bit numbers |
| `kanji.jsonl`, `kanji.json` | a kanji dictionary's characters (`CachedKanji`: on, kun, tags, meanings, stats), and character → `[offset, length]` |
| `media/` | the pictures entries show (Jitendex's are AVIF), served by `GET /api/dicts/media` |

The cache is rebuilt when `meta.json`'s `stamp` (`CACHE_VERSION:mtime:size` of the zip) doesn't match: a new zip, a replaced
one, or a new cache version. A failed build deletes the half-built folder.

### `CachedEntry` (one line of entries.jsonl)

| Field | What |
| --- | --- |
| `t`, `r`, `s` | term, reading, the dictionary's score |
| `g` | gloss lines (absent for a redirect or a structured entry) |
| `p` | word classes (the row's `rules`: `v1`, `v5`, `vs`, `adj-i`…), used by deinflection |
| `to`, `tr` | a redirect: the term (and reading) it stands for |
| `x` | Jitendex's structure: `{ sn: StoredSense[], fm?: DictForms }` |
| `q` | the JMdict sequence number |
| `b` | headword tags (`definitionTags`: "★", "rarely used form"), described from `meta.json` `badges` |
| `k` | `[bank number, row]` of the original row in the zip (Anki reads it back) |
| `d` | drop-downs (`<details>`) of a dictionary without Jitendex's structure |

### `CACHE_VERSION` (currently 11)

**Bump it in `build.ts` whenever the cache format or what a build extracts changes**: every installed dictionary is then
rebuilt once at the next start. History (from 4; earlier versions weren't recorded):

| Version | Change |
| --- | --- |
| 4 | word classes (`p`) |
| 5 | misc, field and dialect tags |
| 6 | redirects (`to`/`tr`); JMdict `uk` as a tag kind of its own |
| 7 | Jitendex's structure (`x`), headword tags (`b`), index.json details and the tag bank in `meta.json`, `media/` |
| 8 | original row positions (`k`) |
| 9 | pitch accent banks (`pitch.json`) |
| 10 | drop-downs (`d`) |
| 11 | frequency rows (`freq.txt`, `freq.idx`), kanji dictionaries (`kanji.jsonl`, `kanji.json`) |

## Jitendex's structure (`jitendex.ts`)

Jitendex marks every part of its structured content with `data-sc-content`: `sense-group` > tag spans and `sense` > tag
spans, `glossary`, `extra-info` > `example-sentence` | `xref` | `antonym` | `info-gloss` | `sense-note` | `lang-source` |
`graphic`; then `forms` and `attribution`. `parseStructured` walks those names (not the HTML) into `StoredSense`s and
`DictForms`, so both popups can draw the entry their own way. Content without that structure returns null and `build.ts`
flattens it to text lines instead, lifting `<details>` into drop-downs (`d`, shown closed in both popups: Bunpro uses them).

- **Tags** are stored as short codes (`"p:n"`, `"m:col"`, `"u:uk"`) with their text kept once per dictionary in `meta.json`
  (`tags`); `resolveSenses` turns them back into `DictTag { kind, label, title }` at lookup. Kinds: `pos`, `misc`, `field`,
  `dialect`, and `kana` (JMdict `uk`). The tag prefixes and text helpers are shared in `src/shared/tags.ts`.
- **Plain glosses**: every entry also gets `glosses` (`plainGlosses`: `[tags] gloss; gloss`), used by the lookup history,
  Anki's fallback and anything that doesn't draw structure.
- **`trimForDisplay`** removes what Settings > Dictionary popup turns off (examples, forms, furigana, pitch) from a lookup's
  answer; a `dict-settings` event tells the page to drop its cached lookups.

## Frequency dictionaries

`term_meta` rows `[term, "freq", value]` or `[term, "freq", { reading, frequency: value }]`, where a value is a number, a
string (its number counts: "12k" is 12) or `{ value, displayValue }`. `index.json` `frequencyMode` says whether values are
ranks (1 is the most frequent; the default) or counts (`occurrence-based`: higher is more frequent). Jiten is 58 MB of JSON
with two ranks for most words, the second for the word written in kana ("2571㋕").

- **Kept on disk**: only `freq.idx` is read into memory (4 bytes a term, about 3 MB for Jiten); each lookup binary searches
  `freq.txt`, reading one line per step.
- **Matching** (`#freqOf`): the rows of the entry's spelling for its reading, plus rows that name no reading. An entry without
  a reading (研究社) takes the rows when they all share one reading, else only those that name none. Each entry gets `freq`, a
  `DictFreq` per frequency dictionary that has it.
- **Order** (`#byFrequency`, Yomitan's): once the longest match is chosen, fewer inflections undone first, then the more
  frequent word by the **first** frequency dictionary in your order (its lowest rank, or highest count), then as found
  (dictionary order, then score). Words it doesn't have go after those it has. Applied before the popups' `entries` cap.
- **Anki**: `Dictionary.frequencies(term, reading)` gives the same for a card ([anki.md](anki.md)).

## Kanji dictionaries

`kanji_bank_N.json` rows `[character, onyomi, kunyomi, tags, meanings, stats]` (KANJIDIC). `Dictionary.kanji(c)` gives a
`KanjiEntry` per loaded kanji dictionary that has the character: its tags and numbers named from the tag bank, the numbers
grouped by the tag's category as Yomitan does (`misc` statistics, `class` classifications, `code` codepoints, `index`
dictionary indices; stroke count, grade, JLPT and frequency first). `lookup` falls back to it when no word starts at the text
but its first character is a kanji (`length` 1, `kanji`). The kanji's own `kanji_meta` frequencies are not read.

## Lookups

`Dictionary.lookup(text)` (from `GET /api/lookup?q=` and the helper's `lookup`): the text from the hovered character on.

1. For each prefix length from 12 characters down to 1:
2. Entries spelled exactly like the prefix (`#collect(key, 0)`), at most 6 per dictionary.
3. Then `deinflect(key)` candidates (plus the key itself as a する verb when it ends in する), each kept only if an entry
   with that exact spelling has a matching word class (`ruleMask(e.p) & cand.mask`). `#suruNoun` also tries the noun of a
   する verb (勉強しました → 勉強), not for all-hiragana nouns. Up to 10 per dictionary in all.
4. The first prefix that finds anything wins: `{ matched, length, entries }`.

- **Order**: by frequency when a frequency dictionary is loaded ([above](#frequency-dictionaries)); otherwise, and among
  words it ranks alike, dictionary order (the panel's), then the dictionary's own score (scores of different dictionaries can't be
  compared). Caps count **per dictionary**, so the first dictionary can't crowd out the others. Duplicates (same term,
  reading and glosses) are dropped, and so is an entry without a reading that repeats one of the same dictionary and
  spelling with a reading word for word (`dropReadinglessCopies`: 研究社 GG5 has about 125,000 such rows, which showed a word
  twice and put it on a card twice).
- **Redirects**: a row with `to` is replaced by the entries it points to (matching `tr` when given), each carrying
  `via: { form, tags }`, which the popups show as "from 惡どい · old kanji form". The form itself never shows as an entry.
- **`lookupExact(term, reading?)`**: a cross-reference's target (`?exact=1&r=`): entries spelled like it, else read like it,
  narrowed to the reading when any have it.
- **`toEntry`** turns a cache line into a `DictEntry`: senses resolved, badges described, `furigana`
  (`src/shared/furigana.ts`, Yomitan's `distributeFurigana`; shared with Anki), `pitch` from every loaded pitch dictionary
  (matched by term and reading; a pitch dictionary without readings uses the spelling's only one), `src` refs for Anki.

### Deinflection (`deinflect.ts`)

Yomitan's approach: each rule rewrites the end of the string and carries word-class masks, `in` (what the current string
must be) and `out` (what it becomes). The search starts with every class allowed and follows chains up to 6 steps
(食べさせられなかった → 食べる), recording the reasons the popups show ("past", "polite", "causative passive"…), outermost
first; a rule with an empty reason isn't worth naming.
Candidates are only suggestions: the lookup keeps one only when a real entry has a matching class, which rejects nonsense.
`vz` (ずる verbs) conjugate like する.

### Merging (`merge.ts`, native popup only)

`mergeByHeadword` joins entries with the same headword and reading from several dictionaries into one entry with
`sections` (one per dictionary), Yomitan's "group by term". Two Jitendex entries with the same spelling and reading but a
different `seq` stay apart, each with its own forms table. The page's popup lists entries unmerged.

## Order, on and off

`config.json` `dicts: [{ id, enabled }]`, first shown first; a zip not listed is on and comes last.

- `Dictionary` keeps one ordered list, `#installed: { id, enabled, info, source }[]`, and derives the loaded sources from it.
- **Off means not loaded**: its index is freed, and at startup only its `meta.json` is read for the panel.
- `arrange(prefs)` (`POST /api/dicts/order`) applies the order and switches: turning one off unloads it; turning one on
  loads it like a build (progress in `building`). A dictionary that fails to load stays listed, off.
- `loadDir(prefs)` at startup loads the zips one after another, in order.

## Memory

Only the `index.json` map stays in memory (plus `meta.json` and `pitch.json`); entries are read from `entries.jsonl` by
offset at each lookup. The index is kept as the object `JSON.parse` makes of `index.json` (read with `Object.hasOwn`), not
copied into a `Map`: that copy held a second full index at the peak. Measured (process memory over a bare Node, after GC):
KANJIDIC and Jiten's frequency list add about 3 MB together; Jitendex adds about 90 MB idle and 160 MB at the peak while it loads (with the `Map`: about 165 and 275 MB), and loads in
about 1.4 s rather than 3.4 s with four dictionaries. A lower-memory on-disk index is on the plan.

## Testing

Unit tests build small Yomitan zips in memory (`tests/helpers/`); a running server is checked with a hand-made zip
([development.md](development.md#dictionaries)).
