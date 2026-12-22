# Development: running it and checking a change

`npm test` runs the unit tests ([Tests](#tests)). They cover the server's logic, not the running app, so a change is also
checked by running the parts it touches against a scratch server and comparing before and after. This page has the recipes.

## Setup and commands

Windows 10/11, Node 24 (23.6 at least: `engines` in package.json; it runs the server's `.ts` files directly), `npm ci`.

| Command | Does |
| --- | --- |
| `npm start` | compiles the page, then runs the server on 7272 and opens an Edge `--app` window (`-- --no-browser` skips it) |
| `npm run build` | deletes `dist/`, compiles `src/web` into it |
| `npm run typecheck` | both TypeScript projects (server + shared, page + shared) |
| `npm run lint` / `lint:fix` | type-aware typescript-eslint with Prettier (80 columns, single quotes, trailing commas) |
| `npm test` | the unit tests in `tests/` (Node's built-in test runner) |
| `npm run package` | the release folder, zip and installer ([packaging.md](packaging.md)) |

`config.json` is gitignored; a checkout keeps its data (`config.json`, `data/`, `dict/`) in the repo root unless `--data` is
given. Dictionaries aren't in the repo: download the free ones from the Dictionaries sheet, or add a small test zip.

Keep `npm run typecheck`, `npm run lint` and `npm test` clean.

## Tests

`tests/` mirrors `src/` (`tests/server/dictionary/deinflect.test.ts` tests `src/server/dictionary/deinflect.ts`) and runs on
Node's own `node:test` and `node:assert`, with no test dependencies; Node strips the types as it does for the server. One file:
`node --test tests/server/config.test.ts`. Coverage: `node --test --experimental-test-coverage "tests/**/*.test.ts"`.

- The tests live outside `src/` so that `npm run package` never ships them and the page's tsconfig (which includes
  `src/shared`) never sees `node:test`. The root `tsconfig.json` includes `tests/`, so typecheck and lint cover them.
- Files go in a fresh folder from `tempDir(t)` (`tests/helpers/temp.ts`), removed afterwards: never the repo's `config.json`,
  `data/` or `dict/`. `quiet(t)` silences the warnings a test expects.
- `tests/helpers/zip.ts` writes zips, and `dicts.ts` has three tiny Yomitan dictionaries (plain, Jitendex-style, redirect,
  する noun, reading-less copies, pitch). `dictionary.test.ts` installs them through `Dictionary.add`, so the cache is built
  by `build.ts` in its worker, as in the app.
- `tests/helpers/fake-anki.ts` is a fake AnkiConnect on a free port that logs each request: assert on `fake.calls('addNote')`.
- Never import `src/server/main.ts`: importing it starts the server.
- Not covered: the page (`src/web`), the OCR engines, the overlay helper and the HTTP routes. Check those with the recipes
  below.

Add a test with a bug fix (one that fails without it) and with new logic that can be tested without a person.

## A scratch server

**A running Firefly holds port 7272 and serves its own (maybe stale) code**, the installed app too; its overlay helper holds
the global hotkeys. Check with `Get-NetTCPConnection -LocalPort 7272`. Test on another port with scratch data:

```powershell
mkdir $env:TEMP\firefly-scratch
'{ "port": 7373, "openBrowser": false }' | Set-Content $env:TEMP\firefly-scratch\config.json
node src/server/main.ts --data $env:TEMP\firefly-scratch --no-browser
```

Then hit the routes with `curl` ([http-api.md](http-api.md)). Compiling the page first (`npm run build`) matters for page
checks: the server serves `dist/` as it is.

**Comparing before and after**: run the same requests (valid and invalid ones) against a server on the old code (a
`git worktree` of the base commit, on another port) and the new, saving each status and body, and diff them.

## The page

Headless Edge:

- `msedge --headless=new --dump-dom http://localhost:7373/` for the DOM.
- `--remote-debugging-port=<n>` to drive it over the Chrome DevTools Protocol from a small Node script: screenshots
  (`Page.captureScreenshot`), key presses (`Input.dispatchKeyEvent`), hovering (`Input.dispatchMouseEvent`), reading state
  (`Runtime.evaluate`).
- **The page asks for the overlay helper** on load (Desktop mode), which would fight a running Firefly for the hotkeys:
  intercept `POST /api/overlay` with CDP `Fetch.enable` and fail the `{"enabled":true}` request.
- A fake capture card: `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream
  --use-file-for-fake-video-capture=<file.y4m or .mjpeg>` with a picture of Japanese text, then choose it as the source, mark
  a region, press Alt+Q, hover, and so on.
- For pixel comparisons: `Emulation.setEmulatedMedia` with `prefers-reduced-motion: reduce`, a fixed viewport, and run the
  old and new servers at the same time (font rendering can differ between runs otherwise). Screenshot every theme and sheet.

## OCR

- The Windows worker alone: one base64 PNG per line into `powershell -File native/ocr.ps1 ja`; one JSON line back each.
- Comparing engines or checking a change: real screenshots (the meikiocr lab's `bench/data/real-*`, converted to PNG) or
  synthetic game screens with known text, `POST /api/ocr` each to a scratch server with each engine and device (or call
  `MeikiOcr.recognize` from a small Node script), and compare text and boxes against the old code ([ocr.md](ocr.md)).

## Dictionaries

Put a small hand-built Yomitan zip in the scratch `dict/`: `index.json`, a `term_bank_1.json` with a plain entry, a
Jitendex-like structured one (`data-sc-content` names), a redirect (`[term, reasons]` gloss), a `<details>` block; a
`term_meta_bank_1.json` with pitch rows; a `tag_bank_1.json`; a picture. Check `GET /api/lookup` (inflected text, `exact=1`,
`r=`), the order and on/off routes, and delete the zip afterwards. A change to what the build writes needs a
`CACHE_VERSION` bump ([dictionary.md](dictionary.md#cache_version-currently-11)).

## Anki

The unit tests use `fakeAnki` (`tests/helpers/fake-anki.ts`). For a running server, the same idea: a Node HTTP server answering `version`, `deckNames`, `modelNames`, `modelNamesAndIds`,
`modelFieldNames`, `canAddNotes`, `storeMediaFile`, `addNote`, `findNotes` (with enough of `nid:`, `"dupe:…"` and `deck:` to
open a card), `guiBrowse`, `notesInfo`, `updateNoteFields`, logging every request as a JSON line. Point the scratch
`config.json` `anki.url` at it, add and open cards (from the page, or the helper's `anki` and `ankiOpen` messages), run a
backfill preview and run, and diff the logged requests ([anki.md](anki.md)). Whether Anki's browser really comes to the front,
and how a card looks in Anki, need a real Anki (an approximation: put a logged `{glossary}` field in a page, in a
`<div class="card">` and in one with `nightMode` too, and screenshot it).

## The overlay helper

- Delete `bin/overlay.exe` and start Desktop mode to make the server recompile it, or compile it yourself. **Run `csc` from
  PowerShell**: Git Bash mangles its `/out:` style arguments.

  ```powershell
  & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /optimize+ /out:bin\overlay.exe `
    /win32manifest:native\overlay\Overlay.manifest /r:System.Windows.Forms.dll /r:System.Drawing.dll `
    /r:System.Web.Extensions.dll (Get-ChildItem native\overlay\*.cs).FullName
  ```

- Its messages without a mouse: spawn the exe from a small Node script, write settings and stale answers to its stdin, close
  stdin, and check it exits with 0 and logs nothing unexpected.
- Live (the hold key over real apps, the desktop key, the free cursor in a game, nested popups): quit any running Firefly
  first (it holds the hotkeys), then try Desktop mode **in every theme**. This needs a person at the keyboard.
- `FIREFLY_DEBUG_CAPTURE=1` keeps the overlay's windows visible to screen capture (so screenshots show them).
  `FIREFLY_DEBUG_MAXH=<px>` caps the popup's height so scrolling can be tried.

### The native popup alone

To check how the popup draws without running Desktop mode: compile every `native/overlay/*.cs` except `Program*.cs`
together with a tiny harness whose `Main`:

1. sets `Theme.Mode`, makes a `PopupWindow`, `SetStyle(100, "normal", 60)`, `AddEnabled = true`;
2. calls `ShowEntries(entries, null, anchor, screen)` (`null`: no kanji view) with rectangles far off-screen, entries from
   `GET /api/lookup` JSON (merged ones from the overlay path if needed), optionally `SetAddState` on some;
3. reads the private `cardW`, `contentH` and `pal` by reflection, and invokes the private `PaintContent(Graphics, bool)` on
   a `Bitmap` of that size, saved as PNG.

`static/fonts` must be at `../static/fonts` from the exe (put it in `bin/`), or the popup falls back to system fonts. Render
each sample in every theme before and after a change and compare the PNGs pixel by pixel.

## The launcher and app window

- `npm run package` compiles the launcher. The packaged `Firefly.exe` can't run beside an installed copy (the `FireflyApp`
  mutex): quit the installed one first.
- The window alone: compile `native/launcher/AppWindow.cs` and `native/overlay/Theme.cs` with a tiny `Main` (and a stub
  `Launcher` class with `ShowError` and `Shell`) against the SDK DLLs in `native/launcher/webview2/`. Setting
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>` lets CDP drive its page.
- Dragging the window, snapping and the resize borders need a real mouse.

## What to report

Say what you ran and what it showed. If a check couldn't be run (no Anki, no capture card, no game, the installed copy in the
way), say so, and ask the human contributor to run it before the PR is opened. Never write down results that weren't
observed.
