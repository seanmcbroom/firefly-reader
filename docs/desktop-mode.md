# Desktop mode: the overlay helper

Desktop mode reads Japanese anywhere on the Windows desktop, in games first. A web page can't register global hotkeys,
capture the screen or draw over other programs, so a small native helper does: `native/overlay/` (C# 5), compiled into
`bin/overlay.exe`. The server side is `src/server/overlay/`.

## Starting and stopping

- The page starts in Desktop mode and calls `POST /api/overlay {enabled:true}`; choosing a capture card sends
  `{enabled:false}`. A server started by the tray launcher (`--managed`) also starts the helper at launch, since there may be
  no window to ask for it.
- `Overlay.start()` calls `ensureOverlay(root)` (`compile.ts`): in a checkout, if any `native/overlay/*.cs` or
  `Overlay.manifest` is newer than `bin/overlay.exe` (gitignored), it is recompiled with Windows' own
  `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe` (`/target:winexe`, references `System.Windows.Forms`,
  `System.Drawing`, `System.Web.Extensions`). The packaged app ships the exe prebuilt, without the sources. A missing exe is
  a readable error, not a crash.
- It runs through `spawnJsonLines` ([server.md](server.md#files-and-child-processes)). Right after starting, the server sends
  every setting (`update(...SETTINGS)`); later, each route that changes one sends just that one (`overlay.update('theme')`).
- `stop()` closes the helper's stdin (it exits when stdin closes) and kills it 500 ms later if it hasn't.
- Only one helper can hold the global hotkeys: a second Firefly (or a test server) that starts one gets "could not register
  hotkey … (already in use?)" in its log.

## The protocol

One JSON object per line. The helper side is documented at the top of `Program.cs`; the server side is `overlay.ts`
(`#handlers` for what the helper sends, `#setting` for the settings).

### Helper → server

| Message | Meaning | Server's answer |
| --- | --- | --- |
| `{type:"ocr", seq, frames:[{raw, x, y, w, h, keep?}]}` | the hold key went down: one or two frames, each `raw` a temp file of `w×h` gray bytes at `x`,`y` in the area read; `keep` (`rows`/`columns`) keeps only those lines of it | `boxes` with the same `seq`, or a `toast` on failure |
| `{type:"ocrCancel", seq}` | the key was released before that read's boxes came back | aborts the read (MeikiOCR stops between batches) |
| `{type:"lookup", id, q}` | the text from the hovered character on | `lookupResult` |
| `{type:"lookup", id, q, exact:true, reading}` | a cross-reference was clicked | `lookupResult` |
| `{type:"lookup", id, q, kanji:true}` | a headword's kanji was clicked (`q` is the character) | `lookupResult` with `kanji` |
| `{type:"seen", term, reading, gloss}` | a popup stayed up 700 ms | counts the lookup (`lookup` event to the page) |
| `{type:"ankiCheck", id, items:[{term, reading}]}` | a popup opened with **+** buttons | `ankiChecked` |
| `{type:"anki", id, card}` | **+** clicked: `card` is an `AnkiCardRequest` (the whole entry as the popup has it) | `ankiResult` with the new `noteId` |
| `{type:"ankiOpen", id, term, reading, noteId}` | the arrow clicked: show the card in Anki's browser (`noteId`: the note added from this popup, 0 when none) | `ankiResult` |
| `{type:"padButton", button}` | a controller button (`Pad3`) was pressed while listening (`listen`) | a `pad-button` event to the page |
| `{type:"log", msg}` | a line for the server's log | logged as `[overlay]` |

### Server → helper

| Message | Meaning |
| --- | --- |
| `{type:"boxes", seq, lines:[{chars:[{c,x,y,w,h}], vertical?}]}` | the characters read, in pixels of the area that was read, in reading order (`vertical: true`: a column, its characters top to bottom); dropped if `seq` isn't the latest read |
| `{type:"lookupResult", id, length, entries, kanji?, kanjiLinks?}` | entries (merged by headword: `sections`), trimmed to the popup settings; dropped if `id` isn't the latest lookup. `kanji` (entries empty): a kanji view, for a kanji click or when no word matched; `kanjiLinks`: a kanji dictionary is loaded |
| `{type:"toast", msg}` | a short message by the cursor |
| `{type:"ankiChecked", id, canAdd:[bool]}` | which words are already in Anki (their **+** becomes the open arrow) |
| `{type:"ankiResult", id, ok, noteId?, error?}` | the card was added (`noteId`) or opened, or why not |
| `{type:"hotkeys", hotkeys}` | the helper uses `hold`: a key combo, `Mouse4`, `Mouse5` or `Pad<n>` |
| `{type:"listen", on}` | the Hotkeys sheet waits for a new hold key: send controller buttons as `padButton`, and don't read with a button meanwhile |
| `{type:"theme", mode}` | `auto` follows Windows' app mode (Light or Dark) |
| `{type:"freeCursor", mode}` | `auto`, `always`, `off` |
| `{type:"readArea", px, columns}` | the desktop strip's height (0 = the whole screen); `columns`: a column as wide too (MeikiOCR reading vertical text). Sent again when the engine or vertical text changes |
| `{type:"popupStyle", size, width, maxHeight}` | percent, `narrow`/`normal`/`wide`, percent; from the next lookup on |
| `{type:"desktopKey", key, ignore}` | `off`/`shift`/`ctrl`, and programs (`game.exe`) to ignore |
| `{type:"ankiConfig", enabled}` | show **+** buttons |

Numbers come from `JavaScriptSerializer` as int, long, decimal or double: read them with `Dict.Int`/`Dict.Bool`/`Dict.Str`
(`Dict.cs`), never with casts.

Adding a message: add it to these tables (the one description of the protocol; `Program.cs` points here), a case to
`Program.Handle` or a handler to `Overlay.#handlers`, and for a setting, a name in `SETTINGS` with its `#setting` case.

## Hold to read

`Program.Hold.cs` and `Program.Lookup.cs`.

1. **Press** (Alt+E, registered with `RegisterHotKey`): if the cursor is on a popup, nothing is read: the key scans that
   popup's text instead (nested lookups, [popups.md](popups.md#nested-lookups)). Otherwise the hover layer is cleared, popups
   are hidden, and `DoOcr` captures the screen under the cursor (24-bit `CopyFromScreen` of that monitor) and keeps it as the
   card screenshot. What it reads depends on what is in front, decided per press ([below](#the-read-area)). Each part is
   converted to 8-bit gray, written to `%TEMP%\firefly-<pid>-<n>.gray` (`n` counts frames) and listed in one `ocr` message.
   Only then does the free cursor engage (it would cover the capture).
2. **While held**: `RegisterHotKey` reports only presses, so `holdTimer` polls `GetAsyncKeyState` every 30 ms for the
   release, **only while held**. When `boxes` arrive, `TextLayer` (a click-through, per-pixel-alpha topmost window) gets a box
   per character; raw mouse input (`RawMouse`, registered only while needed) moves the hover. Pointing at a character sends
   `lookup` with up to 16 characters from there (`Sentence.MaxQuery`), continuing onto the next OCR line when it follows on
   (`Follows`): a row that starts right below at about the same x, or, in vertical text, a column that starts right to the
   left at about the same y. A row never runs into a column. The card's sentence (`SentenceAround`) joins lines the same way.
3. **The popup**: `lookupResult` shows the root `PopupWindow` beside the word (placement as the page's popup) and draws the
   matched characters under the highlighter (its line under a row, down the right side of a column). After 700 ms up (`seenTimer`) it sends `seen`. The popup stays up after the key
   is released, until a click outside it, a new lookup or a new press.
4. **Release**: the hover layer hides (boxes are kept until the next read). If the boxes hadn't come back yet, `ocrCancel`.
   The free cursor is released unless a popup is up (its buttons must stay clickable).

Frames the server never picked up are deleted at the helper's start (`CleanReadFiles`: older than a minute). The server reads
only files named like `firefly-<pid>-<n>.gray` with an absolute path.

### The read area

A strip through the cursor reads much faster than the whole screen (fewer pixels for the detector, fewer lines to
recognize), but only where the cursor is on the text. So `DoOcr` first asks whether a game is in front (`LooksLikeGame`,
the same test as the desktop key's, [below](#the-desktop-hold-key-programkeyscs); also while the free cursor's shield is
up, since only a game put it there):

- **A game**: the whole screen. Its cursor is locked or hidden, not where the text is.
- **The desktop**, with `readHeight` (Settings > Hold to read > Desktop area; default 120, 0 = the whole screen): a strip
  `readHeight` high across the screen, centred on the cursor (kept on the screen).
- **The desktop with vertical text on** (MeikiOCR and `ocrVertical`; the server sends `readArea` `columns`): a cross, the
  strip plus a column as wide through the cursor, full height, as two frames. The strip keeps only rows (`keep:"rows"`), the
  column only columns: the rest are pieces of lines cut by a frame's edges.

Box coordinates are always relative to the whole screen (`area`); the server moves each frame's boxes by its `x`,`y`
(`placeLines`, `overlay.ts`), reads the frames one after the other with the same abort signal, and sends one `boxes`.
"No text found at the cursor" means a strip was read.

## A button as the hold key (`Program.Buttons.cs`)

The `hold` hotkey can be a mouse side button (`Mouse4`, `Mouse5`) or a controller button (`Pad1`…) instead of a key. It does
the same everywhere.

- `RegisterHotKey` knows only keys, so buttons are **watched with raw input**, which can't take them away: the program in front
  gets the press too, and a side button still goes back or forward in a browser. Taking it would need a low-level mouse hook
  ([why not](#raw-input-not-hooks)).
- **Side buttons** come from `RawMouse`, which stays registered while one is the hold key: every mouse movement then wakes the
  helper, which only looks at the button flags. `holdTimer` finds the release with `GetAsyncKeyState`.
- **Controllers** come from `RawPads`: raw HID reports of anything Windows lists as a gamepad or joystick, decoded with
  `HidP_GetUsages` (XInput would have to be polled). Registered only while a controller button is the hold key or the Hotkeys
  sheet listens. A button is its number in the controller's own report, so another make may number them differently. The D-pad
  and analog triggers aren't buttons there. `holdTimer` asks `RawPads.IsDown` for the release; an unplugged controller counts as
  released.

## The desktop hold key (`Program.Keys.cs`)

A second hold key for desktop apps, held on its own like Yomitan's Shift (`config.json` `desktopKey`: `off`, `shift`,
`ctrl`).

- It is **watched with raw keyboard input (`RawKeys`), not registered**: `RegisterHotKey` on Shift would stop Shift typing
  capitals everywhere. `RawKeys` is registered only while the key is on.
- It reads only after being held **alone for 180 ms** (`desktopTimer`): any other key going down first is typing.
- It does nothing when the foreground window looks like a game (`LooksLikeGame`, which also picks the [read
  area](#the-read-area)): the cursor is hidden or clipped (`CursorCaptured`), or a window covers its whole screen without
  being maximised or having a title bar (`Fullscreen`; the desktop itself doesn't count). Nor in a program listed in `desktopKeyIgnore`, nor in Firefly's own window (title "Firefly Reader": the page handles
  the key itself there, as its hold key).
- It never engages the free cursor. Over a popup it always works (scanning the popup).

## The free cursor (`InputShield.cs`, `config.json` `freeCursor`)

Games that capture the mouse (hidden, clipped, re-centred every frame) would spin the camera while you point at text. While
you read, `InputShield`, a 1%-opacity window covering the screen, takes the focus: the game stops getting mouse input, its
cursor clip is released and the arrow shows. Focus goes back to the game afterwards (`AttachThreadInput` lets the helper
hand it over).

- `auto`: only when the cursor is captured (hidden, or clipped to less than the screen). `always`: on every read. `off`.
- Borderless and windowed games only. It was tested against a fake window, not a real game.

## Raw input, not hooks

The helper uses **no low-level hooks** (`WH_MOUSE_LL`/`WH_KEYBOARD_LL`). Windows waits for a hook before it moves the
pointer, so whenever the helper's UI thread was busy (painting a long popup, preparing a read, a garbage collection) the
cursor stuttered system-wide. Raw input (`RawInput.cs`: `WM_INPUT` with `RIDEV_INPUTSINK` on a message-only window) is
posted and only delays the helper itself. Each kind is registered only while something watches it.

A click's `WM_INPUT` arrives before the clicked window's own `WM_LBUTTONDOWN`, so a click is tested against the popups'
bounds first (a click on a popup isn't a click outside it).

## Timers

Everything else is event driven. The timers, all idle unless something is happening:

| Timer | When |
| --- | --- |
| `holdTimer`, 30 ms | only while a hold key or button is down: polls for its release |
| `seenTimer`, 700 ms, one shot | after a popup shows: counts the lookup |
| `desktopTimer`, 180 ms, one shot | after the desktop key goes down alone |
| a toast's timer | while a toast is up |

## Display affinity

`LayeredForm` asks for `WDA_EXCLUDEFROMCAPTURE` so the overlay needn't be hidden before a capture. On some systems (this
development machine) the call fails with error 8; then the helper hides its windows before each capture
(`HideForCapture`). Nothing depends on it working. `FIREFLY_DEBUG_CAPTURE=1` keeps the overlay visible to screenshots, for
testing.

## C# 5 only

The helper (and the launcher) compile with the .NET Framework `csc.exe` that ships with Windows, which knows C# 5: no string
interpolation, `?.`, `nameof`, expression-bodied members or auto-property initialisers. Use `string.Format`, explicit null
checks and `delegate` lambdas where the code already does.

## Files

| File | What |
| --- | --- |
| `Program.cs` | entry point, the protocol header, reading stdin on a background thread (messages run on the UI thread), `Handle`, hotkey registration (`ParseCombo`) |
| `Program.Hold.cs` | hold to read, capture, the read area and its gray frames, the free cursor |
| `Program.Lookup.cs` | hover boxes → lookups, popups and their levels (`Level`), cross-references, Anki, `seen` |
| `Program.Keys.cs` | the desktop hold key and game detection (`LooksLikeGame`) |
| `Program.Buttons.cs` | a mouse or controller button as the hold key |
| `TextLayer.cs` | the hover layer and `Box` |
| `PopupStack.cs` | the popups, level 0 at the bottom; click-off; keeps each just under the one above |
| `PopupWindow.cs` | popup layout, entries, toasts, the Anki button, scrolling ([popups.md](popups.md)) |
| `PopupWindow.Senses.cs` | Jitendex's structure (mirrors `src/shared/entry.ts`) |
| `PopupWindow.Pitch.cs` | furigana and the pitch line (mirrors `pitch.ts`) |
| `PopupWindow.Select.cs` | text selection and copying, nested-lookup scanning |
| `LayeredForm.cs` | base of the per-pixel-alpha windows: never takes focus, `Present`, `Below`, capture exclusion |
| `InputShield.cs` | the free cursor's window |
| `HotkeyWindow.cs` | the message-only window that receives `WM_HOTKEY` |
| `RawInput.cs`, `RawMouse.cs`, `RawKeys.cs`, `RawPads.cs` | raw input |
| `Theme.cs` | the popup palettes (mirror the CSS tokens; also compiled into the launcher) |
| `Gfx.cs` | DPI scale, canvases, the ClearType text canvas (`TextCanvas`) and measuring as it draws (`Measure`), private fonts and fallback |
| `Dict.cs` | reading the server's JSON |
| `Sentence.cs` | query length and the sentence cut (as the page's popup) |
| `Native.cs` | Win32 imports and shared constants |
| `Overlay.manifest` | declares Windows 10 support: without it Windows reports itself as 8 to the helper and refuses `WDA_EXCLUDEFROMCAPTURE` |

## Testing

Live Desktop mode needs a person at the keyboard (and a running Firefly holds the hotkeys). Everything else, compiling it,
feeding it messages and rendering popups to PNGs, is in [development.md](development.md#the-overlay-helper).
