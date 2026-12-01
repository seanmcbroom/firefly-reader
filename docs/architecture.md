# Architecture

Firefly Reader is a popup dictionary for Japanese anywhere on a Windows screen. It reads the screen with OCR, looks the
pointed-at word up in Yomitan dictionaries, and can add it to Anki. It is built to sit beside a 3D game: nothing runs while
idle, and nothing heavy is loaded unless it is used.

## The processes

```
 Firefly.exe  (tray launcher, C#: native/launcher)
   │ starts, and stops by closing its stdin
   ▼
 node.exe src/server/main.ts   ── HTTP on 127.0.0.1:7272 ──  the page (static/ + dist/), in the app window (WebView2)
   │                                                          or an Edge --app window (npm start)
   ├── powershell native/ocr.ps1     the Windows OCR worker (one per server; JSON lines)
   ├── MeikiOCR                      in-process (onnxruntime-node, loaded only while in use; the default)
   ├── worker thread build.ts        converting a dictionary zip into its cache (only while one is added)
   └── bin/overlay.exe               Desktop mode's helper, C# (native/overlay; JSON lines)
                                     global hotkeys, screen capture, the hover layer, the native popups
```

- **The server** (`src/server/`, TypeScript run as is by Node's type stripping) owns everything with state: the config,
  the dictionaries, the OCR engines, the lookup history, Anki and Claude calls. The page and the helper are both its
  clients.
- **The page** (`src/web/` compiled to `dist/`, plus `static/`) is the window: the capture-card video and its text, the
  Lines and Lookups tabs, and the sheets (Dictionaries, Settings, Hotkeys, Credits). It talks to the server over HTTP and
  hears about changes over server-sent events (`GET /api/events`).
- **The overlay helper** (`native/overlay/`, compiled by Windows' own `csc.exe` into `bin/overlay.exe`) does what a web
  page can't: global hotkeys, reading the whole screen, drawing over other programs. It runs only in Desktop mode, and
  speaks JSON lines with the server over stdin/stdout ([desktop-mode.md](desktop-mode.md)).
- **The tray launcher** (`native/launcher/`, only in the packaged app) starts the server hidden, logs its output, shows the
  tray icon and opens the app window ([packaging.md](packaging.md)).

## Startup and shutdown

`src/server/main.ts` is the composition root:

1. Works out `ROOT` (the app files) and `DATA` (the user's data: `--data <dir>`, else the repo root in a checkout) and loads
   `config.json` (`config.ts`).
2. Builds the services: `OcrManager` with both engines (starts the configured one), `Events`, `Dictionary` (loads the zips
   in `dict/` one after another, in the saved order), `LookupStore`, `Anki`, `ApiKeyStore`, `Startup`, `Overlay`.
3. Wires what the services report to the event stream: the OCR state (`ocr`), the dictionaries (`dict`), each counted
   lookup (`lookup`). The dictionary order is saved through `saveConfig`.
4. Starts the HTTP server with every feature's route table. When it listens it prints `Firefly running at <url>` (the tray
   launcher waits for that line), starts the overlay helper if the launcher started it (`--managed`: there may be no window
   to ask for it), and opens an Edge `--app` window unless `openBrowser` is off or `--no-browser` is given.

Shutdown (SIGINT, SIGTERM, or the launcher closing stdin) flushes the lookup history, stops the helper (it exits when its
stdin closes) and the OCR engines.

## The main flows

### Desktop mode: hold to read

1. The helper registered the hold key (Alt+E) with `RegisterHotKey`. On the press it captures the screen under the cursor:
   in a game the whole screen, on the desktop a strip through the cursor (Settings > Hold to read > Desktop area), and a
   column too with vertical text on. It writes each part as raw 8-bit gray to `%TEMP%\firefly-<pid>-<n>.gray` and sends
   `{type:"ocr", seq, frames}`. A game that captures the mouse loses focus to an invisible window meanwhile (free cursor).
2. The server reads and deletes the frames, runs the OCR engine on each (cancelled if the key goes up first: `ocrCancel`),
   and answers `{type:"boxes", seq, lines}`: one box per character, in pixels of the screen.
3. The helper shows an invisible layer of hover boxes over the text while the key is down. Raw mouse input tells it where
   the cursor is; on a new character it sends `{type:"lookup", id, q}` with the text from there on.
4. The server looks the text up (`popupEntries` in `dictionary/display.ts`, merged by headword) and answers
   `{type:"lookupResult", id, length, entries}`. The helper marks the word and shows the popup beside it.
5. If that popup stays up 700 ms the helper sends `{type:"seen", …}`; the server counts it (`LookupStore`) and the page's
   Lookups tab updates through a `lookup` event.

Holding the key over a popup instead looks up the Japanese inside it, in a nested popup ([popups.md](popups.md)).

### Capture card

1. The page shows the card with `getUserMedia`. The user drags a text region over the video once (saved per card).
2. Alt+Q (or Auto-read, when the region's text has changed and settled) crops the region from the video, upscales it to at
   least 240 px high (160 for Auto-read), and `POST /api/ocr`s it as a PNG.
3. The answer becomes a line in the Lines tab (`jpBlock`: one `<span>` per character) and an invisible copy laid over the
   video, hoverable while the hold key is down.
4. Hovering a character asks `GET /api/lookup?q=…` and shows the page's popup; 700 ms later it `POST /api/lookups`.

### Adding a card to Anki

The **+** on an entry sends the entry, the sentence it was read in and a screenshot (`POST /api/anki/add`, or the helper's
`{type:"anki"}`). The server fills the note's field templates (`{expression}`, `{glossary}`, `{sentence}`…), stores the
pictures through AnkiConnect, then adds the note ([anki.md](anki.md)). The **+** then becomes an arrow that shows the card in
Anki's browser (`POST /api/anki/open`, the helper's `{type:"ankiOpen"}`).

### Describing a scene

Alt+W in Desktop mode: the helper captures the screen as a JPEG (`{type:"describe"}`), the server asks Claude with the last
text read, and the answer reaches the page's Scene notes as a `scene` event. With a capture card the page sends the frame
itself (`POST /api/describe`). Without an API key everything about it is hidden.

### Adding a dictionary

A zip dropped on the Dictionaries sheet is streamed to `dict/<name>` (`POST /api/dicts?name=`), then converted in a worker
thread into its cache. Progress and the new list come back as `dict` events ([dictionary.md](dictionary.md)).

## The source

```
src/server/        the server (Node 24 runs the .ts files as they are)
  main.ts            composition root
  config.ts          config.json: defaults, loading, saving
  events.ts          the event stream (SSE)
  files.ts           JSON files: read, write atomically
  jsonl.ts           child processes that speak JSON lines
  download.ts        big downloads with progress
  startup.ts         Start with Windows (the Run key)
  http/              the HTTP server, the route context, request validators, app-wide routes
  ocr/               the engines (windows.ts, meiki.ts), OcrManager, images, routes
  dictionary/        zip reader, Yomitan format, cache build, lookup, deinflection, Jitendex parsing, merging, routes
  lookups/           the lookup history and its routes
  anki/              AnkiConnect client, the Yomitan glossary, routes
  describe/          Claude scene descriptions, the API key, routes
  overlay/           the overlay helper: compiling, running, its messages, routes
src/shared/        types and helpers both sides use: api.ts (every request and response), html.ts, tags.ts, furigana.ts
src/web/           the page, compiled by tsc into dist/
  main.ts            builds and wires everything
  app/               page-level controllers: reader, sources, status bar, tabs, theme, window buttons, hotkeys
  capture/           the video, the text region, auto-read, the hoverable text over the video
  text/              hoverable Japanese (jp-block), the popup, an entry's HTML, pitch accent
  panes/             the Lines and Lookups tabs, scene notes
  panels/            the sheets: dictionaries, hotkeys, credits, settings/ (one module per section)
  lib/               util (requests, chips, storage), tooltips
static/            index.html, style.css, fonts, the icon
native/overlay/    the Desktop mode helper (C# 5)
native/launcher/   the tray launcher and app window (C# 5), the WebView2 SDK DLLs
native/ocr.ps1     the Windows OCR worker (PowerShell 5.1)
models/meiki-desktop/  MeikiOCR's models, trained in the meikiocr lab (committed, ~19 MB; the third reads vertical text)
scripts/           packaging, the icon, the popup fonts, the WebView2 SDK
installer/         the Inno Setup script
docs/              these pages and the README's images (not packaged)
```

### Two TypeScript setups

- **Server and shared** (`tsconfig.json`): never compiled; Node strips the types. So only erasable syntax (no enums,
  namespaces or constructor parameter properties: `erasableSyntaxOnly`), and imports name the `.ts` file.
- **The page** (`src/web/tsconfig.json`): `tsc` compiles it to native ES modules in `dist/`;
  `rewriteRelativeImportExtensions` turns its `.ts` imports into `.js`. It includes `src/shared/`.

`npm run typecheck` checks both. The page and the server share their request and response types through
`src/shared/api.ts`.

## The data folder

`--data` (the packaged app passes `%APPDATA%\Firefly`; a checkout uses the repo root) holds:

| Path | What |
| --- | --- |
| `config.json` | settings ([config.md](config.md)); gitignored in a checkout |
| `data/lookups.json` | the lookup history |
| `data/anthropic-key` | the Claude API key saved from Settings (never in config.json) |
| `dict/*.zip` | installed dictionaries; `dict/.cache/<name>/` their caches |
| `logs/firefly.log`, `window.txt`, `webview/` | the packaged app only: the server's log, the window's position, WebView2's profile |

## What "lightweight" means here

It is the project's first requirement: the reason it exists is that the alternative was too heavy to run beside games.

- No polling, no timers while idle. Everything is an event: a hotkey, a click, an SSE message, a video frame. The helper
  polls the key state only while a key is held, and watches raw input only while something needs it.
- The heavy parts load only when used: `onnxruntime-node` when MeikiOCR is chosen, the GPU only when it is set to run there,
  a dictionary's index only when it is turned on, the overlay helper only in Desktop mode.
- No Electron, bundler or framework. The window is WebView2, which Windows already has.
- New dependencies, background work or idle CPU use need a strong reason and the maintainer's agreement.
