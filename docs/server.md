# The server

`src/server/` is a plain Node 24 HTTP server, run from its `.ts` sources by Node's type stripping (no build step). It owns
all the state; the page and the overlay helper are its clients. This page covers the plumbing every feature shares and the
small services. The big features have their own pages: [ocr.md](ocr.md), [dictionary.md](dictionary.md),
[anki.md](anki.md), [desktop-mode.md](desktop-mode.md).

## TypeScript rules for the server

- **Erasable syntax only** (`erasableSyntaxOnly`): no `enum`, `namespace` or constructor parameter properties. Use `as const`
  arrays and union types instead of enums.
- **Imports name the `.ts` file** (`import { x } from './files.ts'`).
- Types shared with the page live in `src/shared/` (`api.ts`, and the helpers `html.ts`, `tags.ts`, `furigana.ts`), which
  both TypeScript projects include.

## main.ts: the composition root

`main.ts` builds every service once and passes them around; nothing else constructs them. In order:

1. `ROOT` (the app files: two folders up from `main.ts`) and `DATA` (`--data <dir>`, else `ROOT`). `dict/` is created.
2. `loadConfig(DATA)`, and `saveConfig(patch)`, bound to that config and folder.
3. `Events`, then the services: `OcrManager` (`WindowsOcr` + `MeikiOcr`), `Dictionary`, `LookupStore`, `Anki`,
   `ApiKeyStore`, `Startup`, `Overlay`.
4. The wiring: `ocr.onChange` → `ocr` event; `dict.onChange` → `dict` event; `dict.onPrefs` → `saveConfig({ dicts })`;
   `lookups.onRecord` → `lookup` event. Services don't know about `Events` unless they emit their own progress.
5. `createServer(context, ...routeTables)` and `listen(config.port, '127.0.0.1')`. Then the `Firefly running at <url>` line
   (the tray launcher waits for it: don't change its wording without `TrayApp.ReadyPrefix`), the overlay helper when
   `--managed`, and an Edge `--app` window unless `openBrowser` is false or `--no-browser` is passed.
6. `shutdown()` on SIGINT/SIGTERM, and (`--managed`) when stdin ends: flush the lookup history, stop the helper and the OCR
   engines, exit.

Server flags: `--data <dir>`, `--managed` (started by `Firefly.exe`: exit when stdin closes, start the overlay at launch,
allow Start with Windows), `--no-browser`.

## Routes

Each feature exports a `Routes` table (`http/context.ts`): handlers keyed `"METHOD /path"`, exact matches only (parameters
go in the query string). `createServer` merges the tables and **throws at startup if a key is defined twice**. A new table is
added to the `createServer(...)` call in `main.ts`. Every route is listed in [http-api.md](http-api.md).

A handler gets `(ctx, req, res, url)`. `ctx` is the `AppContext`: `version`, `config`, `saveConfig`, every service, and
`staticDirs`. Handlers read `config` freely but change it only through `saveConfig`.

### Answering

From `http/server.ts`:

- `json(res, status, body)`.
- `readJson<T>(req)`: the body as a JSON object; 400 if it isn't one (malformed, an array, a string). Its fields are **not**
  checked: type it as `Partial<Record<keyof Request, unknown>>` and validate each field you use.
- `readBody(req, limit = 25 MB)`: the raw body (the OCR route's PNG); 413 over the limit.
- `throw new HttpError(status, message)`: the wrapper answers `{ error: message }` with that status. Any other exception is
  logged as `[http]` and answers 500.
- `upstream(res, call)`: for calls to another service (AnkiConnect, Claude, a dictionary's site). The result answers 200; a
  throw answers **502** with its message, so the page can tell "your request was wrong" from "Anki said no".
- `sendFile(res, file, headers)`: streams a file with its MIME type (404 if it can't be opened; a client leaving half way is
  not an error). `MIME` is the one table of content types, also used to allow only images from `/api/dicts/media`.
- Static files: any GET that matches no route is looked up under `staticDirs` (`/` → `static/`, `/dist/` → `dist/`), longest
  prefix first, never outside the folder.

### Validating

`http/validate.ts` has one function per kind of field. Each returns the value with its type or throws `HttpError(400)` with
a message in one style (`theme must be one of auto, light, …`):

| Function | Accepts |
| --- | --- |
| `oneOf(name, allowed, v)` | one of an `as const` list (`THEME_MODES`, `OCR_ENGINES`, `POPUP_WIDTHS`…) |
| `intInRange(name, v, min, max)` | a whole number in range |
| `bool(name, v)` | `true` or `false` |
| `str(name, v, nonEmpty?)` | a string (`nonEmpty`: not only spaces) |
| `strList(name, v)` | a list of strings |
| `idParam(url, name = 'id')` | a query parameter's last path part (a dictionary id can't name a file outside `dict/`) |

**The pattern for settings routes**: validate every field present, build the next value, then `saveConfig` once, then tell
whoever needs it (`overlay.update(...)`, `events.emit(...)`). A bad field must never leave half a request saved. The allowed
values come from `src/shared/api.ts`, the same lists `config.ts` checks the file against.

## Config

`config.ts` (every key: [config.md](config.md)):

- `loadConfig(dataDir)`: reads `config.json` (missing = all defaults), merges it over
  `DEFAULTS` (nested objects key by key: `hotkeys`, `describe`, `anki`, `dictionary`), then `sanitize`: any value that isn't
  allowed is replaced by its default with a `[config]` warning. **Malformed JSON stops the server** with a message naming the
  file: replacing it with defaults would lose the user's settings at the next save.
- `updateConfig(config, dataDir, patch)` (used through `ctx.saveConfig`): applies `patch` to the running config and writes
  only those keys over what is in the file, so keys this version doesn't know survive.
- There are no migrations: a renamed key's old value is ignored and the setting starts from its default
  ([config.md](config.md#renaming-a-key)).

## Files and child processes

- `files.ts`: `readJsonFile(file)` (null when missing, throws on malformed JSON: the caller decides) and
  `writeJsonFile(file, value, indent?)` (creates the folder, writes `<file>.tmp`, renames it over: never half a file). Used
  for `config.json`, `data/lookups.json` and the dictionary cache's JSON.
- `jsonl.ts`: `spawnJsonLines(command, args, tag, onMessage, onExit)` starts a long-lived child that speaks one JSON object
  per line. It attaches `error` handlers to the process and its stdin, logs stderr as `[tag stderr]`, skips lines that aren't
  JSON, and calls `onExit` exactly once (code `null` if it never started). `writeLine` drops lines once the process is gone.
  Used by the Windows OCR worker and the overlay helper. **Never `spawn` a long-lived child without it**: an unhandled
  `error` event (a missing exe, an antivirus block) kills the server.
- `download.ts`: `downloadFile(url, dest, onPct)` for the big downloads (dictionaries, MeikiOCR models). Writes
  `<dest>.part` and renames it when complete, reports whole percents, and gives up after 30 s without data. Only ever started
  by a click.

## Server events

`events.ts`: `subscribe(res)` for `GET /api/events` and `emit(event)` to every open connection, one `data:` line of JSON per
event. Each event type is a member of `ServerEvent` in `api.ts`; the page handles them in one `switch` in `src/web/main.ts`
(its `never` default makes a missing case a type error). An idle connection costs nothing. The list is in
[http-api.md](http-api.md#server-events-get-apievents).

## The small services

### Lookup history (`lookups/store.ts`)

`LookupStore` keeps `data/lookups.json`: one `LookupItem` per `term|reading` with a count and the first and last time.

- `record({ term, reading, gloss })` counts a lookup. An empty term is refused, and the same word again within 3 s is hover
  jitter (null). Each counted lookup calls `onRecord` (→ `lookup` event).
- Saving is batched: the file is rewritten 300 ms after a change (one timer, only after a change), and `flush()` writes any
  pending change at shutdown.
- Who records: the page `POST /api/lookups` when its popup has been up ~0.7 s; the helper sends `{type:"seen"}` after the
  same dwell, and `overlay.ts` records it. Words opened from a cross-reference aren't counted.

### Scene description (`describe/`)

- `api-key.ts`: `ApiKeyStore`. A key saved from Settings lives in `data/anthropic-key` (mode 600), **never in
  config.json** (people share that file when asking for help). The saved key wins over `ANTHROPIC_API_KEY` or
  `ANTHROPIC_AUTH_TOKEN` from the environment. `status()` gives the page only `{ source, hint }` (the last four characters).
- `describe.ts`: `checkApiKey` proves a key before it is saved with a free `models.retrieve` of the configured model, turning
  the SDK's errors into readable messages. `describeScene` sends the frame (long edge ≤ 1568 px, scaled by the page or the
  helper) and the prompt, plus the text of the last read (`context`), with `client.beta.messages.create`, the
  `server-side-fallback-2026-07-01` beta and `fallbacks: 'default'`; model, effort, max tokens and prompt come from
  `config.describe`. A refusal throws; `truncated` is set when it hit max tokens. The model that answered and the time are
  logged.
- Without a key the page hides everything about it (`body.no-ai`, `.ai-only`); only the key field in Settings stays.

### Start with Windows (`startup.ts`)

The per-user Run value `Firefly` = `"<app>\Firefly.exe" --background`, written and read with `reg.exe`. Only possible when the
tray launcher started the server (`--managed`) and `Firefly.exe` sits next to the app folder; a source checkout answers 400.
`settings()` reads the registry every time, so a value the installer wrote shows up. The installer's own "Start with
Windows" task writes the same value ([packaging.md](packaging.md)).

## Logging

Everything goes to stdout/stderr with a `[feature]` prefix (`[config]`, `[http]`, `[dict]`, `[ocr]` (MeikiOCR's lines
say "MeikiOCR"), `[overlay]`, `[lookups]`, `[describe]`); a JSON-lines child's stderr is `[<tag> stderr]`. The tray
launcher writes both streams to `<data>\logs\firefly.log`. The helper's `{type:"log"}` messages are logged as `[overlay]`.
