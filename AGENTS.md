# AGENTS.md

Guidance for agents and other contributors. This page has the rules; **how each part works is in [docs/](docs/README.md)**:
read the page for the part you are changing before you change it.

## What this is

Firefly Reader (蛍; **Firefly** for short) is a deliberately minimal alternative to GameSentenceMiner for
reading Japanese anywhere on screen, games first: OCR (the Windows desktop or a capture card), a hover popup dictionary
(Yomitan zips; Jitendex downloaded on first run), Anki mining and Claude scene descriptions. Windows only.
**Staying lightweight is the core requirement**:

- no new runtime dependencies, no Electron, bundlers or heavy frameworks;
- no background polling or idle CPU work: everything is event driven;
- `onnxruntime-node` loads only while MeikiOCR (the default reader) is in use, and touches the GPU only when set to;
- the packaged window is WebView2 (already in Windows), hosted by the tray launcher.

Features are added in small iterations.

## Commands

- `npm start`: compile the page, run the server on 7272 (`-- --no-browser` skips the Edge window).
- `npm run build`, `npm run typecheck` (both TS projects), `npm run lint` / `lint:fix` (typescript-eslint + Prettier: 80
  columns, single quotes, trailing commas), `npm run package` (release folder, zip, installer).
- `npm test`: unit tests in `tests/` (mirrors `src/`; built-in `node:test`, no test dependencies). They cover the server's
  logic, not the running app: see **Verifying a change**.

## Map

A Node server (`src/server/`, 127.0.0.1:7272) owns all state; the page (`src/web/` → `dist/`, `static/`) and the Desktop
mode helper (`native/overlay/`, C#, JSON lines over stdio) are its clients; `native/ocr.ps1` is the Windows OCR worker;
`native/launcher/` is the packaged app's tray launcher and window. Details: [docs/architecture.md](docs/architecture.md).

| docs/ | Covers |
| --- | --- |
| [server.md](docs/server.md), [http-api.md](docs/http-api.md), [config.md](docs/config.md) | routes, validation, events, every route and setting |
| [ocr.md](docs/ocr.md), [dictionary.md](docs/dictionary.md) | the OCR engines; dictionaries, the cache, lookups |
| [popups.md](docs/popups.md), [desktop-mode.md](docs/desktop-mode.md) | both popups; the overlay helper and its protocol |
| [anki.md](docs/anki.md), [web-client.md](docs/web-client.md), [look-and-feel.md](docs/look-and-feel.md) | cards; the page; themes, fonts, icon |
| [packaging.md](docs/packaging.md), [development.md](docs/development.md) | launcher, installer, releases; running and checking |

## Rules that are easy to break

- **Server TypeScript runs as is** (Node type stripping): erasable syntax only (no enums, namespaces, constructor parameter
  properties) and imports name the `.ts` file.
- **Shared types**: every request and response is in `src/shared/api.ts`; the server's handlers and the page's `api<T>()`
  calls must match them. New endpoints go in their feature's `routes.ts` (duplicate keys throw at startup).
- Settings routes validate the whole request (`http/validate.ts`) before `saveConfig` writes anything. Long-lived child
  processes go through `spawnJsonLines`. The Claude API key never goes in `config.json`.
- **`CACHE_VERSION`** (`dictionary/build.ts`): bump it whenever the dictionary cache's format changes, and add a line to its
  history in docs/dictionary.md.
- **C# 5 only** in `native/` (Windows' .NET Framework `csc.exe`): no string interpolation, `?.` or expression-bodied members.
  The helper uses no low-level hooks; it polls only while a key is held.
- **Both popups stay in step**: `entry.ts` ↔ `PopupWindow.Senses.cs`, `pitch.ts` ↔ `PopupWindow.Pitch.cs`, CSS tokens ↔
  `Theme.cs`. The helper's protocol is documented once, in docs/desktop-mode.md (`Program.cs` points there).
- **Colours and radii are tokens**, never hard-coded. The dark set exists twice in `style.css` (explicit and Auto); keep both
  and `Theme.cs` identical, and re-run a contrast audit (AA text, 3:1 borders) after touching colours.
- The icon: rerun `scripts/make-icon.ps1` after changing `docs/images/mark*.svg`, bump `/icon.ico?v=N` and
  `/mark.svg?v=N` in `index.html`, and never put `--` inside an SVG comment. Rerun `scripts/make-popup-fonts.py` if the
  Noto woff2 changes.
- Third-party code, fonts or models go in the Credits sheet (`static/index.html`) and `scripts/package.ts`'s NOTICES.txt.
- The name: **Firefly Reader** in titles (window, `<title>`, installer, Start menu, About, releases); **Firefly** in running text
  and behind the scenes (`Firefly.exe`, `%APPDATA%\Firefly`, the Run value, logs, temp files, the default Anki tag).
- Settings UI: one `.row` per control with a short label; longer explanations in a `?` mark (`class="tip" data-tip`); a
  section's state is the chip in its heading, its `.note` shows only when something needs doing.

## Verifying a change

Recipes in [docs/development.md](docs/development.md).

0. `npm test` passes. A bug fix gets a test that fails without it; new logic that runs without a person gets tests. Tests
   live in `tests/`, never in `src/` (the release copies `src/server` and `src/shared`), and work only in `tempDir(t)`
   folders, never the repo's `config.json`, `data/` or `dict/`. Never import `src/server/main.ts` from a test.
1. A running Firefly holds port 7272 and serves its own code (the installed app does too), and its helper holds the global
   hotkeys. Test on another port with scratch data (`--data <dir>` with a `config.json` setting `port`).
2. Start it with `--no-browser`, hit routes with curl, drive the page with headless Edge over CDP, and fail its
   `POST /api/overlay` (CDP `Fetch`) so it doesn't start a second helper.
3. OCR, dictionaries, Anki (a fake AnkiConnect), the native popup alone (rendered to PNGs), the launcher: see the recipes.
4. Live Desktop mode, a real game and a real capture card need a person. Say what you couldn't run.

## Contributing

Follows [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md): fork and PR, one focused change per PR (discuss major ones in
**Issues** first), Conventional Commits, typecheck, lint and tests clean, reviewed by a project manager before merging.
A dev dependency needs a stated reason (say what it does that Node's built-ins can't). A change that adds a runtime
dependency, a timer or idle work needs the maintainer's agreement first.

**AI-assisted contributions**
- Add a `Co-Authored-By: <agent name> <agent email>` trailer to every commit containing AI-generated material (Claude Code:
  `Co-Authored-By: Claude <model> <noreply@anthropic.com>`).
- Keep PR descriptions brief and state the human contributor's concrete real-world motivation.
- Run the relevant checks. If one can't be run (no Anki, no capture card, no game), say so and ask the human contributor to
  run it before opening a PR.
- Never invent motivations, test results, measurements or citations. Report what was actually run and what failed.

**Update the matching docs/ page (and this file) when behaviour, layout or a convention they describe changes.**

## Planned next steps

Roughly in order: capture one window in Desktop mode; read every monitor; a lower-memory on-disk dictionary index (Jitendex's
offset index adds ~90 MB idle and ~160 MB at its peak while loading); a capture-card audio buffer; Anki card enrichment from the
lookup history; more Yomitan card fields (word audio, sentence furigana, a sentence translation).
