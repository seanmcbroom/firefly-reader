# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Blueberry is a deliberately minimal alternative to GameSentenceMiner, for learning Japanese from console games played through a capture card. It targets Windows only. Keeping it lightweight is a core requirement. The user left GSM because it was too bloated to run alongside 3D games, so:
- avoid new runtime dependencies,
- avoid background polling or idle CPU work,
- avoid heavy frameworks (no Electron, bundlers or ML runtimes).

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
- Test the OCR worker on its own by piping one base64 PNG per line into `powershell -File scripts/ocr.ps1 ja`.
- Dictionary lookups can be tested with a small hand-built Yomitan zip placed in `dict/` (the folder is gitignored). Delete it afterwards.
- A server left running from an earlier session will hold port 7272 and serve stale code. Check with `Get-NetTCPConnection -LocalPort 7272` before testing.

## Architecture

The app has four parts: a local Node HTTP server (`127.0.0.1:7272`), one browser page opened as an Edge `--app` window, one long-lived PowerShell process for OCR, and (PC-game mode only) a native overlay helper.

**Two TypeScript setups:**
- **Server:** `src/server` runs directly as `.ts` using Node's built-in type stripping, with no build step. Because of this, `erasableSyntaxOnly` is on, meaning no enums, namespaces or constructor parameter properties. Imports must use `.ts` extensions.
- **Browser:** `src/web` has its own `tsconfig.json` and is compiled by `tsc` into native ES modules in `dist/`, with no bundler. `rewriteRelativeImportExtensions` turns the `.ts` imports into `.js`. The web config has to live in `src/web/` so ESLint's project service can find it.
- **Shared types:** `src/shared/api.ts` holds the request/response types for both sides. The server's handlers and the client's `getJson<T>()` calls must stay in sync with it.

**Static serving:** `src/server/http.ts` maps URL prefixes to folders. `/` serves `static/` (index.html, style.css) and `/dist/` serves the compiled client. `static/index.html` loads `/dist/web/main.js`.

**OCR flow:**
1. The page crops the selected region from the `<video>` onto a canvas. Small crops are upscaled to at least 240 px tall.
2. The canvas is encoded as PNG and sent with `POST /api/ocr`.
3. `OcrWorker` (`src/server/ocr.ts`) writes it as base64 to `scripts/ocr.ps1` over stdin. The script uses WinRT `Windows.Media.Ocr` through PowerShell 5.1.
4. The script prints one status JSON line at startup, then one result line per request. Results are matched to requests by order, using a FIFO queue.
5. The server strips the spaces Windows OCR puts between CJK characters (`cleanLine`). `ocr.ps1` also returns per-word boxes, which `lineChars` turns into per-character boxes (`OcrResult.boxes`, in pixels of the submitted image).

**Dictionary:**
- `src/server/zip.ts` is a minimal zip reader (stored and deflate entries only, no zip64).
- `src/server/dictionary.ts` converts each Yomitan zip in `dict/` once into `dict/.cache/<name>/` (`entries.jsonl` with cleaned glosses + `index.json` of file offsets) and keeps only the key -> offset index in memory; entries are read from disk per lookup. The cache is rebuilt when the zip changes or `CACHE_VERSION` is bumped. Jitendex structured content is reduced to `[pos] gloss; gloss` lines (examples, forms and credits dropped).
- Lookup finds the longest prefix match, up to 12 characters. There's no deinflection yet.
- Yomitan structured-content glossaries are flattened to plain text.

**Hover popup (client):**
- `jpBlock()` in `src/web/text.ts` renders text as one `<span>` per character and keeps the character array in a `WeakMap`.
- `src/web/popup.ts` uses document-level mouseover. It builds a query from the hovered character onward, skipping newlines, and caches lookups.

**Scene description:**
- `POST /api/describe` takes a full-frame JPEG (long edge ≤1568 px) plus the last OCR'd line as context.
- `src/server/describe.ts` calls `@anthropic-ai/sdk` through `client.beta.messages.create`. Model, effort, max tokens and prompt come from `config.json`.
- It uses server-side refusal fallback: the `server-side-fallback-2026-07-01` beta with `fallbacks: 'default'`.
- It needs `ANTHROPIC_API_KEY` in the environment.

**Desktop overlay** (PC games; `native/Overlay.cs`, `src/server/overlay.ts`):
- Picking "PC game" in the source dropdown calls `POST /api/overlay`, which compiles (if needed, with Windows' `csc.exe`, into gitignored `bin/overlay.exe`) and spawns the helper. Picking a camera stops it, so its global hotkeys never fight the page's keys.
- The helper talks JSON lines over stdin/stdout (protocol documented at the top of `Overlay.cs`). It owns the global hotkeys (`RegisterHotKey`), region selection, screen capture, the hover layer and the lookup popup. It is event driven; the only timer runs while auto OCR is on.
- The hover layer is a fully transparent, click-through (`WS_EX_TRANSPARENT`) layered window that only draws the hover highlight. Hover is detected with a `WH_MOUSE_LL` hook that is installed only while boxes are on screen; it hit-tests and posts to the UI thread. `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` is attempted but fails here (error 8), so nothing relies on it. `native/Overlay.manifest` (Win10 compat) is passed to `csc`.
- **Auto OCR** (`autoOcr` hotkey, persisted as `config.json` `autoOcr`): a 250 ms timer, running only while on + overlay visible + region set, compares a 160x40 luma thumbnail of the region; when more than 0.8% of pixels moved by >40 it clears the boxes, waits for 2 stable ticks, then OCRs quietly. Ticks are skipped while a word is hovered, because the highlight would read as a text change.
- The page learns about overlay-triggered results through `GET /api/events` (SSE, `ServerEvent` in `api.ts`). The picked region is saved to `config.json` as `overlayRegion`.
- Helper is C# 5 only (.NET Framework `csc.exe`): no string interpolation, `?.` or expression-bodied members.

**Video sources** (`src/web/capture.ts`):
- Capture cards use `getUserMedia`. The "PC game" source (`DESKTOP_SOURCE`) has no video; the overlay helper captures the screen instead.
- Each source keeps its own saved OCR region in `localStorage` under `region:<sourceId>` (`src/web/region.ts`). Regions are stored as normalized 0–1 coordinates.

**Hotkeys**: rebindable via the Keys panel (`src/web/keys.ts`, `GET/POST /api/hotkeys`, stored in `config.json` `hotkeys`). Defaults Alt+Q OCR, Alt+W describe, Alt+E toggle overlay, Alt+R select region, Alt+A auto OCR. Old saved F-key defaults in config.json are ignored by `loadConfig`. In PC-game mode they are global (registered by the helper); in camera mode the page handles them, only while focused. Esc hides the popup.

## Configuration

Settings live in `config.json` at the repo root: port, openBrowser, ocrLanguage, hotkeys, overlayRegion (auto-saved) and the describe block. `src/server/config.ts` merges it over defaults.

## Known gaps / planned next steps

Planned, roughly in order:
- in-page hover overlay on the capture-card video (the PC-game overlay already works),
- capture a specific window instead of a screen region for PC games,
- deinflection for lookups,
- auto-OCR when the text box changes,
- a lower-memory on-disk index for large dictionaries (the offset index still costs ~500 MB for Jitendex),
- a capture card audio buffer,
- Anki card enrichment.
