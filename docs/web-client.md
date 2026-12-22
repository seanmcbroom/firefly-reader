# The page (web client)

`src/web/`, compiled by `tsc -p src/web` into native ES modules in `dist/` (no bundler), loaded by `static/index.html`. No
framework: modules build their DOM with template strings and `document.createElement`, and the page's HTML structure is
`static/index.html`.

## main.ts: building and wiring

`main.ts` only builds the controllers, connects them, and connects the page to the server:

- It constructs every controller once, passing each the elements and collaborators it needs (`Reader`, `Sources`, the
  popup, the panels…).
- `status.onStatus`: what follows the server's status. Lookups need a loaded dictionary (`popup.enabled`), the **+** needs
  Anki configured, and the Dictionaries panel and its "no dictionary" prompt.
- **Server events**: one `EventSource('/api/events')`, one `switch` over `ServerEvent` with a `never` default, so adding an
  event type to `api.ts` is a type error here until it is handled.
- **Hotkeys**: `PageHotkeys` (`app/hotkeys.ts`) gets the actions as a record, the hold handler, Esc, and whether Desktop mode
  is on.
- The few buttons that belong to no controller (fullscreen, clear region, clear lines).

A new feature gets its own module in the right folder and a few lines of wiring here, not logic.

## Folders

| Folder | What |
| --- | --- |
| `app/` | page-level controllers: `reader.ts` (read the region, auto-read), `sources.ts` (the source picker: Desktop or a capture card), `status.ts` (the status chips; `refresh()` asks `/api/status`), `tabs.ts` (Lines and Lookups), `theme.ts` (the theme button), `window.ts` (the app window's caption buttons), `hotkeys.ts` |
| `capture/` | `capture.ts` (the `<video>` source, frame grabs, `jpegBase64`), `region.ts` (the text region drawn on a canvas, one per source), `auto-ocr.ts` (reads when the region's text has changed and settled, on video frames only), `video-text.ts` (the invisible hoverable copy of the text over the video) |
| `text/` | `jp-block.ts` (hoverable text: one `<span>` per character), `popup.ts` (the dictionary popup and its nested levels; an entry's HTML is `src/shared/entry.ts` and `pitch.ts`, shared with Anki cards), `entry-view.ts` (what the popup and the word page share: remembered lookups, drawing entries or a kanji view with its back row, clicks), `anki.ts` (an entry's add-to-Anki button: its states and calls, for both) |
| `panes/` | the side pane: `lines.ts` (Lines), `lookups.ts` (Lookups: the history, kept current by `lookup` events; one word is selected), `word.ts` (Desktop mode's word page: the selected word in full) |
| `panels/` | the sheets: `dicts.ts` (Dictionaries), `keys.ts` (Hotkeys), `about.ts` (Credits), `settings/` (one module per section), `sheets.ts` |
| `lib/` | `util.ts` (`$`, `api`, `store`, `flash`/`flashError`, `closestTo` for delegated clicks, `setChip`/`setNote`, `placeholder`), `tip.ts` (the `?` tooltips) |

The shared helpers `escapeHtml`/`rubyHtml` (`src/shared/html.ts`), tag parsing (`src/shared/tags.ts`) and furigana
(`src/shared/furigana.ts`) come from `src/shared/`.

## The two layouts

- **Capture card**: the video (`#stage`) with its dock on the left, the side pane (Lines | Lookups) on the right.
- **Desktop mode** (`body.desktop-mode`, set by `Sources`): there is no video, so the stage is a slim strip saying how to read,
  with the source picker at its right end, across the top, drawn in the theme's paper and ink (not the stage's dark surface). Below it, an open notebook: the Lookups list on the left page, and on the
  right the word page (`#word`, `panes/word.ts`), the selected word in full, drawn as the popup draws it (`text/entry-view.ts`),
  with its **+** for Anki (a card without a sentence or picture: the word was read on the desktop). The newest lookup is
  selected until you click another word; a new lookup selects itself. Its entries come from `GET /api/lookup?exact=1`, and
  only in Desktop mode. The search box in the list's heading (`#word-search`) looks up what you type instead
  (`GET /api/lookup?q=`, as hovering does: the longest word at its start, inflections undone; not counted in the history);
  emptying it, or clicking a word in the list, goes back to the selected word. With a kanji dictionary loaded, a headword's
  kanji open its kanji view (`GET /api/kanji`, drawn by `kanjiHtml`) with a back row to the word, as the popup does, and a
  search for a kanji that starts no word shows its kanji view. CSS dissolves `#left` (`display: contents`) so the strip and the word page sit in `#layout`'s grid
  beside `#right`.

## Talking to the server

`api<T>(url, { method?, json?, body? })` in `lib/util.ts` is the one request helper: GET by default, POST when there is a
body, the JSON header for `json`, and it **throws** an `Error` with the server's message for `{ error }` answers or an
unreachable server. Type `T` and the `json` body with the types from `src/shared/api.ts`. Don't call `fetch` directly.

## Sheets

Dictionaries, Settings, Hotkeys and Credits are sheets (`.sheet`). `registerSheet(panel, opener, { onOpen, onClose })`
(`panels/sheets.ts`) wires the opener's click; one sheet is open at a time; a press outside a sheet and its button, or Esc,
closes them. `onOpen` usually reloads what the sheet shows, so it is current even if another window changed it.

## Settings

`panels/settings/index.ts` builds one section per heading: `ocr.ts` (Text reader), `hold.ts` (Hold to read), `popup.ts`
(Dictionary popup), `anki.ts`, `startup.ts`. Each has `refresh()` (load from the server)
and takes the events it concerns through `SettingsPanel.apply`. `section.ts` has the shared `load(url, render)` (a failure
leaves what is shown) and `save(url, json, render, failed?)` (flashes the server's reason on failure).

The popup section's controls carry `data-setting="<DictSettings key>"`; one listener saves whichever changed.

### Conventions for settings rows

- One `.row` per control, with a short label and short option text.
- A longer explanation goes in a `?` mark: `<button type="button" class="tip" data-tip="…">`.
- A section's state is the **chip** in its heading (`setChip`: `ok`, `wait`, `bad`, or neutral); its `.note` line (`setNote`) shows only when
  something needs doing.
- Colours and radii only from the design tokens ([look-and-feel.md](look-and-feel.md)).

## Hotkeys in the page

`app/hotkeys.ts`, while the window has the focus:

- In capture-card mode the page handles read (Alt+Q), hold to read (Alt+E), region (Alt+R) and auto-read (Alt+A). In
  Desktop mode read and auto-read are left alone (`HELPER_ACTIONS`): the helper owns hold globally, and there is no video
  to read. Hold to read still opens nested lookups in the page's own popup when the page gets
  the key.
- The desktop hold key (Shift or Ctrl held alone) is a hold key in the page too, ended by any other key.
- A mouse side button can be any of them; it never goes back or forward in the page. In Desktop mode the page leaves it to the
  helper, which sees it too. A controller button (hold to read only) works only through the helper: a page would have to poll.
- Esc closes the popups and the sheets.
- The Hotkeys sheet (`panels/keys.ts`) rebinds them (the helper reports controller buttons to it: `POST /api/overlay/listen`,
  `pad-button`), sets the desktop key under hold to read, and keeps every keycap on the
  page (`kbd[data-key]`, `kbd[data-desktop-key]`) showing the current keys.

## The app window

When the page runs inside the launcher's WebView2 window, `window.chrome.webview` exists and `html.own-window` is set: the app
bar becomes the window's drag region (CSS `app-region: drag`) and shows `#caption` (minimize, maximize, close), which post
messages to the window ([packaging.md](packaging.md#the-app-window-nativelauncherappwindowcs)). In a plain Edge window they stay hidden.
`yieldFocus()` (`app/window.ts`, given to the popup as `popup.yieldFocus`) posts `yield-focus` before a card is opened in
Anki, so Anki's browser can come in front of the window; elsewhere it does nothing.

## Before first paint

An inline script in `index.html` applies the saved theme from `localStorage` before the stylesheet paints, so a dark theme
never flashes white. The page's favicon is `/icon.ico?v=N` and the app bar's mark `/mark.svg?v=N` (bump `N` in both when
the icon changes).
