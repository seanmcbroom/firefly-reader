# CLAUDE.md

Guidance for Claude Code (claude.ai/code) and other contributors working in this repository.

## What this is

Yomiberry is a deliberately minimal alternative to GameSentenceMiner for reading Japanese anywhere on screen, games first: OCR (capture card or the Windows desktop), a hover popup dictionary (Yomitan zips; Jitendex is the default, downloaded on first run), Anki mining, Claude card translations and an opt-in Claude tutor. Windows only. **Staying lightweight is the core requirement** (the user left GSM because it was too heavy to run beside 3D games):
- no new runtime dependencies, no Electron, bundlers or heavy frameworks;
- no background polling or idle CPU work: everything is event driven. The one exception is recording game audio for card clips (`{sentence-audio}`): only while a card field uses it, into a 60 s ring in memory;
- the one ML runtime, `onnxruntime-node` (MeikiOCR), is loaded lazily and touches the GPU only when Settings > Text reader > Runs on is GPU;
- the packaged app's window is WebView2 (the Edge engine Windows ships), hosted by the tray launcher; the only addition is Microsoft's ~0.9 MB SDK DLLs (`native/launcher/webview2/`).

Features are added in small iterations.

## Commands

- `npm start`: compiles the web client, then runs the server (`-- --no-browser` skips the Edge window).
- `npm run build`: `tsc -p src/web` into `dist/`.
- `npm run typecheck`: both TS projects (server + shared, browser + shared).
- `npm run lint` / `npm run lint:fix`: type-aware typescript-eslint with Prettier (`.prettierrc`: 80 columns, single quotes, trailing commas).
- `npm run package`: builds `release/Yomiberry/`, the portable zip and (if Inno Setup 6 is found) the installer into `releases/`.

There is no test suite; see **Verifying a change**.

## Architecture

Four parts: a local Node HTTP server (`127.0.0.1:7272`), one page opened as an Edge `--app` window, a long-lived PowerShell OCR worker, and (Desktop mode only) a native overlay helper.

**TypeScript setups**
- **Server** (`src/server`) runs as `.ts` through Node's type stripping, no build. So `erasableSyntaxOnly`: no enums, namespaces or constructor parameter properties; imports use `.ts` extensions.
- **Browser** (`src/web`, own `tsconfig.json`) compiles with `tsc` to native ES modules in `dist/`; `rewriteRelativeImportExtensions` turns `.ts` imports into `.js`.
- **Shared types** in `src/shared/api.ts`: server handlers and the client's `getJson<T>()` calls must match them.

**Layout** (grouped by feature; each feature owns its routes)
- `src/server/`: `main.ts` is the composition root; `config.ts`, `events.ts`; features `ocr/`, `dictionary/`, `anki/`, `lookups/`, `claude/` (key, client, translations), `tutor/`, `overlay/`; `http/` (server, context, `app-routes.ts` for status, about, events, hotkeys, theme). **Third-party code, fonts or models added to the app go in the Credits sheet (`static/index.html`) and `scripts/package.ts`'s NOTICES.txt.**
- **Routes**: each feature's `routes.ts` exports a `Routes` table keyed `"METHOD /path"`; add a new table to `createServer(...)` in `main.ts`. Duplicate keys throw at startup.
- `src/web/`: `main.ts` only builds and wires. `app/` page controllers, `capture/` (also the tutor's panel over the video), `text/` (`jp-block.ts`, hover `popup.ts`, `entry.ts`, `pos.ts`, `pitch.ts`), `panes/`, `panels/` sheets (each calls `registerSheet`; `sheets.ts` keeps one open), `lib/` (`tip.ts`).
- `native/`: `ocr.ps1` (WinRT OCR worker), `overlay/` (C# helper, one class per file; `Program` and `PopupWindow` are partial classes split by concern), `launcher/`.
- Static serving: `/` → `static/`, `/dist/` → compiled client.
- `docs/`: the README's images, not packaged.
- Server→page notifications go through `GET /api/events` (SSE, `ServerEvent` in `api.ts`).

**OCR** (`src/server/ocr/`; `config.json` `ocrEngine`, switched live through `OcrManager`; both engines implement `OcrEngine`)
- The page crops the region from `<video>` (upscaled to ≥240 px tall) and `POST /api/ocr`s a PNG.
- **windows** (default): base64 over stdin to `native/ocr.ps1` (WinRT `Windows.Media.Ocr`, PowerShell 5.1); one result line per request, matched FIFO. The server strips spaces between CJK characters (`cleanLine`) and makes per-character boxes (`lineChars`). Can't be stopped part way.
- **meiki**: line detector + character recognizer trained on game text, ONNX Runtime; horizontal text only, lines over 40 chars are read in overlapping pieces. Models (~31 MB, LGPL-3.0) are committed in `models/meiki/` and packaged; if they are missing, `POST /api/ocr/models` downloads them from Hugging Face. Device is `config.json` `ocrDevice`:
  - `cpu` (default): ~4 threads.
  - `gpu`: the **WebGPU** provider (Dawn on D3D12, needs `dxcompiler.dll`). **Not DirectML**: with these models it finds no lines and misreads characters. A GPU that can't start falls back to the CPU (`gpuFallback`). A GPU read over 15 s is taken as stuck: it fails and MeikiOCR moves to the CPU.
  - A read is one detection pass plus recognition of every line in batches (8 CPU, 32 GPU), checking its `AbortSignal` between batches and answering `CANCELLED`.

**Dictionary** (`src/server/dictionary/`)
- `zip.ts`: minimal reader (stored + deflate, no zip64).
- Each zip in `dict/` is converted once, in a worker (`build.ts`), into `dict/.cache/<name>/` (`entries.jsonl` + offset `index.json`, `meta.json`, `media/`); only the key → offset index stays in memory. Entries carry opaque `src` refs that `Dictionary.originals()` reads back for Anki. Rebuilt when the zip changes or `CACHE_VERSION` is bumped (**bump it whenever the cache format changes**).
- **Jitendex** (`jitendex.ts`): structured content is parsed by its `data-sc-content` names into `DictSense`s and `DictForms`, with tag codes resolved at lookup from `meta.json`; pictures are copied to `media/` and served by `GET /api/dicts/media`. A dictionary without that structure is flattened to text. Every entry also carries plain `glosses` (used by history, other dictionaries and Anki's fallback).
- **Drop-downs** (cache v10): in a dictionary without Jitendex's structure (Bunpro), `<details>` blocks are lifted into `d` (`DictBlock`) and shown as a closed row that opens on click in both popups. Anki is unaffected.
- **Order and on/off** (`POST /api/dicts/order`, `config.json` `dicts`: `[{ id, enabled }]`, unlisted = on and last): lookups list each step in dictionary order, then by the dictionary's own score; caps count per dictionary (6 exact, 10 in all). A dictionary that is off is not loaded (not at startup either); toggling one that is building answers 409.
- **Furigana and pitch**: `toEntry` adds `furigana` (`src/shared/furigana.ts`, shared with Anki) and `pitch`. A pitch dictionary has only `term_meta_bank_*` rows; `build.ts` stores them in `pitch.json`, matched by term + reading. Drawn by `text/pitch.ts` and `PopupWindow.Pitch.cs`.
- Popup content and size come from Settings > Dictionary popup (`config.json` `dictionary`); `trimForDisplay()` strips what is off and a `dict-settings` event refreshes the page.
- **Default dictionary and updates** (`remote.ts`, `src/server/download.ts`): `POST /api/dicts/jitendex` downloads the latest Jitendex zip; `POST /api/dicts/update?id=` checks a dictionary's `indexUrl` (https only) and rebuilds if newer. Only on a click: no background checks.
- **Redirects** (search-only spellings, old kanji) are stored as `to`/`tr` and replaced at lookup by their target, noting the form as `via`.
- `lookupExact(term, reading?)` serves clicks on cross-references.
- Lookup: longest prefix match up to 12 chars; an exact match wins, else `deinflect.ts` (Yomitan-style rules, up to 6 steps) proposes forms kept only if an entry with a matching word class exists.
- `merge.ts` merges same headword+reading entries across dictionaries into `sections` (native popup only); two Jitendex entries with different `seq` stay apart.

**Popups**
- Page: `jpBlock()` renders one `<span>` per character; `popup.ts` listens to document mouseover, caches lookups. Pinned until a click outside or Esc.
- Placement (both popups: page `#place`, native `ShowEntries`): below the word when ~200 px fit there, else above if there is more room; capped to that room (it scrolls), never over the word.
- Size: the text size scales the whole popup. Page: content sits in `.pz` with `zoom: var(--popup-size)` while `#popup` itself is not zoomed (so `#place()` measures page pixels). Native: `popupStyle` sets `u = Gfx.Ui() × size` (every length in `PopupWindow*.cs` goes through `u`).
- Tag chips use Jitendex's colours in both themes: `--tag-*`/`--on-tag` in CSS, `Palette.Tag*` in `native/overlay/Theme.cs`. **Keep the pairs in step.**
- Jitendex entries are drawn by page `entry.ts` and native `PopupWindow.Senses.cs` with the same parts (badges, group chips, numbered senses, boxes, forms table). A click on a See also/Antonym term shows that word with a "← word" back row; such entries aren't counted as lookups and their cards get no sentence or screenshot. Native: no furigana on examples, no pictures (GDI+ has no AVIF); `Flow()` draws each run's part of a line as one string.

**Desktop mode** (`native/overlay/`, `src/server/overlay/`)
- Choosing "Desktop" calls `POST /api/overlay`, which compiles the helper with Windows' `csc.exe` into gitignored `bin/overlay.exe` if needed and spawns it. A server started by the tray launcher (`--managed`) also starts it at launch. JSON lines over stdin/stdout, protocol documented at the top of `Program.cs`.
- **Hold to read** (Alt+E): captures the screen under the cursor (or a `readHeight` strip) as raw gray in a temp file (`%TEMP%\yomiberry-<pid>-<seq>.gray`; the server reads and deletes it) with a `seq` (late answers are dropped), shows hover boxes until release. Released early, it sends `ocrCancel`. `RegisterHotKey` only reports presses, so it polls `GetAsyncKeyState` every 30 ms **only while held**; hover follows raw mouse input (`RawMouse.cs`), registered only while held.
- **Lookup popup**: a per-pixel-alpha GDI+ window, DPI-scaled, themed like the page. Pinned until the next lookup, a click outside or a new key press. Toasts reuse it.
- **No low-level hooks** (`WH_MOUSE_LL`/`WH_KEYBOARD_LL`): a busy UI thread stuttered the cursor system-wide. `RawMouse` uses `WM_INPUT` with `RIDEV_INPUTSINK` on a message-only window. A click's `WM_INPUT` arrives before the clicked window's own `WM_LBUTTONDOWN`, so a click on the popup is tested against its bounds first.
- **Text selection** (`PopupWindow.Select.cs`): every string goes through `Txt()`, which records it; a drag highlights the span and copies it on release. Chips, numbers, pitch morae and stamps use plain `DrawString` so they aren't copied.
- **Free cursor** (`InputShield.cs`, `freeCursor` `auto`|`always`|`off`): a 1%-opacity topmost window takes focus while reading so the cursor is free in games that capture it. Borderless/windowed only; tested against a fake window, not a real game.
- **Tutor panel** (`TutorWindow.cs`, tutor mode): a GDI+ panel like the popup (same faces, palette and text size) against the right edge of the screen the key was pressed on, filled in from `tutorText` as the answer streams; up to 80% of the screen tall, then it scrolls. It closes on the tutor key (named in its corner, for games that hold the cursor) or its ×. It is left out of the capture exclusion and not hidden for a read, so hold to read looks up its Japanese, and it is raised over the free cursor's shield.
- `SetWindowDisplayAffinity` fails here (error 8); nothing relies on it.
- **C# 5 only** (.NET Framework `csc.exe`): no string interpolation, `?.` or expression-bodied members.

**Lookups** (`src/server/lookups/`, `panes/lookups.ts`): a popup up ~0.7 s counts once per headword (same word within 3 s ignored), stored in `data/lookups.json`, shown in the Lookups tab.

**Anki** (`src/server/anki/`): AnkiConnect (`http://127.0.0.1:8765`, v6, plain `fetch`). `config.json` `anki`: deck, note type, a template per field, tags, duplicates. Once configured, entries get a **+**; adding sends the entry, the sentence (stacked OCR lines cut at 。！？, match in `<b>`), a screenshot and (when a field uses it) a clip. Untestable without Anki: use a fake AnkiConnect.
- Tokens use Yomitan's names: `{expression}`, `{reading}`, `{furigana}`, `{furigana-plain}`, `{kanji}`, `{glossary}`, `{glossary-brief}`, `{glossary-first}`, `{sentence}`, `{sentence-plain}`, `{screenshot}`, `{dictionary}`; ours: `{sentence-translation}`, `{sentence-audio}`. Tokens are worked out only when a template uses them; `canAdd` never reads a zip.
- **Card clips** (`{sentence-audio}`, `[sound:yomiberry_<id>.wav]`): the game's audio for the read the word came from, as WAV (16-bit mono 16 kHz, `src/shared/wav.ts`; plays in every Anki, ~0.4 MB per 13 s). `ankiState()`'s `clip` (status, settings, the `anki` event, the helper's `ankiConfig`) is true only while a field uses the token, and only then is anything recorded. No word audio: dictionaries carry none, and the user doesn't want JapanesePod101.
  - Desktop: `GameAudio.cs` records the default playback device (WASAPI loopback, Core Audio COM interop) on its own thread, padding silence by the clock (loopback sends nothing while nothing plays), following a default-device change. Each read's clip is the 10 s before it and the 3 s after, cut by a one-shot timer; a card added sooner waits. It reaches the server as `%TEMP%\yomiberry-<pid>-<seq>.pcm` (`overlay/helper-files.ts`).
  - Capture card: `capture/game-audio.ts` opens the card's own audio input (same `groupId` as its video, else the same USB id in the label; echo cancellation and levelling off) into an AudioWorklet ring (`capture/audio-tap.ts`, muted). `capture/clips.ts` fits a clip to each read: auto-read reads a line as it appears, so from the line's first change to the next line (≤20 s) or to the add; a read by hand gets 10 s before + 3 s after. Old Lines-pane lines get none (nor a screenshot). No matching input: a flash and the Anki note say so.
- **Sentence translation** (`claude/translate.ts`, `config.json` `translate`: model, effort, prompt): `{sentence-translation}` asks Claude while the card is added, only when a template uses it and a key is set (none: the field stays empty). The last 50 sentences are cached, so cards from one line cost one call. If Claude fails, the card is still added without it, and `POST /api/anki/add` (helper: `ankiResult`) returns a `warning`, shown under the entry (page `.anki-err.warn`, native in `Muted`); the server log gets the reason with the SDK's own message (`[translate] failed, …`).
- `{glossary}` (`glossary.ts`) is Yomitan's `yomitan-glossary` markup rendered from the dictionary's own structured content, with the zip's `styles.css` scoped per dictionary. Pictures are stored in Anki as `yomitan_dictionary_media_<sha1>.<ext>` so Yomitan's files are reused. Without readable rows it falls back to the plain gloss list.
- **Glossary backfill** (Settings > Anki; `Anki.backfillPreview()`/`backfill()`, `POST /api/anki/backfill/preview` and `/backfill`, `anki-backfill` SSE event): rebuilds glossary fields of old cards. It only looks at notes with the card note type **and every card tag** (no tags set = nothing runs), matches by `{expression}` and `{reading}` against `lookupExact`, replaces **every** field whose template uses a `{glossary…}` token, and skips (never blanks) a note whose glossary would be empty. The page shows counts and a data-loss warning first. Tested only against a fake AnkiConnect.

**Claude** (`src/server/claude/`): the API key and `client.ts`, shared by translations and the tutor (`clientFor()`, `fallbackParams()`: `server-side-fallback-2026-07-01` / `fallbacks: 'default'`, left out for Haiku, which has no fallback; the short error `reason()`). Key routes: `GET/POST /api/claude/key`. The API key lives in `<data>/data/anthropic-key`, **never in `config.json`**; it beats `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`, is checked with `models.retrieve` (against the tutor's model when tutor mode is on, else the translations'), and the page only sees `{ source, hint }`.

**Tutor mode** (`src/server/tutor/`, `config.json` `tutor`; replaced the scene description): **opt-in**. Off by default even with a key; until it is on with a key (`Tutor.on`), the page shows nothing about it (`body.no-tutor`, `.tutor-only`: the dock button, the Desktop hint, the hotkey row, the Tutor tab) and the helper gets the tutor key as `""` and leaves it unregistered, so games keep Alt+W.
- The tutor key toggles: closed, it asks about the screen (a JPEG, long edge ≤1568 px, when `screenshot`) and the last `lines` lines read (capture card: the Lines pane; Desktop: the last 10 distinct hold-to-read texts, `Overlay.#recent`), with the chosen master prompt as `system`; open, it closes the answer, and an unfinished answer is stopped (`Tutor.cancel`, the request is aborted).
- `Tutor.ask` streams (`client.beta.messages.stream`), one answer at a time, passing the text on at most every 150 ms: the `tutor` SSE event (page) and `tutorText` (helper). The last 20 answers of the session stay in memory for the Tutor tab (`GET /api/tutor`); nothing is saved. Failures are logged (`[tutor] failed, …`).
- Shown in: the page's panel over the video (`capture/tutor-panel.ts`, `#tutor` in `#stage`, fullscreen too, `jpBlock` so words can be looked up; Esc closes the popup first, then it); the Tutor tab (`panes/tutor.ts`, all answers, Desktop's too); Desktop's `TutorWindow.cs` (see Desktop mode).
- Settings > Claude (`panels/tutor-settings.ts`, `GET/POST /api/tutor/settings`, every field checked; `tutor-state` event on any change, key changes included): the switch, then several master prompts (built-ins in `tutor/defaults.ts` can be reset; ask for plain text, the native panel shows no formatting), model, effort, answer length (`maxTokens`), and what is sent. Every change saves at once, queued one after the other.
- A `config.json` with the old `describe` section and no `tutor` gets tutor mode on, with that prompt as "My prompt" (`tutorSettings()`); the old section is left in place.

**Sources and hotkeys**: the page starts in Desktop mode; capture cards (`getUserMedia`) are listed after. Each camera keeps its region in `localStorage` `region:<sourceId>`. Hotkeys (`panels/keys.ts`, `/api/hotkeys`, `config.json` `hotkeys`): Alt+Q read, Alt+W the tutor (action `describe`, the scene description's name; only while tutor mode is on), Alt+E hold to read, Alt+R region, Alt+A auto-read. In Desktop mode Alt+W/Alt+E are global (helper); otherwise the page handles them while focused.

**Start with Windows** (`src/server/startup.ts`): per-user Run value `Yomiberry` via `reg.exe`, only when started by the tray launcher (`--managed`).

**Look and feel ("study desk")** (`static/style.css`, `app/theme.ts`)
- Themes: Light (white paper, graphite ink), Cocoa (latte paper, cocoa ink), Dark ("ink at night": no orange or brown), Hanami (cherry blossom pink, plum ink), Auto (Light/Dark by system). Kept in `localStorage` and `config.json` `theme`, so the native popup follows; `Theme.cs` palettes **mirror the CSS tokens**. Brick red marks errors; a highlighter marks the hovered word and newest line.
- Corners ≤2px (`--r`), no pills, no blurred shadows. **All colours are tokens**; the dark set exists twice (`:root[data-theme="dark"]` and the Auto copy under `prefers-color-scheme`). Re-run a contrast audit (AA text, 3:1 borders) after touching them.
- Fonts: Noto Serif JP (OFL, `static/fonts/NotoSerifJP-subset.woff2`) for headings, Japanese text and popup entries; Segoe UI for UI text. GDI+ can't load woff2, so the native popup loads `NotoSerifJP-Regular/Bold.ttf` (made by `scripts/make-popup-fonts.py`, needs fonttools; rerun if the woff2 changes), falling back to Yu Mincho/Segoe UI.
- App-bar mark: a blueberry seen from above, the same `#97aef0` in every theme. `static/icon.ico` and `docs/mark.svg` are the same drawing, made by `scripts/make-icon.ps1`; change them together.

## Packaging and config

- `release/Yomiberry/`: `Yomiberry.exe` tray launcher (`native/launcher/`, C# 5) with the WebView2 SDK DLLs beside it + `app/` (node.exe, server sources, `static/`, `dist/`, `ocr.ps1`, prebuilt `bin/overlay.exe`, `models/meiki`, pruned production `node_modules`; `DirectML.dll` removed, `dxcompiler.dll` kept).
- Launcher flags: `--data` (default `%APPDATA%\Yomiberry`; an old `%APPDATA%\Blueberry` is moved there on first start), `--background`, `--quit`. Single instance via mutex `BlueberryApp` and events `BlueberryOpen`/`BlueberryQuit` (old names kept on purpose, so Blueberry.exe and Yomiberry.exe never run side by side). Logs in `<data>\logs\yomiberry.log`. The installer (`installer/yomiberry.iss`, same AppId as Blueberry) is per user, runs `--quit` before upgrades/uninstalls, and on upgrade removes Blueberry's exe and shortcuts and moves its Run value.
- **App window** (`native/launcher/AppWindow.cs`): WebView2 with no Windows title bar (falls back to `msedge --app` without the runtime); `npm start` still opens a plain Edge window.
  - It keeps its normal styles and drops only the caption by stretching the client area in `WM_NCCALCSIZE`. `SizeFromClientSize` is overridden and `restoredWindowBoundsSpecified` cleared when maximized or minimized, or every restore grows the window by a title bar.
  - The page detects `window.chrome.webview` (→ `html.own-window`): the app bar becomes the drag region and shows `#caption`, whose buttons post `minimize`/`maximize`/`close` (`src/web/app/window.ts`).
  - Camera/microphone are allowed for the app's origin and saved in `<data>\webview`; browser shortcuts are off; new-window links open in the default browser. Size, position and maximized state are kept in `<data>\window.txt`.
  - SDK DLLs come from `scripts/get-webview2.ps1 [version]` (nuget.org, committed with its `LICENSE.txt`).
- Server flags: `--data <dir>` (where `config.json`, `data/`, `dict/` live; default the repo root), `--managed` (exit when stdin closes).
- `config.json` (merged over defaults in `src/server/config.ts`): port, openBrowser, ocrLanguage, ocrEngine, ocrDevice, theme, hotkeys, readHeight, freeCursor, tutor, translate, anki, dictionary, dicts.
- Dictionaries are not bundled: Jitendex (CC BY-SA 4.0) is downloaded on first run.
- **Releases** (`.github/workflows/release.yml`): a push to `main` that changes `package.json` creates the tag `v<version>` if missing; a new tag builds on `windows-latest` (typecheck, lint, `npm run package`) and publishes a GitHub Release. To release: bump `version` in `package.json` (and the lockfile) and push to `main`. Untested until it has run on GitHub.

## Contributing

Follows `.github/CONTRIBUTING.md`.

- Fork and PR workflow. Keep each PR focused on one change; split large changes into several PRs, and for major changes open a discussion in the **Issues** tab first. A project manager reviews every PR before it merges.
- Commit messages use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) (`feat:`, `fix:`, `docs:`, `refactor:`…).
- Code is TypeScript and properly typed; keep `npm run typecheck` and `npm run lint` clean (Prettier formatting).
- Read **What this is** first: a change that adds a dependency, a background timer or idle work needs a strong reason and the maintainer's agreement first.
- Follow the existing layout: new endpoints in their feature's `routes.ts`, request/response types in `src/shared/api.ts`, new web code in the matching `src/web/` folder.
- UI uses the design tokens, never hard-coded colours or radii. Anything visible in both popups changes in `style.css` and `Theme.cs` together.
- Settings: one `.row` per control with a short label and short option text; a longer explanation goes in a "?" mark (`<button type="button" class="tip" data-tip="…">`). A section's status is the chip in its heading; its `.note` line shows only when something needs doing.
- Native helper code is C# 5.
- Update this file when behaviour, layout or a convention it describes changes.

**AI-assisted contributions**
- Add a `Co-Authored-By: <agent name> <agent email>` trailer to every commit containing AI-generated material (Claude Code: `Co-Authored-By: Claude <model> <noreply@anthropic.com>`).
- Keep PR descriptions brief and state the human contributor's concrete real-world motivation.
- Run the relevant checks below. If one can't be run (no Anki, no capture card, no game), say so and ask the human contributor to run it before opening a PR.
- Never invent motivations, test results, measurements or citations.

## Verifying a change

1. A server left running holds port 7272 and serves stale code (the installed app uses it too). Check with `Get-NetTCPConnection -LocalPort 7272`, and test on another port with scratch data (`--data <scratch dir>` plus a `config.json` with `port`).
2. Start it with `--no-browser`, hit endpoints with curl, and check the page with headless Edge (`msedge --headless=new --dump-dom http://localhost:<port>/`, or `--remote-debugging-port` to drive it over CDP). The page asks for the overlay helper, which takes the global hotkeys from a running Yomiberry: fail `/api/overlay` (CDP `Fetch`) when driving it.
3. OCR worker alone: pipe one base64 PNG per line into `powershell -File native/ocr.ps1 ja`. To compare engines, render synthetic game screens with known text and score accuracy through `/api/ocr`.
4. Dictionary: a small hand-built Yomitan zip in `dict/` (gitignored); delete it afterwards.
5. Native helper: delete `bin/overlay.exe` so it recompiles, then try Desktop mode in every theme. Run `csc` from PowerShell; Git Bash mangles its paths. The popup alone: compile `PopupWindow*.cs`, `LayeredForm.cs`, `Gfx.cs`, `Native.cs`, `Theme.cs`, `Dict.cs` with a tiny `Main` that calls `ShowEntries` off-screen and paints `PaintContent` into a PNG (reflection); `static/fonts` must sit at `../static/fonts` from the exe. App window: compile `AppWindow.cs` with a tiny `Main` (and a stub `Launcher.ShowError`) against the SDK DLLs; `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>` lets CDP drive the page. The packaged `Yomiberry.exe` can't run beside an installed copy (mutex). Dragging the window needs a real mouse.
6. Anki: a fake AnkiConnect. Claude calls (translations, the tutor): point `ANTHROPIC_BASE_URL` at a fake Messages API, no cost; for the tutor it must answer `stream: true` with server-sent events (`message_start`, `content_block_delta` text deltas, `message_delta`, `message_stop`). The Desktop tutor: run the real `Overlay` and `Tutor` from a script with `root` set to a scratch folder holding a scratch-built `bin/overlay.exe` and `static/fonts` (no `native/`, so nothing compiles and the running app's `bin/overlay.exe` is left alone), a spare tutor key (Alt+W belongs to the running Yomiberry) pressed with `keybd_event`, and screenshots of the screen's right edge. `TutorWindow` alone: an off-screen `Open`/`Update` and `PaintTitle`/`PaintBody` into a PNG (reflection), like the popup.
7. Card clips: `GameAudio.cs` alone with a tiny `Main` that plays a known tone (`System.Media.SoundPlayer`) and checks where it lands in a `Clip`. The page: headless Edge with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-video-capture=<.mjpeg of Japanese text> --use-file-for-fake-audio-capture=<.wav>`; Edge's fake audio inputs share no `groupId` with its fake camera, so give one the camera's (`Page.addScriptToEvaluateOnNewDocument` wrapping `enumerateDevices`).

## AI-assisted contributions
- Add a `Co-Authored-By: <agent name> <agent email>` trailer to every commit containing material generated by an AI agent (Claude Code uses `Co-Authored-By: Claude <model> <noreply@anthropic.com>`).
- Keep pull request descriptions brief and state the human contributor's concrete real-world motivation.
- Keep each PR focused on a specific change whenever possible.  
- Use Conventional Commits for commit messages to maintain a clear history.
- Run the relevant checks above. If one can't be run (no Anki, no capture card, no game), say so and ask the human contributor to run it before opening a pull request.
- Never invent motivations, test results, measurements or citations. Report what was actually run and what failed.
## Planned next steps

Roughly in order: capture one window in Desktop mode; read every monitor; a lower-memory on-disk dictionary index (Jitendex's offset index costs ~500 MB); Anki card enrichment from the lookup history; more Yomitan card fields (word audio, sentence furigana).
