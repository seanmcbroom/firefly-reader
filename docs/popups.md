# The dictionary popups

There are two popups with the same job and the same look:

- **The page's popup** (`src/web/text/popup.ts`, `src/shared/entry.ts`, `pitch.ts`, styled in `static/style.css`) over
  text in the page: the Lines tab and the hoverable copy over the capture card's video. Anki cards' `{glossary}` is drawn by
  the same `entry.ts` ([anki.md](anki.md#the-popups-glossary-popupglossary)).
- **The native popup** (`native/overlay/PopupWindow*.cs`, `PopupStack.cs`) in Desktop mode, drawn with GDI+ into a
  per-pixel-alpha window over any program.

**Keep them in step.** Anything visible in both changes in both: `entry.ts` ↔ `PopupWindow.Senses.cs`, `pitch.ts` ↔
`PopupWindow.Pitch.cs`, `kanji.ts` ↔ `PopupWindow.Kanji.cs`, the CSS tokens ↔ `Theme.cs` ([look-and-feel.md](look-and-feel.md)). Each file's header names its
twin.

## What gets drawn

Both get `DictEntry`s from the same lookup (`popupEntries`, [dictionary.md](dictionary.md#lookups)), trimmed to Settings >
Dictionary popup and capped at `entries`. The native popup asks for them merged by headword (one entry with a section per
dictionary); the page lists them unmerged.

An entry, top to bottom:

- **Headword**: the term with furigana (a reading over each kanji run when `furigana` is on, else one reading over the
  word), the pitch accent line (morae, a line over the high ones and a tick at the drop), the dictionary's name, and
  when Anki is configured the Anki button: **+** adds the card; once the word is in the deck, a green arrow opens its card
  in Anki ([anki.md](anki.md#opening-a-card)).
- **Reasons** ("past ← polite") when the text was deinflected, and "from <form> · <tags>" when reached through a redirect.
- **Badges**: the headword's tags (★ common, priority form, rarely used form…), then a **frequency tag** per frequency
  dictionary that has the word, as Yomitan draws one: the dictionary's name on green (`--tag-freq`, `Palette.TagFreq`),
  then every value it gives (`189, 13884㋕`). Settings > Dictionary popup > Frequency hides them; the order stays.
- **Kanji links**: with a kanji dictionary loaded (`kanjiLinks`), each kanji of the headword has a dotted underline; a click
  shows its kanji view in the same popup, with a back row, like a cross-reference.
- **Jitendex entries** (`senses`): group chips (part of speech), numbered senses (① … ⑳, then (21)) with their own chips
  (misc, field, dialect, kana), then boxes for explanations, notes, origin, cross-references (See also, Antonym: clickable),
  example sentences (the keyword marked; furigana on the page only) and pictures (page only: GDI+ can't decode AVIF); then the
  forms table (spellings × readings with their marks) and, on the page only, a link to the JMdict entry.
- **Other dictionaries**: numbered plain glosses (tags in square brackets become chips), and drop-downs (`blocks`) as
  closed rows that open on click.
- **Merged entries** (native): one section per dictionary, separated by a band.

Tag chips use Jitendex's own colours in every theme (`--tag-*`/`--on-tag`, `Palette.Tag*`).

## The kanji view

A character from each kanji dictionary (`KanjiEntry`; page `src/shared/kanji.ts`, native `PopupWindow.Kanji.cs`), Yomitan's
sections stacked to suit the popup's width: the character (64 px) with its tags, then Meaning, Readings (on, then kun),
Statistics, Classifications, Codepoints and Dictionary indices, each a small-capitals heading over a hairline, the numbers in
two columns of name and value. It opens from a headword's kanji, or by itself when the hovered text starts no word but a kanji
dictionary has its first character (Yomitan's kanji fallback); that is not counted as a lookup, and it has no Anki button.

## Placement

Both decide the same way (page `Layer.place`/`fit`, native `ShowEntries`):

- **Below the word** whenever a useful amount fits there (~200 px, scaled with the text size), so the line being read stays
  in view and the popup doesn't jump while you scan along a line. **Above** only when there is less room below and more
  above.
- Capped to the room on its side; past that it scrolls. **It never covers the word.**
- Left-aligned with the word, kept inside the window (page) or the screen (native).

## Size

Settings > Dictionary popup (`config.json` `dictionary`): `textSize` scales **the whole popup**, `width` is 0.8×/1×/1.3× of
the normal width (page 370/460/600 px before scaling), `maxHeight` is a percentage of the window or screen.

- Page: the content sits in `.pz` with `zoom: var(--popup-size)`, while the popup box itself is not zoomed, so placement
  measures plain page pixels. `--popup-w` and `--popup-maxh` set its width and height.
- Native: `u = Gfx.Ui() × size` (DPI scale times the text size); **every length in `PopupWindow*.cs` goes through `u`**.
  A new style takes effect from the next lookup.

## Pinned, dismissed, counted

- A popup stays up until a click outside it or Esc (page), or a click outside, the next lookup or a new press of the hold key
  (native). Releasing the hold key leaves it up, so its buttons are reachable.
- A popup up for 700 ms counts as a lookup once per headword (the same word within 3 s is ignored by the server).
- A click on a cross-reference shows that word in the same popup with a "← word" back row. Such entries aren't counted, and
  their cards get no sentence or screenshot.

## Nested lookups

While the hold key is down, pointing at Japanese **inside a popup** looks up the word starting there and opens a popup for it
above that one; the word is marked with the highlighter in the popup below.

- The query is up to 16 characters of the same line or paragraph, starting at the character under the mouse. Never
  scanned: the headword and its reading (the popup already shows that word), furigana, pitch morae and the forms table's
  stamps. They can still be selected and copied.
- Another word in popup N replaces everything above N. A click inside popup N closes the popups above it; a click outside all
  of them closes all.
- Each level has its own entries, back row and Anki buttons. A card from a nested popup takes the popup's text around the
  word as its sentence (cut at 。！？!?) and has no screenshot.
- Nested lookups count in the history like any other.

**Page**: a stack of `Layer`s: `#popup` plus `.popup` boxes made on demand, z-index from 10 up. The character comes from
`caretPositionFromPoint`, skipping `NOT_SCANNED` (`.term` is the headword); the mark is a CSS Custom Highlight
(`::highlight(popup-word)`). In capture-card mode the page
handles the hold key itself; in Desktop mode the helper holds it globally, and the page gets it only through the desktop key
in its own window.

**Native**: `PopupStack` owns the `PopupWindow`s (level 0 at the bottom, made on demand and reused) and the click-off;
`Program.Lookup.cs` keeps each level's state (`Level`). Text is hit-tested on the runs `Txt()` recorded while painting
(`PopupWindow.Select.cs`); the headword's are recorded with `NoScan` (set by `drawingHeadword` while it is drawn). `LayeredForm.Present` sets `HWND_TOPMOST` on every redraw, so each popup's `Below` keeps it under
the one opened from it.

## Text selection (native)

The native popup is painted, so there is no text to select. Every string goes through `Txt()`, which records the text and
where it sits. Dragging picks a caret at each end; the span between is highlighted and **copied on release** (the window
never takes focus, so Ctrl+C can't reach it). Chips, sense numbers, pitch morae and stamps use plain `DrawString` so they
aren't copied. The page's popup is ordinary HTML.

## The native popup's drawing

- `PopupWindow.cs`: layout, the headword, plain glosses, merged sections, toasts, the Anki button's states, scrolling
  (wheel, a thin scrollbar).
- `PopupWindow.Senses.cs`: Jitendex's parts. `Flow()` lays out a paragraph of mixed pieces (text in one style, chips,
  highlighted keywords, links) and draws each piece's part of a line as one string.
- `PopupWindow.Pitch.cs`: furigana runs and the pitch line.
- Fonts: Noto Serif JP from `static/fonts/NotoSerifJP-Regular.ttf`/`-Bold.ttf` loaded privately (GDI+ can't read woff2),
  falling back to Yu Mincho and Segoe UI.
- Text: ClearType (`Gfx.TextHint()`) whenever Windows uses it, greyscale otherwise; GDI+'s greyscale text reads thin on
  1080p/1440p screens. GDI+ ClearType has strong colour fringes, so `Gfx.TextCanvas` paints the card (and the toast) twice,
  greyscale then ClearType, and keeps ClearType's weight but only `ClearTypeColour` (25%) of its colour; this roughly
  doubles a redraw (hover, scroll). Only on the opaque card and toast: ClearType over transparent pixels leaves fringes,
  so the hover layer (`TextLayer.cs`) keeps greyscale.
- Not drawn natively: furigana on example sentences, pictures, the JMdict link.

`FIREFLY_DEBUG_MAXH=<px>` forces a short popup so scrolling can be tried.

## Checking a change

- Page: headless Edge screenshots of a popup in each theme ([development.md](development.md#the-page)).
- Native: the popup-only harness renders `PaintContent` to PNGs for sample entries in each theme, to compare before and after
  ([development.md](development.md#the-native-popup-alone)).
