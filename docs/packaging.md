# Packaging: the launcher, the app window, the installer, releases

A source checkout runs with `npm start` (the server, plus an Edge `--app` window). Users get a self-contained folder:
`Firefly.exe`, a tray launcher, beside an `app/` folder with its own `node.exe`. Nothing has to be installed first; the window
uses WebView2, which Windows 10 and 11 already have.

## The tray launcher (`native/launcher/Launcher.cs`, C# 5)

`Firefly.exe`:

| Command | Does |
| --- | --- |
| `Firefly.exe` | start (or, when already running, open the window) |
| `Firefly.exe --background` | start without opening the window (Start with Windows) |
| `Firefly.exe --quit` | ask a running instance to quit and wait (up to 10 s) until it has |
| `--data <dir>` | the data folder (default `%APPDATA%\Firefly`) |

- **One instance**: the mutex `FireflyApp`. A second start signals the named event `FireflyOpen` (open the window) or
  `FireflyQuit` and exits. The installer runs `--quit` before it upgrades or uninstalls.
- **The server**: `app\node.exe --disable-warning=ExperimentalWarning app\src\server\main.ts --no-browser --managed --data
  <data>`, hidden, with its stdout and stderr written to `<data>\logs\firefly.log`. The launcher waits for the line
  `Firefly running at <url>` (`ReadyPrefix`; don't change one without the other) before it opens the window.
- **Quitting** (tray menu, `--quit`, signing out) closes the server's stdin: the server flushes the lookup history, stops the
  overlay helper and the OCR worker, and exits; after 3 s it is killed. If the server stops on its own, the launcher shows its
  last 20 log lines and where the full log is.
- **Tray menu**: Open, Open data folder, Open log, Quit. The first time the server is ready, a tip says Firefly keeps running
  in the tray when its window is closed (once: the marker file `logs\tray-tip-shown`).
- Event driven: no timers while running.

## The app window (`native/launcher/AppWindow.cs`)

The page in a WebView2 control, in a window **without Windows' title bar**. Without the WebView2 runtime the launcher opens an
Edge `--app` window instead, and without Edge the default browser.

- **No title bar, normal styles**: the window keeps its usual styles (so it snaps, animates and resizes) and `WM_NCCALCSIZE`
  stretches the client area back up to the top edge; maximized, it keeps the frame's thickness that Windows puts past the
  monitor's edges. The left, right and bottom resize borders stay.
- **Two WinForms workarounds**: `SizeFromClientSize` is overridden (WinForms would add a title bar's height on creation,
  restore and frame changes), and the private `restoredWindowBoundsSpecified` is cleared while maximized or minimized (else
  every restore grows the window by a title bar). .NET Framework 4.8 is the last version, so the private field won't move.
  Minimize/maximize use `ShowWindow`, not `WindowState`, for the same reason.
- **Messages from the page** ([web-client.md](web-client.md#the-app-window)): `minimize`, `maximize`, `close` (the window
  answers `maximized` or `normal`), and `yield-focus`, on which the window calls `AllowSetForegroundWindow(ASFW_ANY)` so
  Anki's browser can come to the front (Windows lets only the program in front allow that). The app bar is the drag region
  through WebView2's non-client region support, so snapping and double-click to maximize work.
- **Browser bits off**: no accelerator keys (F5, Ctrl+F, Ctrl+P; copy and paste still work), no status bar. Links that open a
  new window go to the default browser. Camera and microphone are allowed for the app's own origin (capture cards) and the
  choice is saved in the profile, `<data>\webview`.
- **Fullscreen** (the page's video): the window covers its monitor without a frame, then returns to how it was.
- **First size**: nearly square, about a quarter of the primary screen's work area (a companion beside the game), but at
  least 960 × 760 at 96 DPI, where the capture card's controls still fit on one line; the launcher is system DPI aware, so
  this and the minimum size (720 × 480) are scaled by the display scale.
- **Remembered**: size, position and maximized state in `<data>\window.txt` (`x y width height maximized`); a position that
  is no longer on any screen falls back to centred.
- **First colour**: the window opens in the page colour of the saved theme (`Theme.Current().Page` from
  `native/overlay/Theme.cs`, compiled in), so there is no white flash.

The WebView2 SDK DLLs (`Microsoft.Web.WebView2.Core.dll`, `.WinForms.dll`, `WebView2Loader.dll`, ~0.9 MB) are committed in
`native/launcher/webview2/` with their `LICENSE.txt`. `powershell -File scripts/get-webview2.ps1 [version]` fetches another
version from nuget.org.

## npm run package (`scripts/package.ts`)

1. Deletes `release/`, then compiles the web client with `tsc` after deleting `dist/` (tsc never deletes the output of a
   removed module, so a stale one would ship).
2. Copies the app into `release/Firefly/app/`: `package.json`, `src/server`, `src/shared`, `static/`, `dist/` (no source maps),
   `native/ocr.ps1`, `models/meiki-desktop/`, and the running `node.exe`.
3. `npm ci --omit=dev` in it, then prunes what nothing runs: `onnxruntime-node`'s binaries for other platforms and its
   `DirectML.dll` (MeikiOCR's GPU uses WebGPU, which needs `dxcompiler.dll`, kept), type declarations, source maps and docs
   (licence files stay).
4. Compiles the overlay helper into `app/bin/overlay.exe` and the launcher into `Firefly.exe` (`compile.ts` `compileCs`, with
   the icon, a generated `AssemblyInfo.cs` with the version, and `Theme.cs`), and copies the WebView2 DLLs beside it.
5. Writes `NOTICES.txt` (the bundled third-party components and their licences).
6. Zips the folder into `releases/Firefly-<version>-portable.zip` with Windows' own `tar.exe` (not Git's).
7. If Inno Setup 6 is installed (`ISCC.exe`), builds `releases/Firefly-<version>-setup.exe`.

**Third-party code, fonts or models added to the app go in the Credits sheet (`static/index.html`) and in `NOTICES.txt`
(`package.ts`).**

## The installer (`installer/firefly.iss`, Inno Setup 6)

- Per user, no admin rights: installs to `%LOCALAPPDATA%\Programs\Firefly`, a Start menu entry, optionally a desktop icon and
  "Start with Windows" (the same Run value the app's Settings writes).
- `package.ts` passes `AppVersion`, `NumericVersion` (the file version: numbers only), the source and output folders and the
  icon.
- Before installing over an older copy and before uninstalling, it runs `Firefly.exe --quit` and waits. Upgrades replace
  `{app}\app` wholesale, so files dropped from a newer version don't linger.
- **Updating from Settings** (`src/server/update.ts`) runs it with `/SILENT /NORESTART /MERGETASKS=!startup /UPDATE=1`: only the
  progress window, Firefly started again at the end (`IsUpdate`), and "Start with Windows" left as Settings has it (Setup would
  repeat the last install's choice).
- Uninstalling removes the Run value only if it points at this copy. User data in `%APPDATA%\Firefly` is never touched.
- **"Launch Firefly Reader"** on the last page starts `Firefly.exe` through Explorer (`explorer.exe "{app}\Firefly.exe"`),
  not from Setup. Setup can run with Windows' "prefer System32 images" DLL policy, from Setup itself or from what started
  it (seen with v0.5.15's installer built on the GitHub runner; a build with Inno Setup 6.7 here didn't set it). Every
  process Setup starts inherits that policy and can't turn it off, even when started with it switched off. With it,
  Windows loads System32's stub `onnxruntime.dll` instead of MeikiOCR's own, and MeikiOCR fails with "not a valid Win32
  application" until Firefly is started again from the Start menu. A program Explorer starts doesn't inherit it. Check a
  running server with `(Get-ProcessMitigation -Id <node pid>).ImageLoad.PreferSystem32`.

## Releases (`.github/workflows/release.yml`)

- A push to `main` that changes `package.json` creates the tag `v<version>` if it doesn't exist (a change that isn't a
  version bump does nothing).
- A new tag (or a `v*` tag pushed by hand) builds on `windows-latest`: `npm ci`, a check that the tag matches the version,
  typecheck, lint, `npm test`, `npm run package`, and publishes the zip and the installer as a GitHub Release.
- **To release**: bump `version` in `package.json` and `package-lock.json` and push to `main`.
- One workflow on purpose: a tag pushed with the default `GITHUB_TOKEN` doesn't trigger other workflows.
