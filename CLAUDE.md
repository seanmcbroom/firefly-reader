# CLAUDE.md

Guidance for Claude Code (claude.ai/code) and other contributors working in this repository.

## What this is

Yomiberry (called Blueberry up to 0.3) is a deliberately minimal alternative to GameSentenceMiner for reading Japanese anywhere on screen, games first: OCR (capture card or the Windows desktop), a hover popup dictionary (Yomitan zips; Jitendex is the default, downloaded on first run), Anki mining and Claude scene descriptions. Windows only. **Staying lightweight is the core requirement** (the user left GSM because it was too heavy to run beside 3D games):
- no new runtime dependencies, no Electron, bundlers or heavy frameworks;
- no background polling or idle CPU work: everything is event driven;
- the one ML runtime, `onnxruntime-node` (for the MeikiOCR engine), is loaded lazily, so nothing changes unless that engine is selected; it touches the GPU only when Settings > Text reader > Runs on is GPU;
- the packaged app's window is WebView2, the Edge engine Windows already ships, hosted by the tray launcher; the only addition is Microsoft's ~0.9 MB SDK DLLs (`native/launcher/webview2/`).

Features are added in small iterations.

## Commands

- `npm start`: compiles the web client, then runs the server (`-- --no-browser` skips the Edge window).
- `npm run build`: `tsc -p src/web` into `dist/`.
- `npm run typecheck`: both TS projects (`tsconfig.json` server + shared, `src/web/tsconfig.json` browser + shared).
- `npm run lint` / `npm run lint:fix`: type-aware typescript-eslint with Prettier (`.prettierrc`: 80 columns, single quotes, trailing commas).
- `npm run package`: builds `release/Yomiberry/`, the portable zip and (if Inno Setup 6 is found) the installer into `releases/`.

There is no test suite; see **Verifying a change** below.

## Architecture

Four parts: a local Node HTTP server (`127.0.0.1:7272`), one page opened as an Edge `--app` window, a long-lived PowerShell OCR worker, and (Desktop mode only) a native overlay helper.

**TypeScript setups**
- **Server** (`src/server`) runs as `.ts` through Node's type stripping, no build. So `erasableSyntaxOnly`: no enums, namespaces or constructor parameter properties; imports use `.ts` extensions.
- **Browser** (`src/web`, own `tsconfig.json` so ESLint's project service finds it) compiles with `tsc` to native ES modules in `dist/`; `rewriteRelativeImportExtensions` turns `.ts` imports into `.js`.
- **Shared types** in `src/shared/api.ts`: server handlers and the client's `getJson<T>()` calls must match them.

**Layout** (grouped by feature; each feature owns its routes)
- `src/server/`: `main.ts` is the composition root (builds services, passes them and every route table to `createServer`); `config.ts`, `events.ts`; features `ocr/`, `dictionary/`, `anki/`, `lookups/`, `describe/`, `overlay/`; `http/` (`server.ts`, `context.ts`, `app-routes.ts` for status, about (version), events, hotkeys, theme). **Third-party code, fonts or models added to the app go in the Credits sheet (`static/index.html`) and `scripts/package.ts`'s NOTICES.txt.**
- **Routes**: each feature's `routes.ts` exports a `Routes` table keyed `"METHOD /path"`. Add endpoints there; add a new feature's table to `createServer(...)` in `main.ts`. Duplicate keys throw at startup.
- `src/web/`: `main.ts` only builds and wires. `app/` page controllers (status chips, reader, sources, tabs, theme, `window.ts` window buttons), `capture/` (video, region, auto-read, on-video text), `text/` (`jp-block.ts`, hover `popup.ts`, `entry.ts` entry HTML, `pos.ts`), `panes/` (lines, scene, lookups), `panels/` sheets (settings, dicts, keys, about: the Credits sheet opened from the line at the bottom of Settings, whose version comes from `GET /api/about`, i.e. `package.json`; `sheets.ts` keeps one open and closes them on an outside click or Esc; each sheet calls `registerSheet` with its app-bar button), `lib/` (`tip.ts`: the tooltip for `data-tip` "?" marks).
- `native/`: `ocr.ps1` (WinRT OCR worker) and `overlay/` (C# helper, one class per file, all compiled together; `Program` is partial: `Program.cs` state/Main/protocol/hotkeys, `Program.Hold.cs` hold to read, free cursor, capture, `Program.Lookup.cs` boxes, lookups, cross-references, Anki, history; `PopupWindow` is partial too: `PopupWindow.cs` the window, layout and buttons, `PopupWindow.Senses.cs` Jitendex's structure).
- Static serving: `/` → `static/`, `/dist/` → compiled client; `static/index.html` loads `/dist/web/main.js`.
- `docs/`: the README's images, not packaged. `popup-*.png` is the native popup drawn into a PNG (Jitendex only, 200% size; the off-screen render in **Verifying a change** 5), `app.png` a headless Edge capture, `mark.svg` the icon's drawing (same colours as `static/icon.ico`).
- Server→page notifications go through `GET /api/events` (SSE, `ServerEvent` in `api.ts`).

**OCR** (`src/server/ocr/`; `config.json` `ocrEngine`, switched live in Settings > Text reader through `OcrManager`; both engines implement `OcrEngine`)
- The page crops the region from `<video>` (upscaled to ≥240 px tall) and `POST /api/ocr`s a PNG.
- **windows** (default): base64 over stdin to `native/ocr.ps1` (WinRT `Windows.Media.Ocr`, PowerShell 5.1); one status line at startup, then one result line per request, matched FIFO. The server strips the spaces it puts between CJK characters (`cleanLine`) and turns per-word boxes into per-character boxes (`lineChars`).
- **meiki**: line detector + character recognizer trained on game text, ONNX Runtime, warmed at load. Where it runs is `config.json` `ocrDevice` (Settings > Text reader > Runs on; switched live, `OcrManager.useDevice`):
  - `cpu` (default): ~4 threads.
  - `gpu`: the **WebGPU** provider (Dawn on Direct3D 12, needs `dxcompiler.dll`). On a GTX 1070 it read three test screens exactly like the CPU, a 60-line page in ~0.47 s instead of ~1.2 s, with 630–670 MB of GPU memory, freed when switched back. **Not DirectML**: with these models it finds no lines and misreads characters at every optimization level (and takes 4.4 GB).
  - A GPU that can't start (no Direct3D 12 adapter, missing DLL) falls back to the CPU, and Settings shows why (`gpuFallback`). A GPU run that takes longer than 15 s (it can't be cancelled) is taken to be stuck: that read fails and MeikiOCR moves to the CPU.
  - The models (~31 MB, LGPL-3.0, not bundled in git) download into `models/meiki/` via `POST /api/ocr/models`. `ocr/image.ts` decodes PNG and BMP in Node and wraps the helper's raw gray frames (`grayRaster`; Meiki samples one channel, Windows OCR gets a gray BMP built in Node). Horizontal text only; lines over 40 chars are read in overlapping pieces. On synthetic game screens it beat Windows OCR (91% vs 84% characters, ~200–300 ms).
- Cost of a Meiki read: one detection pass (~125 ms, a 960×544 downscale whatever the size, so a strip doesn't sharpen it) plus recognition of **every** detected line. Line pieces go through the recognizer 8 per run on the CPU (batched: ~23 ms a line instead of ~36 alone), 32 on the GPU (each new batch size compiles shaders, so warm-up runs a full batch); a read checks its `AbortSignal` between batches and answers `CANCELLED` (`engine.ts`). Windows OCR costs about 150 ms + 30 ms a line and can't be stopped part way.

**Dictionary** (`src/server/dictionary/`)
- `zip.ts`: minimal reader (stored + deflate, no zip64): `readZip` on a buffer (the build), `openZip` reading only the needed parts of the file (an Anki card).
- Each zip in `dict/` is converted once, in a worker (`build.ts`), into `dict/.cache/<name>/` (`entries.jsonl` + `index.json` offsets, `meta.json`, `media/`); only the key → offset index stays in memory. Each line keeps its place in the zip, `k: [bank number, row]`; entries carry it as opaque `src` refs (`"<bank>:<row>:<zip id>"`, several for a merged entry), which `Dictionary.originals()` (`original.ts`) reads back for Anki: it inflates that one term bank, scans its bytes for the row and parses only that row; refs naming a dictionary that isn't loaded, or a row whose term no longer matches, are dropped. Rebuilt when the zip changes or `CACHE_VERSION` is bumped (bump it whenever the cache format changes). `meta.json` keeps the zip's `index.json` details (revision, attribution, `indexUrl`/`downloadUrl` when `isUpdatable`), its tag bank (headword tags → `badges`) and the sense-tag table.
- **Jitendex** (`jitendex.ts`): its structured content is parsed by its `data-sc-content` names, not flattened, into `DictSense`s (group chips and 〔only〕 restriction, own chips, glosses, Explanation/Literally/Figuratively, notes, origin + wasei, See also/Antonym refs with reading, Tatoeba examples as ruby runs with the keyword flagged, pictures) and `DictForms` (variant list, or the kanji × reading table with pri/valid/irr/rare/out/old marks). Cached as `x` with tag codes (`p:n`, `m:col`, `u:uk`…) resolved at lookup from `meta.json`; pictures are copied to `media/` and served by `GET /api/dicts/media`. A dictionary without that structure is flattened to text as before.
- Every entry still carries plain `glosses` (`plainGlosses()` for Jitendex): `[pos, m:misc] gloss; gloss` lines, tags part of speech bare, misc/field/dialect `m:`/`f:`/`d:`, "kana" (JMdict `uk`) `u:`. The lookup history, other dictionaries and Anki's fallback glossary use them.
- **Order and on/off** (Dictionaries panel, `POST /api/dicts/order`, `config.json` `dicts`: `[{ id, enabled }]`, a zip not listed is on and last):
  - Lookups list each step (exact matches, then each deinflected form) in dictionary order, then by the dictionary's own score (`#rank`; scores of different dictionaries can't be compared). The caps count **per dictionary** (6 exact, 10 in all), so the first can't crowd out the others; `merge.ts` keeps entry order, so a merged entry's sections follow it too.
  - A dictionary that is off is not loaded (`Dictionary.#off` keeps only its `meta.json` details for the panel), at startup either. Turning one off drops its index (measured heap: Jitendex 73 MB, GG5 52 MB, 三省堂 8 15 MB; the process's resident memory shrinks only on restart). Turning one on reloads it with `building` progress; `add()` yields once before the synchronous `index.json` read so the answer and the "loading…" event go out first. Toggling one that is building answers 409.
- What the popups show and their size are set in Settings > Dictionary popup (`config.json` `dictionary`: `examples`, `forms`, `textSize` %, `width` narrow/normal/wide, `maxHeight` % of the screen, `entries`); `trimForDisplay()` strips the parts that are off, lookups are cut to `entries` (the native popup's after merging), and a `dict-settings` event clears the page's cache and resizes its popup.
- **Default dictionary and updates** (`remote.ts`, `src/server/download.ts`): with no dictionary the page offers Jitendex. `POST /api/dicts/jitendex` reads `https://jitendex.org/static/yomitan.json` for the latest zip (fallback: the GitHub `releases/latest` URL) and `Dictionary.download()` saves it as `dict/jitendex-yomitan.zip` (`.part`, renamed when complete) with `download` then `build` progress in `dict` events. `POST /api/dicts/update?id=` checks a dictionary's `indexUrl` (https only) and, when the revision is newer, downloads and rebuilds it. Both only on a click: no background checks.
- **Redirects** (search-only spellings, old kanji, irregular forms) are stored as `to`/`tr` and replaced at lookup by their target (`Dictionary.#collect`), which notes the form as `via` ("from 惡どい · old kanji form"); deinflection still uses the form's own word class.
- `lookupExact(term, reading?)` (`/api/lookup?exact=1&r=`, the helper's `lookup` with `exact`) serves clicks on cross-references.
- Lookup: longest prefix match up to 12 chars; an exact match wins, else `deinflect.ts` (Yomitan-style rules with word-class masks, up to 6 steps) proposes forms kept only if an entry with a matching class (`p`) exists. Matches carry `reasons` (past, polite…).
- `merge.ts` merges same headword+reading entries across dictionaries into one entry with `sections` (native popup only); sections keep their `senses`/`forms`, and two Jitendex entries with different `seq` stay apart.

**Popups**
- Page: `jpBlock()` renders one `<span>` per character; `popup.ts` listens to document mouseover, builds the query from the hovered character on, caches lookups. Pinned until a click outside or Esc.
- Size (both popups, Settings > Dictionary popup): the text size scales the **whole** popup. Page: the content sits in `.pz` with `zoom: var(--popup-size)`, while `#popup` itself is not zoomed (so `#place()` measures page pixels); `--popup-w` (370/460/600 px) and `--popup-maxh` set its limits. Native: `popupStyle` sets `u = Gfx.Ui() × size` (every length in `PopupWindow*.cs` goes through `u`), the card width × 0.8/1/1.3 and the max height; it applies from the next lookup.
- Tag chips (both popups): Jitendex's colours, the same in both themes (pos `#565656`, misc brown, field purple, dialect green, kana crimson `#dc143c`, plus `--tag-old` blue for the 古/旧 form marks and `--tag-wasei` orange). A plain gloss's leading `[noun, m:kana, …]` is parsed in `src/web/text/pos.ts`; structured senses carry `DictTag`s. Colours are `--tag-*`/`--on-tag` in CSS and `Palette.Tag*`/`TagColor`/`TagKind` in `native/overlay/Theme.cs`. **Keep the pairs in step.**
- Jitendex entries (both popups draw the same parts: page `src/web/text/entry.ts`, native `PopupWindow.Senses.cs`): headword badges (★ common in the highlighter, others outlined) and `via`; group chip rows with 〔only〕 in red; senses numbered ①–⑳; boxes with a coloured left rule and italic label (`--box-info/-note/-origin/-see/-antonym` = `Palette.Box*`; examples ruled in `--line`, keyword under `--hl-soft`); the forms list or table (square stamps, not Jitendex's circles); a JMdict link (page only). A click on a See also/Antonym term shows that word in the popup, with a "← word" back row; such entries are not counted as lookups and their cards get no sentence or screenshot. Native: no furigana on examples, no pictures (GDI+ has no AVIF); its `Flow()` lays out text runs, chips and links, drawing each run's part of a line as one string (word by word, grid fitting eats spaces). The Noto subset lacks ①, ∅ and rare kanji: GDI+ falls back by itself, and sense numbers use Yu Mincho.

**Desktop mode** (`native/overlay/`, `src/server/overlay/`)
- Choosing "Desktop" calls `POST /api/overlay`, which compiles the helper with Windows' `csc.exe` into gitignored `bin/overlay.exe` if needed (`overlay/compile.ts`) and spawns it; choosing a camera stops it. JSON lines over stdin/stdout, protocol documented at the top of `Program.cs`.
- **Hold to read** (Alt+E): captures the screen under the cursor (or a full-width strip of `readHeight` px around it) and hands its pixels over as raw 8-bit gray in a temp file (`%TEMP%\yomiberry-<pid>-<seq>.gray`; the server reads and deletes it, the helper removes stale ones at start) with a `seq` (late answers are dropped), shows hover boxes until release. Released before the boxes are back, it sends `ocrCancel` and the server stops that read (a new press stops the previous one too). The captured bitmap is kept as the Anki screenshot. `RegisterHotKey` only reports presses, so it polls `GetAsyncKeyState` every 30 ms **only while held**. The hover layer is a transparent click-through layered window; hover follows raw mouse input (`RawMouse.cs`), registered only while held. A query runs into the next line only if it sits directly below at about the same x.
- **Lookup popup**: a per-pixel-alpha GDI+ window, DPI-scaled, themed like the page. Pinned: replaced by the next lookup, dismissed by a click outside (raw input, watched only while it's up), hidden on a new key press. Opens below the word when ~200 px fit, else above. Toasts reuse it (a toast dismisses a popup like a click outside does).
- **No low-level hooks** (`WH_MOUSE_LL`/`WH_KEYBOARD_LL`): Windows calls them on the installing thread and waits before it moves the pointer, so whenever the helper's UI thread was busy (popup painting, a read, a GC) the cursor stuttered system-wide. `RawMouse` uses `WM_INPUT` with `RIDEV_INPUTSINK` on a message-only window: posted, never in the pointer's path. A click's `WM_INPUT` arrives before the clicked window's own `WM_LBUTTONDOWN`, so a click on the popup is tested against its bounds before it re-lays itself out.
- **Free cursor** (`InputShield.cs`, `freeCursor` `auto`|`always`|`off`): for games that capture the mouse, a 1%-opacity topmost window takes focus while reading so the cursor is free; focus is returned afterwards. Borderless/windowed only; tested against a fake window, not a real game.
- `SetWindowDisplayAffinity` fails here (error 8); nothing relies on it.
- **C# 5 only** (.NET Framework `csc.exe`): no string interpolation, `?.` or expression-bodied members.

**Lookups** (`src/server/lookups/`, `panes/lookups.ts`): a popup up ~0.7 s counts once per headword (same word within 3 s ignored), stored in `data/lookups.json`, shown as "Looked up N×" and in the Lookups tab. Page: `POST /api/lookups`; helper: `seen` message.

**Anki** (`src/server/anki/`): AnkiConnect (`http://127.0.0.1:8765`, v6, plain `fetch`). `config.json` `anki`: deck, note type, a template per field, tags, duplicates. Once configured, entries get a **+** (checked with `canAddNotes`); adding sends the entry (with its `src` and `forms`), the sentence (stacked OCR lines cut at 。！？, match in `<b>`) and a screenshot. Untestable without Anki: use a fake AnkiConnect.
- Tokens use Yomitan's names where it has one, so cards match the ones Yomitan makes: `{expression}`, `{reading}`, `{furigana}` (ruby split around okurigana, `furigana.ts`, a port of Yomitan's `distributeFurigana`), `{furigana-plain}` (`信[しん]ずる`), `{kanji}` (the headword if it has kanji, else the first kanji spelling in its forms, else empty), `{glossary}`, `{glossary-brief}` (no "(tags, dictionary)" line), `{glossary-first}` (first dictionary only), `{sentence}`, `{sentence-plain}`, `{screenshot}`, `{dictionary}`. Tokens are worked out only when a template uses them; `canAdd` never reads a zip.
- `{glossary}` (`glossary.ts`) is Yomitan's: `<div class="yomitan-glossary"><ol><li data-dictionary="title"><i>(tags, title)</i> …</li><style>…</style></ol></div>`, each row rendered from the dictionary's own structured content as Yomitan's Anki output does (data → `data-sc-*`, styles inline, its table and picture wrappers with their inline styles, internal links `#`), and the zip's `styles.css` with every selector scoped under `.yomitan-glossary [data-dictionary="title"]`. Pictures (Jitendex's AVIFs, sankoku8's SVG marks) are stored in Anki under Yomitan's own name for them, `yomitan_dictionary_media_<sha1 of the bytes>.<ext>`, so a file Yomitan already stored is reused, not copied. Without readable rows it falls back to the plain gloss list in the same wrapper. Settings > Anki suggests a token from each field's name.

**Scene description** (`src/server/describe/`): `POST /api/describe` with a frame (long edge ≤1568 px) + the last line; `client.beta.messages.create` with `server-side-fallback-2026-07-01` / `fallbacks: 'default'`; model, effort, tokens, prompt from `config.json`. The page shows none of this without a key: `body.no-ai` (set from `/api/status` `describe.available`, on by default until the status arrives) hides the Describe button, the Scene notes pane, the desktop hint's describe line and the Hotkeys row (`.ai-only` in `style.css`), and Alt+W does nothing in the page; Settings keeps the key field. With a key the pane stays hidden until a description is asked for. The API key (Settings) lives in `<data>/data/anthropic-key`, **never in `config.json`** (committed in dev); it beats `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`, is checked with `models.retrieve` (no tokens) and the page only sees `{ source, hint }`.

**Sources and hotkeys**: the page starts in Desktop mode; capture cards (`getUserMedia`) are listed after, asking for camera permission only while names are hidden. Each camera keeps its region in `localStorage` `region:<sourceId>` (normalized 0–1). Hotkeys (`panels/keys.ts`, `/api/hotkeys`, `config.json` `hotkeys`): Alt+Q read, Alt+W describe, Alt+E hold to read, Alt+R region, Alt+A auto-read. In Desktop mode Alt+W/Alt+E are global (helper); otherwise the page handles them while focused.

**Start with Windows** (`src/server/startup.ts`): per-user Run value `Yomiberry` via `reg.exe`, only when started by the tray launcher (`--managed`).

**Look and feel ("study desk")** (`static/style.css`, `app/theme.ts`)
- Light is latte paper and cocoa ink; dark is "ink at night" (near-black, warm grey, cream; no orange or brown). Brick red marks errors and the Lines margin rule; a highlighter marks the hovered word and newest line.
- Corners ≤2px (`--r`), no pills, no blurred shadows (hard offset shadows only). **All colours are tokens**; the dark set exists twice (`:root[data-theme="dark"]` and the Auto copy under `prefers-color-scheme`). Re-run a contrast audit (AA text, 3:1 borders) after touching them.
- The theme (Auto/Light/Dark) is kept in `localStorage` and `config.json` `theme`, so the native popup follows; its palettes in `Theme.cs` **mirror the CSS tokens**.
- Fonts: Noto Serif JP (OFL, `static/fonts/NotoSerifJP-subset.woff2`) for headings, Japanese text and popup entries; Segoe UI for UI text and popup labels. GDI+ can't load woff2 or variable fonts, so the native popup loads `NotoSerifJP-Regular/Bold.ttf` (made by `scripts/make-popup-fonts.py`, needs fonttools; rerun if the woff2 changes) via `Gfx.PrivateFamily`, falling back to Yu Mincho/Segoe UI.
- App-bar mark: a blueberry seen from above (its five-pointed crown; inline SVG in `index.html`, tokens `--berry`, `--berry-core`, `--calyx`, `--mark-shadow`), alone (no wordmark: its name is the tooltip, the taskbar and the page title). The berry is the same bright `#97aef0` (core `#6b81c4`) in both themes, with the ink outline: bright on dark, crisp on light. `static/icon.ico` and `docs/mark.svg` (the README header) are the same drawing, made by `scripts/make-icon.ps1`; change them together.

## Packaging and config

- `release/Yomiberry/`: `Yomiberry.exe` tray launcher (`native/launcher/`, C# 5) and the WebView2 SDK DLLs beside it + `app/` (node.exe, server sources, `static/`, `dist/`, `ocr.ps1`, prebuilt `bin/overlay.exe`, `models/meiki`, pruned production `node_modules`: onnxruntime win32/x64 without `DirectML.dll`; `dxcompiler.dll` stays for WebGPU).
- Launcher: `--data` (default `%APPDATA%\Yomiberry`; a `%APPDATA%\Blueberry` from before the rename is moved there on first start), `--background`, `--quit`; single instance via mutex `BlueberryApp`, events `BlueberryOpen`/`BlueberryQuit` (old names kept on purpose, so a Blueberry.exe and a Yomiberry.exe never run side by side); logs in `<data>\logs\yomiberry.log`. The installer (`installer/yomiberry.iss`, same AppId as Blueberry) is per user, runs `--quit` before upgrades/uninstalls, and on upgrade removes `Blueberry.exe` and its shortcuts and moves a `Blueberry` Run value to `Yomiberry`.
- **App window** (`native/launcher/AppWindow.cs`): the launcher shows the page in its own WebView2 window with no Windows title bar; without the WebView2 runtime it falls back to `msedge --app`. `npm start` (dev) still opens a plain Edge window.
  - The window keeps its normal styles (snapping, animations, resize borders on the left, right and bottom) and drops only the caption, by stretching the client area to the top in `WM_NCCALCSIZE` (keeping the frame's overhang when maximized; none in fullscreen).
  - WinForms sizes windows as if they had a title bar, so `SizeFromClientSize` is overridden and its private `restoredWindowBoundsSpecified` is cleared when maximized or minimized; otherwise every restore grows the window by a title bar. Maximize/minimize from the page go through `ShowWindow`.
  - The page detects `window.chrome.webview` (inline script in `index.html` → `html.own-window`): the app bar gets `app-region: drag` (WebView2 `IsNonClientRegionSupportEnabled`; its buttons and chips are `no-drag`) and shows `#caption`, whose buttons post `minimize` / `maximize` / `close`; the window answers `maximized` / `normal` (`src/web/app/window.ts`).
  - Closing disposes the window and its browser processes; the tray opens a new one. Camera/microphone are allowed for the app's own origin and saved in the profile (`<data>\webview`). Browser shortcuts (F5, Ctrl+F…) are off, new-window links open in the default browser, page fullscreen covers the monitor. Size, position and maximized state are kept in `<data>\window.txt`.
  - SDK DLLs come from `scripts/get-webview2.ps1 [version]` (nuget.org, committed with its `LICENSE.txt`); `scripts/package.ts` references them when compiling and copies them next to `Yomiberry.exe`.
- Server flags: `--data <dir>` (where `config.json`, `data/`, `dict/` live; default the repo root), `--managed` (exit when stdin closes).
- `config.json` (merged over defaults in `src/server/config.ts`): port, openBrowser, ocrLanguage, ocrEngine, ocrDevice, theme, hotkeys, readHeight, freeCursor, describe, anki, dictionary, dicts.
- Dictionaries are not bundled: Jitendex (CC BY-SA 4.0) is downloaded from the Dictionaries panel on first run.

## Contributing

**Before you start**
- Read **What this is**. A change that adds a dependency, a background timer or idle work needs a strong reason and the maintainer's agreement first.
- Keep changes small and focused: one feature or fix per commit.

**Code conventions**
- Follow the existing layout: new endpoints in their feature's `routes.ts`, request/response types in `src/shared/api.ts`, new web code in the matching `src/web/` folder.
- Format with Prettier and keep `npm run typecheck` and `npm run lint` clean.
- UI uses the design tokens, never hard-coded colours or radii. Anything visible in both popups (palettes, tag colours) changes in `style.css` and `Theme.cs` together.
- Settings: one `.row` per control, a short label and short option text that say what it does; a longer explanation goes in a "?" mark (`<button type="button" class="tip" data-tip="…">`), not a paragraph. A section's status is the chip in its heading; its `.note` line shows only when something needs doing.
- Native helper code is C# 5.
- Update this file when behaviour, layout or a convention it describes changes.

**Verifying a change** (there is no test suite)
1. A server left running holds port 7272 and serves stale code; the installed app uses it too. Check with `Get-NetTCPConnection -LocalPort 7272`, and test on another port with scratch data (`--data <scratch dir>`).
2. Start it with `--no-browser`, hit the endpoints with curl, and check the page with headless Edge (`msedge --headless=new --dump-dom http://localhost:<port>/`, or `--remote-debugging-port` to drive it over CDP). The page starts in Desktop mode and asks for the overlay helper, which then takes the global hotkeys from a running Yomiberry: fail `/api/overlay` (CDP `Fetch`) when driving it.
3. OCR worker alone: pipe one base64 PNG per line into `powershell -File native/ocr.ps1 ja`. To compare engines, render synthetic game screens with known text and score character accuracy through `/api/ocr`.
4. Dictionary: a small hand-built Yomitan zip in `dict/` (gitignored); delete it afterwards.
5. Native helper: delete `bin/overlay.exe` so it recompiles, then try it in Desktop mode in both themes. Run `csc` from PowerShell; Git Bash mangles its paths. The popup alone: compile `PopupWindow*.cs`, `LayeredForm.cs`, `Gfx.cs`, `Native.cs`, `Theme.cs`, `Dict.cs` with a tiny `Main` that calls `ShowEntries` off-screen on lookup JSON (merged like the overlay does) and paints `PaintContent` into a PNG (reflection); `static/fonts` must sit at `../static/fonts` from the exe.
   App window: compile `AppWindow.cs` with a tiny `Main` (and a stub `Launcher.ShowError`) against the SDK DLLs and open it on the test server; `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>` lets CDP drive the page. The packaged `Yomiberry.exe` holds the `BlueberryApp` mutex, so it can't run beside an installed copy. Dragging the window needs a real mouse.
6. Anki: a fake AnkiConnect.

**AI-assisted contributions**
- Add a `Co-Authored-By: <agent name> <agent email>` trailer to every commit containing material generated by an AI agent (Claude Code uses `Co-Authored-By: Claude <model> <noreply@anthropic.com>`).
- Keep pull request descriptions brief and state the human contributor's concrete real-world motivation.
- Run the relevant checks above. If one can't be run (no Anki, no capture card, no game), say so and ask the human contributor to run it before opening a pull request.
- Never invent motivations, test results, measurements or citations. Report what was actually run and what failed.

## Planned next steps

Roughly in order: capture one window in Desktop mode; read every monitor; a lower-memory on-disk dictionary index (Jitendex's offset index costs ~500 MB); a capture-card audio buffer; Anki card enrichment from the lookup history; more Yomitan card fields (word audio, pitch accent from a pitch dictionary's term meta banks, sentence furigana, a sentence translation).
