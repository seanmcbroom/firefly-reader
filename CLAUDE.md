# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Blueberry is a deliberately minimal alternative to GameSentenceMiner, for learning Japanese from console games played through a capture card. It targets Windows only. Keeping it lightweight is a core requirement. The user left GSM because it was too bloated to run alongside 3D games, so:
- avoid new runtime dependencies,
- avoid background polling or idle CPU work,
- avoid heavy frameworks (no Electron, bundlers or ML runtimes). One exception, by choice: the optional MeikiOCR engine uses `onnxruntime-node` (an `optionalDependencies` entry, loaded lazily, so nothing changes unless that engine is selected).

Features are added in small iterations.

## Commands

- `npm start`: compiles the web client, then runs the server. Pass `-- --no-browser` to skip opening the Edge window.
- `npm run build`: runs `tsc -p src/web` and outputs to `dist/`.
- `npm run typecheck`: checks both TypeScript projects (`tsconfig.json` for server + shared, `src/web/tsconfig.json` for browser + shared).
- `npm run lint` / `npm run lint:fix`: type-aware typescript-eslint.

There is no test suite. To verify changes:
1. Start the server with `--no-browser`.
2. Hit the endpoints with curl.
3. To check the client runs, dump the DOM with headless Edge: `msedge --headless=new --dump-dom http://localhost:7272/`.

When testing:
- Test the OCR worker on its own by piping one base64 PNG per line into `powershell -File native/ocr.ps1 ja`. To compare engines, render synthetic game-style screens with known text (System.Drawing) and score character accuracy; `POST` them to `/api/ocr` with each engine selected.
- Dictionary lookups can be tested with a small hand-built Yomitan zip placed in `dict/` (the folder is gitignored). Delete it afterwards.
- A server left running from an earlier session will hold port 7272 and serve stale code. Check with `Get-NetTCPConnection -LocalPort 7272` before testing.

## Architecture

The app has four parts: a local Node HTTP server (`127.0.0.1:7272`), one browser page opened as an Edge `--app` window, one long-lived PowerShell process for OCR, and (Desktop mode only) a native overlay helper.

**Two TypeScript setups:**
- **Server:** `src/server` runs directly as `.ts` using Node's built-in type stripping, with no build step. Because of this, `erasableSyntaxOnly` is on, meaning no enums, namespaces or constructor parameter properties. Imports must use `.ts` extensions.
- **Browser:** `src/web` has its own `tsconfig.json` and is compiled by `tsc` into native ES modules in `dist/`, with no bundler. `rewriteRelativeImportExtensions` turns the `.ts` imports into `.js`. The web config has to live in `src/web/` so ESLint's project service can find it.
- **Shared types:** `src/shared/api.ts` holds the request/response types for both sides. The server's handlers and the client's `getJson<T>()` calls must stay in sync with it.

**Layout:** code is grouped by feature, and each feature owns its HTTP routes.
- `src/server/`: `main.ts` is the composition root (builds the services and passes them and every route table to `createServer`). `config.ts` and `events.ts` are shared. Feature folders are `ocr/` (`engine.ts` interface, `windows.ts`, `meiki.ts`, `manager.ts`, `image.ts`), `dictionary/` (`dictionary.ts`, `build.ts` worker, `deinflect.ts`, `zip.ts`), `anki/`, `lookups/` (`store.ts`), `describe/` and `overlay/`. `http/` holds the server (`server.ts`: `createServer`, `readBody`/`readJson`/`json`, static files), `context.ts` (`AppContext`, `Handler`, `Routes`) and `app-routes.ts` (status, events, hotkeys, theme).
- **Routes:** each feature exports a `Routes` table from its `routes.ts`, keyed by `"METHOD /path"`. A new endpoint goes into its feature's table; a new feature's table is added to the `createServer(...)` call in `main.ts`. Duplicate keys throw at startup.
- `src/web/`: `main.ts` only builds things and wires events, keys and buttons. `app/` holds the page controllers (`status.ts` chips, `reader.ts` OCR/auto-read/describe, `sources.ts` source picker, `tabs.ts`, `theme.ts`). `capture/` holds the video, region, auto-read and on-video text. `text/` holds `jp-block.ts` and the hover `popup.ts`. `panes/` holds the side panes (`lines.ts`, `scene.ts`, `lookups.ts`). `panels/` holds the sheets (`settings.ts`, `dicts.ts`, `keys.ts`); `sheets.ts` keeps one open at a time and closes them on a click outside or Esc (each sheet calls `registerSheet` with its app-bar button). `lib/` holds `util.ts` and `count.ts`.
- `native/`: the Windows helper processes. `ocr.ps1` is the WinRT OCR worker. `overlay/` holds the C# overlay, one class per file, with `Program` a partial class (`Program.cs` for state, Main, protocol and hotkeys; `Program.Hold.cs` for hold to read, free cursor and capture; `Program.Lookup.cs` for boxes, lookups, Anki and history). Every `.cs` file there is compiled together.

**Static serving:** `src/server/http/server.ts` maps URL prefixes to folders. `/` serves `static/` (index.html, style.css) and `/dist/` serves the compiled client. `static/index.html` loads `/dist/web/main.js`.

**OCR flow:**
1. The page crops the selected region from the `<video>` onto a canvas. Small crops are upscaled to at least 240 px tall.
2. The canvas is encoded as PNG and sent with `POST /api/ocr`.
3. `WindowsOcr` (`src/server/ocr/windows.ts`) writes it as base64 to `native/ocr.ps1` over stdin. The script uses WinRT `Windows.Media.Ocr` through PowerShell 5.1.
4. The script prints one status JSON line at startup, then one result line per request. Results are matched to requests by order, using a FIFO queue.
**Text readers (OCR engines):** `config.json` `ocrEngine` is `windows` (default, the PowerShell/WinRT worker above) or `meiki`; the **Settings > Text reader** sheet switches it live (`OcrManager`, `src/server/ocr/manager.ts`, `GET/POST /api/ocr/settings`; both engines implement `OcrEngine` in `ocr/engine.ts`). **MeikiOCR** (`src/server/ocr/meiki.ts`) is a text-line detector (960x544 input) plus a recognizer that reads each line as a row of *detected characters* (960x32), trained on Japanese game text; it runs on ONNX Runtime **on the CPU** (DirectML returns no detections for these models), with about 4 threads, and is warmed up at load. The two models (about 31 MB, LGPL-3.0, so not bundled) download from Hugging Face into `models/meiki/` (gitignored) via `POST /api/ocr/models` (progress as `ocr-models` events). It needs the images decoded in Node: `src/server/ocr/image.ts` reads PNG (capture card) and BMP (the Desktop helper's grayscale BMP). Measured on synthetic game screens (Ryzen 5 1600): Windows OCR averaged 84% character accuracy and failed on large outlined dialogue over a busy 1440p screen (13%); Meiki averaged 91% (72% on that screen), reads in about 200 ms for a dialogue screen and 300 ms for a busy 1440p screen, and gives a box per character. Horizontal text only (a vertical model exists upstream but is not wired in); lines over 40 characters are read in overlapping pieces.

5. The server strips the spaces Windows OCR puts between CJK characters (`cleanLine`). `ocr.ps1` also returns per-word boxes, which `lineChars` turns into per-character boxes (`OcrResult.boxes`, in pixels of the submitted image).

**Dictionary:**
- `src/server/dictionary/zip.ts` is a minimal zip reader (stored and deflate entries only, no zip64).
- `src/server/dictionary/dictionary.ts` converts (in a worker thread running `build.ts`) each Yomitan zip in `dict/` once into `dict/.cache/<name>/` (`entries.jsonl` with cleaned glosses + `index.json` of file offsets) and keeps only the key -> offset index in memory; entries are read from disk per lookup. The cache is rebuilt when the zip changes or `CACHE_VERSION` is bumped. Jitendex structured content is reduced to `[pos] gloss; gloss` lines (examples, forms and credits dropped).
- **Redirects:** Jitendex lists search-only spellings (JMdict `sK`/`sk`, e.g. あかーん, あ・うんの呼吸), old kanji forms (惡どい) and irregular forms as rows whose gloss is a Yomitan redirect, `["悪どい", ["redirected from 惡どい"]]`, plus a "⟶" link carrying `primary_reading`.
  - The cache stores such a row as `to` (with `tr` for the reading) and no glosses.
  - A lookup replaces it with the entry it points to (`Dictionary.#collect`), so the form itself is never shown. Deinflection still applies to the form's own word class, so 惡どかった finds 悪どい.
- Lookup finds the longest prefix match, up to 12 characters. At each length an exact match wins; otherwise `src/server/dictionary/deinflect.ts` (Yomitan-style rule table with word-class masks, chained up to 6 steps) proposes dictionary forms, and a candidate is kept only if an entry with that spelling has a matching class. The class is the term bank's `rules` field (v1, v5, vs, vk, adj-i), stored in the cache as `p` (`CACHE_VERSION` 4; 5 added the misc/field/dialect tags; 6 the redirects and the `u:` kana tag). Matching entries carry `reasons` (e.g. past, polite), shown in the web popup.
- Yomitan structured-content glossaries are flattened to plain text.

**Hover popup (client):**
- `jpBlock()` in `src/web/text/jp-block.ts` renders text as one `<span>` per character and keeps the character array in a `WeakMap`.
- `src/web/text/popup.ts` uses document-level mouseover. It builds a query from the hovered character onward, skipping newlines, and caches lookups.

**Scene description:**
- `POST /api/describe` takes a full-frame JPEG (long edge ≤1568 px) plus the last OCR'd line as context.
- `src/server/describe/describe.ts` calls `@anthropic-ai/sdk` through `client.beta.messages.create`. Model, effort, max tokens and prompt come from `config.json`.
- It uses server-side refusal fallback: the `server-side-fallback-2026-07-01` beta with `fallbacks: 'default'`.
- **API key** (`describe/api-key.ts`, `GET/POST /api/describe/key`, Settings > Scene description): a key saved in Settings wins, else `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` from the environment.
  - The saved key lives in `<data>/data/anthropic-key`, never in `config.json`, because a dev checkout commits `config.json` and `data/` is gitignored.
  - A key is checked before saving with `models.retrieve(<describe model>)`, which spends no tokens.
  - The page only ever sees `{ source, hint }` (the last four characters), never the key itself.

**Start with Windows** (`src/server/startup.ts`, `GET/POST /api/startup`, Settings > Startup):
- It writes the per-user Run value `Blueberry` = `"<…>\Blueberry.exe" --background`, through `reg.exe`. This is the same value the installer's task writes.
- It is available only when the tray launcher started the server (`--managed`, with `Blueberry.exe` next to `app/`). From source it shows as unavailable.
- The uninstaller deletes the value when it points at the copy being removed.

**Desktop mode** (`native/overlay/`, `src/server/overlay/overlay.ts`): reads the whole screen on a held key and overlays hover boxes on it.
- Picking "Desktop" in the source dropdown calls `POST /api/overlay`, which compiles (if needed, with Windows' `csc.exe`, into gitignored `bin/overlay.exe`) and spawns the helper. Picking a camera stops it, so its global hotkeys never fight the page's keys.
- The helper talks JSON lines over stdin/stdout (protocol documented at the top of `native/overlay/Program.cs`). It owns the global hotkeys (`RegisterHotKey`), screen capture, the hover layer and the lookup popup. It is event driven; its only timers are a 30 ms poll for the key release (while held) and a one-shot 0.7 s dwell timer (while hovering a word).
- **Hold to read** (`toggleOverlay` hotkey, Alt+E by default): pressing it clears the old boxes, captures the **whole screen under the cursor** (no region), sends it as an uncompressed BMP (`ocr` message with an `img` and a `seq` number; a late answer to an earlier press is ignored), and shows the hover boxes when the text is back; releasing hides them. `RegisterHotKey` reports only presses, so the helper polls `GetAsyncKeyState` while (and only while) the key is held. Capture and encode times are logged as `[overlay] read …`. There is no region, OCR key or auto-read in Desktop mode; the `ocr`, `autoOcr` and `selectRegion` hotkeys belong to the capture-card page.
- **The lookup popup is pinned and interactive:** it stays when the mouse leaves the word and when the key is released, is replaced by the next lookup, and is dismissed by the first click outside it (a `WH_MOUSE_LL` hook installed only while a popup is up). A new key press hides it (it would otherwise be in the screenshot). It is a normal (non-click-through) per-pixel-alpha window drawn with GDI+ in the app's light theme, scaled by the system DPI, showing every entry (inflection, "Looked up N×", POS tags as chips) with wheel scrolling past about 60% of the screen height. While the cursor is over it the hover layer ignores the boxes underneath, so you can reach its buttons. Toasts reuse the same window (dark pill) and expire on their own. A lookup counts when its popup has stayed up 0.7 s without being replaced (hovering another character), dismissed, or abandoned by moving off the text into empty space; releasing the key or moving onto the popup does not cancel it. The server answers a counted `seen` with `seenCount`, and the open popup updates its count (logged as `[overlay] counted …`).
- **Tag chips** (both popups): a gloss's leading `[noun, m:kana, f:food]` becomes chips on their own row, flush with the sense numbers.
  - The cache builder keeps Jitendex's four tag kinds. Part of speech is stored bare; misc, field and dialect carry an `m:`, `f:` or `d:` prefix, which the popups and Anki strip.
  - The misc tag "kana" (JMdict `uk`, usually written in kana; Jitendex `data.code` `uk`) gets its own `u:` prefix.
  - The chips are filled with white bold labels in Jitendex's own colours (`styles.css`): part of speech `#565656`, misc brown, field purple, dialect green. They are the same in light and dark.
  - "kana" is red: crimson `#dc143c`, the red Jitendex uses for special forms.
  - Parsing lives in `src/web/text/pos.ts` (`parseTag`) and `Palette.TagKind` in `native/overlay/Theme.cs`. The colours are the `--tag-*` / `--on-tag` CSS tokens and `Palette.Tag*`. Keep both pairs in step.
- **Placement and merging (native popup):** it opens below the hovered word whenever about 200 px (or all of it) fits there, shrinking and scrolling rather than jumping above, so the line being read stays visible; it goes above only when there is too little room below and more above (and then grows upwards). Entries with the same headword and reading from several dictionaries are merged on the server (`src/server/dictionary/merge.ts`, applied in the overlay's `lookup` handler) into one entry with `sections`, drawn as a shaded, labelled band per dictionary with its own numbering; a reading-less entry (研究社 often has none) joins the one group with the same kanji, if there is exactly one. A merged entry's Anki card keeps each dictionary under its own heading in `{glossary}`. The page popup still lists entries separately.
- The hover layer is a fully transparent, click-through (`WS_EX_TRANSPARENT`) layered window; it draws only the highlighted word, into a small bitmap at that word's position (the area is a whole screen). Hover is detected with a `WH_MOUSE_LL` hook that is installed only while the key is held and boxes exist; it hit-tests and posts to the UI thread. A lookup query runs on into the next OCR line only when that line sits directly below and starts at about the same x (wrapped dialogue), so unrelated UI labels don't merge. `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` is attempted but fails here (error 8), so nothing relies on it. `native/overlay/Overlay.manifest` (Win10 compat) is passed to `csc`.
- **Read strip** (`config.json` `readHeight`, Settings > Desktop overlay, helper message `readHeight`): 0 reads the whole screen; otherwise only a full-width strip of that many pixels, centred on the cursor when the key is pressed (clamped to the screen), is converted to grayscale and OCR'd, so recognition time drops with the pixels. `area` (the boxes' origin) is the strip; the Anki screenshot is still the whole screen. Wrapped dialogue taller than the strip is cut off.
- **Free cursor in games that capture the mouse** (`native/overlay/InputShield.cs`, `config.json` `freeCursor`: `auto` | `always` | `off`, Settings > Desktop overlay, `GET/POST /api/overlay/settings`, helper message `freeCursor`): when the read key goes down, after the screen is captured, and the cursor is hidden or clipped (`auto`) or always, an almost invisible (1% opacity, not click-through) topmost window covers the screen under the cursor and takes the focus. The game loses focus, so it stops reading the mouse (no camera spin) and stops re-clipping; the helper releases any clip (and again on each hold tick) and shows the arrow. Focus is taken with `AttachThreadInput` + `SetForegroundWindow`. It stays up while a lookup popup is showing (so "+" can be clicked) and is released on key release if no popup, or when the popup is dismissed, giving the focus back to the previous foreground window. Works for borderless/windowed fullscreen; exclusive fullscreen games may minimise on focus loss. Tested only against a fake mouse-capturing window, not a real game.
- The page learns about overlay-driven changes through `GET /api/events` (SSE, `ServerEvent` in `api.ts`): scenes, dictionary builds and counted lookups.
- Helper is C# 5 only (.NET Framework `csc.exe`): no string interpolation, `?.` or expression-bodied members.

**Anki** (`src/server/anki/`, `src/web/panels/settings.ts`): sentence mining through the AnkiConnect add-on (default `http://127.0.0.1:8765`, API v6, plain `fetch`, no dependency). Settings live in the page's **Settings** sheet and in `config.json` `anki`: deck, note type, one template per note field (`{expression}`, `{reading}`, `{glossary}`, `{glossary-first}`, `{sentence}`, `{sentence-plain}`, `{screenshot}`, `{dictionary}`), tags, allow duplicates. Once a deck, note type and at least one field are set, every popup entry (native Desktop popup and the page popup) shows a **+** button. On show the entries are checked with `canAddNotes` (an existing card shows a check mark); a click sends the entry, the **sentence** (the paragraph of stacked OCR lines around the word, cut at 。！？, with the match marked `<b>`) and a **screenshot** (Desktop: the colour bitmap of the last read, kept in the helper, JPEG at most 1280 px wide; page: the video frame the text was read from, none for old lines) to `storeMediaFile` + `addNote`. Failures show under the entry. Endpoints: `GET/POST /api/anki/settings`, `GET /api/anki/status`, `GET /api/anki/fields`, `POST /api/anki/check`, `POST /api/anki/add`; the helper uses `ankiConfig` / `ankiCheck` / `ankiChecked` / `anki` / `ankiResult` messages. The page popup is also pinned (stays until a click outside it or Esc). Anki is not testable without Anki running: tests use a fake AnkiConnect.

**Lookup history** (`src/server/lookups/`, `src/web/panes/lookups.ts`): every word whose popup stays up about 0.7 s counts as a lookup, counted once per headword (the popup's top entry, so 食べました counts as 食べる; the same word again within 3 s is ignored). The page reports it with `POST /api/lookups`; the helper sends a `seen` message and the server records it. Stored in `data/lookups.json` (gitignored), listed in the page's **Lookups** tab (sort by recent or most looked up) and shown in the popup as "Looked up N×". `GET/POST/DELETE /api/lookups`; changes are pushed as `lookup` / `lookups-removed` events. In Desktop mode the Lines tab is hidden and Lookups is shown.

**Video sources** (`src/web/capture/capture.ts`, picker in `src/web/app/sources.ts`):
- The page always starts in Desktop mode; capture cards are listed in the dropdown afterwards. Capture cards use `getUserMedia`; `listCameras` asks for camera permission (which briefly opens a camera) only while device names are still hidden, so a normal launch never touches the capture card. The "Desktop" source (`DESKTOP_SOURCE`) has no video; the overlay helper captures the screen instead.
- Each camera keeps its own saved OCR region in `localStorage` under `region:<sourceId>` (`src/web/capture/region.ts`). Regions are stored as normalized 0–1 coordinates. Capture-card mode also has fullscreen, auto-read (`src/web/capture/auto-ocr.ts`, driven by `app/reader.ts`) and hoverable text drawn over the video (`src/web/capture/video-text.ts`).

**Hotkeys**: rebindable via the Hotkeys panel (`src/web/panels/keys.ts`, `GET/POST /api/hotkeys`, stored in `config.json` `hotkeys`). Defaults Alt+Q read text (capture card), Alt+W describe, Alt+E hold to read and look up words, Alt+R pick the text region (capture card), Alt+A auto-read (capture card). Old saved F-key defaults in config.json are ignored by `loadConfig`. In Desktop mode Alt+W and Alt+E are global (registered by the helper); in camera mode the page handles all of them, only while focused. Esc hides the popup.

**Look and feel ("study desk")** (`static/style.css`, `src/web/app/theme.ts`): warm paper and cocoa ink in light (latte/cream); dark is "ink at night": near-black, warm grey and cream with neutral cream buttons and a sand highlighter, deliberately no orange or brown. A brick-red pen marks errors and the notebook margin rule in the Lines pane; a highlighter (honey in light, sand in dark) marks the word under the cursor and the newest line. Readings sit above the headword (`<ruby>` in the page, centred above the term in the native popup) in `--ink-2`, not red. Corners are 2px at most (`--r`): no pills, no blurred shadows (floating layers use a hard offset shadow). All colours are tokens, in two sets: light (latte) and dark (ink at night); the dark set is written twice (`:root[data-theme="dark"]` and the Auto copy under `prefers-color-scheme`), and a contrast audit (WCAG AA for text, 3:1 for borders) is worth re-running after touching them. The app bar's theme button cycles Auto / Light / Dark; the choice is kept in `localStorage` (an inline script in `index.html` applies it before first paint) and sent to `POST /api/theme` (`config.json` `theme`), so the native popup follows it: the helper has the same two palettes (`Palette`/`Theme` in `native/overlay/Theme.cs`, keep them in step with the CSS tokens) and for Auto reads Windows' `AppsUseLightTheme` when a popup is shown. One bundled font, Noto Serif JP (SIL OFL 1.1, `static/fonts/NotoSerifJP-subset.woff2`, 2.4 MB: JIS X 0208 + Latin, Regular to Bold variable), for the wordmark, headings and the Japanese text (`--display` / `--read`, falling back to Yu Mincho); UI text is Segoe UI. The app bar's mark is a red-pen hanko seal with 青 beside a quiet `--ink-2` wordmark. In both popups the entry itself (headword, reading, glosses) is in Noto Serif JP, while labels, tag chips, inflections and counts stay Segoe UI. GDI+ can load neither woff2 nor variable fonts, so the native popup loads static `NotoSerifJP-Regular.ttf` / `-Bold.ttf` (3.2 MB each, made from the woff2 by `scripts/make-popup-fonts.py`, which needs fonttools; rerun it if the woff2 changes) from `static/fonts/` through a `PrivateFontCollection` (`Gfx.PrivateFamily`). If they are missing, it falls back to Yu Mincho and Segoe UI. Lookup counts are shown as plain numbers ("3×") in both popups and the Lookups tab (`src/web/lib/count.ts`).

## Packaging

`npm run package` (`scripts/package.ts`) builds `release/Blueberry/`. It zips that folder into `releases/Blueberry-<version>-portable.zip` with Windows' `tar.exe`, and if Inno Setup 6's `ISCC.exe` is found it also compiles `installer/blueberry.iss` into `releases/Blueberry-<version>-setup.exe`.

**Layout:**
- `Blueberry.exe` is the tray launcher (`native/launcher/`, C# 5, with the icon embedded).
- `app/` holds the build machine's `node.exe`, the server `.ts` sources, `static/` and `dist/`, `native/ocr.ps1`, a prebuilt `bin/overlay.exe` (the overlay sources aren't shipped, so `Overlay.#build` uses the exe as-is), `models/meiki` and production `node_modules`.
- `node_modules` is pruned: onnxruntime-node keeps win32/x64 only, without DirectML/dxcompiler (Meiki is CPU only and verified to load without them). `.map`/`.d.ts`/`.md` files are removed too.

**Server flags:** `--data <dir>` puts `config.json`, `data/` and `dict/` there; the default is the repo root, so dev is unchanged. `ctx.dataDir` is where `saveConfig` writes. With `--managed`, the server shuts down cleanly when stdin closes.

**Launcher:**
- Takes `--data` (default `%APPDATA%\Blueberry`), `--background` (don't open the window) and `--quit` (signals the running instance and waits).
- Single instance through the mutex `BlueberryApp`. A second launch opens the window via the event `BlueberryOpen`; `--quit` uses the event `BlueberryQuit`.
- Logs go to `<data>\logs\blueberry.log`. It opens `msedge --app` once the server prints `Blueberry running at`. If the server dies, it shows the tail of the log.
- The installer is per user (`{localappdata}\Programs\Blueberry`) and runs `--quit` before upgrades and uninstalls.

`src/server/overlay/compile.ts` is the shared csc wrapper. `static/icon.ico` comes from `scripts/make-icon.ps1`.

## Configuration

Settings live in `config.json` at the repo root: port, openBrowser, ocrLanguage, ocrEngine, theme, hotkeys, the describe block and the anki block. `src/server/config.ts` merges it over defaults. Lookup history lives in `data/lookups.json`.

## Known gaps / planned next steps

Planned, roughly in order:
- capture a specific window instead of a whole screen for Desktop mode,
- reading every monitor at once (Desktop reads the screen under the cursor),
- a lower-memory on-disk index for large dictionaries (the offset index still costs ~500 MB for Jitendex),
- a capture card audio buffer,
- Anki card enrichment (the lookup history is the natural source).
