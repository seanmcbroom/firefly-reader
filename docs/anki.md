# Anki cards

`src/server/anki/`: `anki.ts` (the AnkiConnect client: checking, adding, opening), `templates.ts` (what each field token
becomes), `glossary.ts` (the Yomitan glossary), `backfill.ts`, `routes.ts`. Firefly adds looked-up words to Anki through the [AnkiConnect](https://foosoft.net/projects/anki-connect/)
add-on (API version 6, `http://127.0.0.1:8765` by default), with Node's built-in `fetch`, the way Yomitan does, with the
same field markers. Nothing runs until a popup opens (the duplicate check) or its Anki button is clicked; every call to
AnkiConnect times out after 8 s.

## Settings (`config.json` `anki`)

Settings > Anki: the deck, the note type, a **template per field**, the tags, and whether duplicates are allowed
([config.md](config.md#anki)). The card settings show only while AnkiConnect answers (a note type's fields can't be listed
otherwise, and saving would clear them). Anki counts as configured once a deck, a note type and at least one template are
set; only then do the popups show **+** (the page learns it from `/api/status` and `anki` events, the helper from
`ankiConfig`).

## Adding a card

1. A popup opens: it asks which of its words can be added (`POST /api/anki/check`, the helper's `ankiCheck` →
   AnkiConnect `canAddNotes` with the deck as duplicate scope). Words already in the deck show the open arrow (below).
2. **+** sends `AnkiCardRequest`: the entry as the popup has it (senses, sections, forms, where its rows are), the
   sentence it was read in with where the word is (`start`, `len`), and a screenshot (base64 JPEG):
   - Page: the sentence is the text around the word in its block, cut after the nearest 。！？!? before it and at the first
     one after (stacked OCR lines count as one block). The screenshot is the frame that was read, only for a word on the
     text over the video (not for older lines in the Lines pane).
   - Helper: the same cut over the OCR'd text (`Sentence.Cut`); the screenshot is the screen captured when the key was
     pressed.
   - From a nested popup: the popup's text around the word, and no screenshot. From a cross-reference: neither.
3. `Anki.add` fills each field's template, stores the pictures first (`storeMediaFile`: `{glossary-yomitan}`'s, and the
   screenshot only if a field uses `{screenshot}`), then `addNote`. Errors answer 502 with AnkiConnect's message. The
   answer is the new note's id (`AnkiAddResponse`, the helper's `ankiResult`), and the **+** becomes the open arrow.

## Opening a card

Once a word is in the deck (just added, or found by the check), its button is a green arrow (↗) that shows the card in
Anki's browser: `POST /api/anki/open` (`AnkiOpenRequest`), the helper's `ankiOpen`. `Anki.open`:

1. The note added from this popup, by its id (`findNotes nid:<id>`), if it still exists.
2. Else the word's notes as Anki's duplicate check sees them (added earlier, or from another popup): the first field of the
   card note type rendered for the word, searched with Anki's own `"dupe:<note type id>,<text>"` (`modelFieldNames`,
   `modelNamesAndIds`, `findNotes`) and `deck:"<deck>"`. `dupe:` compares the field without its HTML, as the check does;
   only `"` and `\` are escaped in it (it has no wildcards).
3. `guiBrowse nid:<ids>` opens the browser on them (several when duplicates are allowed). None found: an error ("No card for
   … in …") and the browser isn't opened. The button stays an arrow, with the message under the headword.

Windows lets only the program in front bring another window forward, so the click first allows it: the helper calls
`AllowSetForegroundWindow` (it got the click), and the page posts `yield-focus` to the app window, which does the same
([packaging.md](packaging.md)). In Edge or another browser nothing does, and Anki's browser may only flash in the taskbar.

## Templates and tokens

A template is text with `{tokens}`, Yomitan's names. **A token is worked out only if a template uses it** (`renderTemplate`
caches each), so `canAdd` and a card without `{glossary-yomitan}` never read a zip. An unknown token is left as typed, so a
typo shows on the card.

| Token | Value |
| --- | --- |
| `{expression}` | the headword |
| `{reading}` | its reading |
| `{furigana}` | the headword with `<ruby>` over each kanji run (`src/shared/furigana.ts`) |
| `{furigana-plain}` | Anki's plain furigana: `食[た]べる`, `お 勧[すす]め` |
| `{kanji}` | the kanji spelling (the headword, or the first kanji spelling in its forms) |
| `{glossary}` | the entry as the popup draws it, following its settings (below) |
| `{glossary-brief}` | the same without the dictionary's name |
| `{glossary-first}` | only the first dictionary's part (of an entry merged from several) |
| `{glossary-yomitan}` | the dictionary's own formatting, as Yomitan writes it (below) |
| `{sentence}` | the sentence with the word in `<b>` |
| `{sentence-plain}` | the sentence without markup |
| `{screenshot}` | `<img>` of the screenshot (`firefly_<random>.jpg` in Anki's media) |
| `{dictionary}` | the dictionary's name (names, for a merged entry) |
| `{frequency-harmonic-rank}` | Yomitan's one number to sort cards by: the harmonic mean of each rank-based frequency dictionary's best rank for the word, rounded down; empty when none ranks it (Yomitan writes 9999999) |
| `{frequencies}` | every frequency value, as `Jiten: 189, Jiten: 13884㋕` |

Both read the frequency dictionaries at add time (`Dictionary.frequencies`), not the popup's entry, so they are filled even
with Settings > Dictionary popup's Frequency off, and by a backfill.

Everything is HTML-escaped.

## The popup's glossary (`popupGlossary`)

`{glossary}`, `{glossary-brief}` and `{glossary-first}` draw the card's entry with the page popup's renderer
(`src/shared/entry.ts`, `card: true`), so a card looks like the popup:

- It follows Settings > Dictionary popup (`config.dictionary`): example sentences and forms only when the popup shows them
  (`trimForDisplay`, applied again to the entry the card was sent). Like the popup, a sense's glosses are joined with `; `
  and each sense starts its own numbered line.
- Each dictionary's part under its name (`<div class="dict">`), not for `-brief`.
- For a card, cross-references are plain words (no buttons) and pictures are left out (their URLs are Firefly's).
- Wrapped in `<div class="firefly-entry">` with `static/card.css` inlined as a `<style>` (read once, comments dropped):
  the popup's entry rules with the Light theme's colours, and the Dark theme's under Anki's `.nightMode`. Made to read at a
  glance: a size up from the popup, glosses in full ink, each dictionary opening with the native popup's band (a tinted
  strip with an ink bar and its name, `--band` = `Palette.Band`), at most 30em wide and centred. The style is stored in
  each card, so cards made before a change keep their look until a backfill rebuilds them.
- Nothing to show (no glosses, senses or blocks): empty, so the backfill skips the note.

## The Yomitan glossary (`glossary.ts`)

`{glossary-yomitan}` re-renders the entry's **original rows** from the dictionary zip, not the popup's version:

- The cache keeps only where each row is (`k`: bank and row number; `DictEntry.src` carries them as opaque refs).
  `Dictionary.originals(refs, term)` (`original.ts`) opens the zip, inflates the one term bank, parses the one row.
- Rows are rendered as Yomitan's Anki output: `<div class="yomitan-glossary"><ol><li data-dictionary="…">`, structured
  content with `data` → `data-sc-*`, style objects inline, tables and pictures wrapped and styled the way Yomitan inlines its
  own classes, internal links as `#`.
- The dictionary's `styles.css` is added once per dictionary, every selector scoped under
  `.yomitan-glossary [data-dictionary="<title>"]` (inside `@media` and `@supports` too).
- Pictures are stored as `yomitan_dictionary_media_<sha1 of the bytes>.<ext>`, Yomitan's own names, so a picture Yomitan
  already stored is reused rather than duplicated.
- When the rows can't be read back (the zip was removed, an old ref), it falls back to the plain numbered glosses, tags in
  italics, wrapped the same way.

## Glossary backfill

Settings > Anki can rebuild the glossary fields of cards made earlier (with an older dictionary, or by another tool):
`POST /api/anki/backfill/preview`, then `POST /api/anki/backfill`.

- **Only notes of the card note type that carry every card tag** are looked at (`findNotes` with `note:` and `tag:`, checked
  again before writing). No tags set means nothing runs.
- Notes are matched by the fields whose template is exactly `{expression}` and `{reading}`: the word must be in a loaded
  dictionary (`lookupExact`) with that reading.
- An expression in kana only that no entry is spelled as (`たくさん`, `かける`) is matched **reading to reading**
  (`#headword`): the word read that way in the first dictionary, in your order, that has one (`沢山`). Its spellings
  (`相変わらず`, `相変らず`) share the dictionary's sequence number (`seq`) and count as one word. When several words are read
  alike, a field set to exactly `{kanji}` chooses (`掛ける`, not `欠ける`); without one the note is left alone as ambiguous.
- The preview counts notes, matched, not found, reading mismatch, ambiguous, unreadable, and says why nothing can run (no
  note type, no tag, no glossary field, no expression or reading field).
- A run replaces **every** field whose template uses a `{glossary…}` token, and nothing else: `{glossary}` comes out in the
  popup's look with today's popup settings, every dictionary that has the word in its own section, merged as the native
  popup merges them (`mergeByHeadword`). A note whose new glossary would be empty is **skipped, never blanked**.
- The page shows the counts and a data-loss warning before it starts. Progress arrives as `anki-backfill` events every 5
  notes and at the end. One run at a time (409).

## Testing

Anki can't be assumed: the unit tests and a running scratch server both talk to a fake AnkiConnect
([development.md](development.md#anki)). The backfill has only ever been tested this way.
