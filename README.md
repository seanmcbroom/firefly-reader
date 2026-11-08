# Yomiberry

Read Japanese anywhere on your screen: games, visual novels, manga readers, video. A lightweight, GameSentenceMiner-style tool with OCR, a hover popup dictionary, Anki mining and AI scene descriptions. No OBS or Electron needed.

- **Desktop** (the default; games or anything else on screen): a transparent click-through overlay sits over the game. Press the OCR hotkey and every recognized character gets an invisible hover box exactly over the original text; hover for a popup dictionary (Yomitan format). The overlay is fully click-through, so clicks still reach the game. Global hotkeys work while the game is focused (use borderless-windowed, not exclusive fullscreen).
- **Capture card** (console games): live preview in the app window; OCR text shows in the side panel and is hoverable there.
- **Hotkeys are rebindable** (Keys button). Defaults: **Alt+Q** OCR, **Alt+W** describe the scene with Claude, **Alt+E** show/hide overlay, **Alt+R** pick the text region, **Alt+A** auto OCR on/off (re-reads the region by itself whenever its text changes).

Idle cost is close to zero. Nothing runs until you press a key.

## Install

1. Get either build (Windows 10/11, x64). Both are self-contained, so you don't need to install Node.
   - **Installer:** `Yomiberry-<version>-setup.exe`. It installs for your user only (no admin rights) and adds a Start menu entry. It can also add a desktop shortcut and start Yomiberry with Windows.
   - **Portable zip:** `Yomiberry-<version>-portable.zip`. Unzip it anywhere and run `Yomiberry.exe`.
2. Start Yomiberry. It opens its window and puts a blueberry in the tray. Closing the window leaves it running, so the hotkeys keep working. Click the tray icon to reopen the window, or right-click it to quit.
3. Dictionary: on first start Yomiberry offers **Jitendex**, a free Japanese–English dictionary (JMdict with Tatoeba example sentences, CC BY-SA 4.0): click **Download Jitendex** (about 40 MB, 170 MB on disk once set up). Its popups show what Jitendex has: grouped senses with their tags, explanations and notes, language of origin, clickable See also and Antonym links, example sentences and the spelling table. **Update** in the **Dictionaries** panel checks for a newer revision (Jitendex is updated monthly). You can also add other Yomitan `.zip` files there, or drop them into the `dict` folder (tray menu > **Open data folder**). Example sentences and the spelling table can be hidden under **Settings > Dictionary popup**.
4. Text reader: MeikiOCR is bundled; pick it under **Settings > Text reader**. The Windows reader needs Windows' Japanese OCR component. If the status bar says it's missing, run this in an **admin** PowerShell:
   ```powershell
   Add-WindowsCapability -Online -Name "Language.OCR~~~ja-JP~0.0.1.0"
   ```
5. AI scene description (optional): paste your Claude API key under **Settings > Scene description**. Yomiberry checks it with Claude before saving it. An `ANTHROPIC_API_KEY` environment variable also works; a key saved in Settings takes its place.
6. Start with Windows (optional): tick **Settings > Startup**, or pick it in the installer. Yomiberry then starts in the tray when you sign in, without opening its window.

Your settings, lookup history, dictionaries, API key and log live in `%APPDATA%\Yomiberry`. Upgrading or uninstalling leaves that folder alone.

Yomiberry was called Blueberry up to 0.3. Upgrading keeps everything: the installer replaces `Blueberry.exe` and its shortcuts, and on its first start the app moves `%APPDATA%\Blueberry` to `%APPDATA%\Yomiberry`.

Yomiberry reads Yomitan-format dictionaries but isn't affiliated with the Yomitan project.

## Usage

1. Pick a source: **PC game (desktop overlay)** or your capture card.
2. PC game: press **Alt+R** and drag over the game's text box (saved in config.json), then press **Alt+Q** to OCR (or **Alt+A** for auto OCR) and hover the text in the game. The first run compiles the helper in `native/overlay/` with the .NET Framework `csc.exe` that ships with Windows.
3. Capture card: drag a region on the video; each source remembers its own. Click OCR and hover the text in the side panel.
4. **Alt+W** (PC game) or the Describe button: scene description.

Settings (port, model, prompt) live in `config.json`.

## Development

Install [Node.js](https://nodejs.org) 24+ and run `npm install`. When run from a checkout, Yomiberry keeps `config.json`, `data/` and `dict/` in the repo folder.

| Command             | What it does                                       |
| ------------------- | -------------------------------------------------- |
| `npm start`         | Build the web client and start the server (`-- --no-browser` to skip the window) |
| `npm run build`     | Compile `src/web` → `dist/`                        |
| `npm run typecheck` | Type-check server and web                          |
| `npm run lint`      | ESLint (typescript-eslint, type-aware)             |
| `npm run package`   | Build `release/Yomiberry/`, `releases/*-portable.zip` and, with [Inno Setup 6](https://jrsoftware.org/isinfo.php) installed, `releases/*-setup.exe` |

The server is TypeScript run directly by Node's built-in type stripping, so it has no build step. The browser code is compiled by `tsc` to native ES modules, with no bundler.

```
config.json            user settings
static/                index.html, style.css, fonts
src/shared/api.ts      request/response types shared by server + web
src/server/            main.ts (wiring), config, events, and one folder per feature, each with its routes.ts:
  http/                  server, route types, app-wide routes (status, events, hotkeys, theme)
  ocr/ dictionary/ anki/ lookups/ describe/ overlay/
src/web/               main.ts (wiring) and:
  app/                   page controllers: status chips, reading/describe, source picker, tabs, theme
  capture/ text/ panes/ panels/ lib/
native/ocr.ps1         persistent Windows OCR worker (stdin/stdout JSON lines)
native/overlay/        desktop overlay helper in C# (hotkeys, capture, hover layer, popup), built to bin/
native/launcher/       Yomiberry.exe, the packaged app's tray launcher (C#)
scripts/package.ts     the release build; installer/yomiberry.iss is the Inno Setup script
```

## Notes

- Some capture cards can only be opened by one app at a time. If the device won't open, close OBS or use OBS's Virtual Camera as the source.
- PC-game hotkeys are global; capture-card mode uses page-level keys that only work while the Yomiberry window is focused.
- The first start with a large dictionary builds a cache in `dict/.cache/` (about 15 s for Jitendex); later starts take about 2 s.
