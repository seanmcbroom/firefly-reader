# HTTP API and server events

The server listens on `127.0.0.1:<port>` (7272 by default). Every request and response type is in `src/shared/api.ts`; each
feature's routes are in its `routes.ts` (`src/server/<feature>/routes.ts`, app-wide ones in `src/server/http/app-routes.ts`).
Anything that isn't a route is a static file: `/` → `static/`, `/dist/` → the compiled page.

## Errors

A failed request answers `{ error: string }` (`ErrorResponse`) with a status; response types never include it.

| Status | When |
| --- | --- |
| 400 | a field is missing or not allowed (`http/validate.ts`), the body isn't a JSON object, a setting can't be applied |
| 404 | unknown route or file, a dictionary that isn't installed, a picture that isn't there |
| 409 | the dictionary is still downloading or loading; a backfill is already running |
| 413 | a body over 25 MB (dictionary uploads are streamed and have no limit) |
| 500 | an unexpected error (logged as `[http]`); a failed OCR read |
| 502 | another service failed: AnkiConnect, a dictionary's website (`upstream()`) |

Handlers validate the whole request before they change or save anything. `202` (`Accepted`, `{}` or `{ id }`) means work
started in the background; its progress comes as events.

## Routes

### App (`http/app-routes.ts`)

| Route | Request | Response |
| --- | --- | --- |
| `GET /api/status` | | `StatusResponse`: OCR state, dictionaries, Anki configured |
| `GET /api/about` | | `AboutResponse` (`version`) |
| `GET /api/update` | | `UpdateResponse`: the latest release, asked from GitHub now; 502 if it can't be |
| `POST /api/update` | | downloads and runs the latest installer: 202, progress as `update` events; 400 unless installed, 403 from another website's page, 409 while one is on its way |
| `GET /api/events` | | the event stream (below) |
| `GET /api/hotkeys` | | `Hotkeys` |
| `POST /api/hotkeys` | any of `Hotkeys`, combos like `"Alt+Q"`, or `"Mouse4"` | `Hotkeys`; 400 if two actions share a key |
| `POST /api/theme` | `ThemeRequest` | `ThemeRequest` |
| `GET /api/startup` | | `StartupSettingsResponse` |
| `POST /api/startup` | `StartupRequest` | `StartupSettingsResponse`; 400 from a source checkout |

### OCR (`ocr/routes.ts`)

| Route | Request | Response |
| --- | --- | --- |
| `POST /api/ocr` | a PNG body | `OcrResult`; 500 `{ error }` if the read failed |
| `GET /api/ocr/settings` | | `OcrSettingsResponse` |
| `POST /api/ocr/settings` | `OcrSettingsRequest` (any of `engine`, `device`, `vertical`) | `OcrSettingsResponse` |

### Desktop mode (`overlay/routes.ts`)

| Route | Request | Response |
| --- | --- | --- |
| `POST /api/overlay` | `OverlayRequest` (`enabled`) | `OverlayResponse` (`running`) |
| `POST /api/overlay/listen` | `OverlayListenRequest` (`on`) | `OverlayResponse`; controller buttons come as `pad-button` events |
| `GET /api/overlay/settings` | | `OverlaySettings` |
| `POST /api/overlay/settings` | any of `OverlaySettings`; program names get `.exe` and lower case | `OverlaySettings` |

### Dictionaries (`dictionary/routes.ts`)

| Route | Request | Response |
| --- | --- | --- |
| `POST /api/dicts?name=<file>.zip` | the zip as the body (streamed to `dict/`) | 202 `DictAddResponse`; progress as `dict` events |
| `POST /api/dicts/default?id=` | | downloads a default dictionary (`DEFAULT_DICTS`): 202 `DictAddResponse`; 404 for any other id, 409 while it is on its way |
| `POST /api/dicts/update?id=` | | `DictUpdateResponse`; 404 without an update address, 502 if the site fails |
| `POST /api/dicts/order` | `DictOrderRequest` | `DictsResponse` |
| `DELETE /api/dicts?id=` | | `DictsResponse` |
| `GET /api/dicts/media?id=&f=` | | the picture (cached a day) |
| `GET /api/dicts/settings` | | `DictSettings` |
| `POST /api/dicts/settings` | any of `DictSettings` | `DictSettings`; also a `dict-settings` event |
| `GET /api/lookup?q=` | `q`: the text from the hovered character on; `exact=1&r=<reading>` for a cross-reference | `LookupResponse` (`kanji` when no word matched but a kanji dictionary has the first character; `kanjiLinks` when one is loaded) |
| `GET /api/kanji?c=` | `c`: one character (a click on a headword's kanji) | `KanjiResponse` (none: no kanji dictionary has it) |

### Lookup history (`lookups/routes.ts`)

| Route | Request | Response |
| --- | --- | --- |
| `GET /api/lookups` | | `LookupsResponse` |
| `POST /api/lookups` | `LookupRecordRequest` | `LookupRecordResponse` (`recorded: false` for the same word within 3 s) |
| `DELETE /api/lookups[?key=term\|reading]` | | `LookupsResponse`; also a `lookups-removed` event |

### Anki (`anki/routes.ts`)

| Route | Request | Response |
| --- | --- | --- |
| `GET /api/anki/settings` | | `AnkiSettingsResponse` |
| `POST /api/anki/settings` | any of `AnkiConfig` | `AnkiSettingsResponse`; also an `anki` event |
| `GET /api/anki/status` | | `AnkiStatusResponse` (never fails: `connected: false` with `error`) |
| `GET /api/anki/fields?model=` | | `AnkiFieldsResponse` |
| `POST /api/anki/check` | `AnkiCheckRequest` | `AnkiCheckResponse` |
| `POST /api/anki/add` | `AnkiCardRequest` | `AnkiAddResponse` |
| `POST /api/anki/open` | `AnkiOpenRequest` | `AnkiOpenResponse`; shows the card in Anki's browser (502 when there is none) |
| `POST /api/anki/backfill/preview` | | `AnkiBackfillPreview` (changes nothing) |
| `POST /api/anki/backfill` | | 202; progress as `anki-backfill` events |

## Server events (`GET /api/events`)

Server-sent events, one JSON `ServerEvent` per message (`src/server/events.ts`). The page keeps one connection open and
handles every type in one `switch` in `src/web/main.ts`.

| Type | Sent when |
| --- | --- |
| `ocr` | the text reader changed, became ready or failed (`OcrManager.onChange`) |
| `dict` | a dictionary was added, removed, reordered, or its download or build progressed (`error` if one failed) |
| `dict-settings` | the popup settings changed: cached lookups are out of date |
| `lookup` | a lookup was counted (from the page or the helper) |
| `lookups-removed` | one history word (`key`) or all of them were removed |
| `anki` | the card settings changed (`configured`) |
| `anki-backfill` | a glossary backfill progressed or finished |
| `update` | an update's download progressed, its installer started, or it failed |
| `pad-button` | a controller button was pressed while the Hotkeys sheet listens for a new hold key |

The overlay helper doesn't use HTTP; its JSON-lines messages are in [desktop-mode.md](desktop-mode.md).
