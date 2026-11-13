<p align="center"><img src="docs/mark.svg" width="175" alt=""></p>
<h1 align="center">Yomiberry</h1>
<p align="center"><b>Look up any Japanese word on your screen.</b></p>

Yomiberry is a popup dictionary for your whole Windows desktop. Hold <kbd>Alt</kbd>+<kbd>E</kbd>, point at a Japanese word anywhere on screen, and its entry pops up right beside it. It reads the screen with OCR, so it doesn't matter whether the text can be selected: a PDF, an image, a video, a chat app or a game all work the same.

<p align="center"><video src="docs/demo.mp4" width="100%" controls muted loop playsinline>Demo: holding Alt+E and pointing at Japanese words on the desktop. <a href="docs/demo.mp4">Watch the clip</a>.</video></p>

<p align="center">
  <img src="docs/popup-light.png" width="49%" alt="The popup for 食べたかった in the light theme">
  <img src="docs/popup-dark.png" width="49%" alt="The same popup in the dark theme">
</p>
<p align="center"><sub>食べたかった is found as 食べる (past ← want to), with example sentences.</sub></p>

## Beyond the browser

Browser popup dictionaries are great until the Japanese isn't on a web page. Yomiberry brings the same point-and-read habit to the rest of your PC:

- **Any app:** PDF readers, video players, chat apps, emulators, remote desktops, games. There's one hotkey for all of them, with nothing to install per app.
- **Text that isn't text:** scans, screenshots, video frames, burned-in subtitles, game screens. If you can see it, you can look it up, without copying, text hookers or clipboard tricks.
- **The dictionaries you already have:** Yomiberry reads the same dictionary `.zip` files, and Jitendex is one click away on first start.
- **Your Anki note types keep working:** the field markers you know (`{expression}`, `{reading}`, `{furigana}`, `{glossary}`, `{sentence}`…) and the same glossary layout. Each card also gets the sentence from the screen and a screenshot.
- **A lookup history** that counts how often you've looked up each word, so the ones that keep coming back stand out.

## Features

- **A full dictionary:** Jitendex, a free Japanese–English dictionary, with grouped senses, notes, example sentences and other spellings. Conjugated words are found too. You can add more dictionaries, bilingual or Japanese–Japanese, put them in your order and turn them on or off.
- **One-click Anki cards:** the **+** on an entry adds a card with the word, its reading and meaning, the sentence and a screenshot. Set a field to `{sentence-audio}` and it also gets the game's audio for that line (what you hear in Desktop mode, the capture card's sound otherwise), kept in memory only while a field uses it.
- **Light on your PC:** nothing runs until you press the key. There's no Electron: the window uses the Edge engine already built into Windows.
- **Two text readers:** Windows' own, and MeikiOCR (CPU or GPU).
- **Games and consoles too:** MeikiOCR was trained on game text, Yomiberry can free the mouse in games that lock it, and a capture-card mode reads console games.
- **Sentence translations** (optional): with your own Claude API key, a card field set to `{sentence-translation}` gets the sentence in English.
- **Tutor mode** (optional, off until you turn it on in Settings): press <kbd>Alt</kbd>+<kbd>W</kbd> and Claude explains what's on screen in a panel beside the game, following a prompt you can edit. Press it again to close the answer.
- Light and dark themes.

## Light on your PC

Yomiberry is built to sit next to a 3D game without costing it frames:

- **Idle means idle.** There's no polling and no background work. With no key held, the app used 0.000 s of CPU over a 30-second sample.
- **No Electron.** The window is the Edge engine Windows already has, and the only thing added is about 0.9 MB of Microsoft's SDK DLLs.
- **Pay only for what you pick.** The MeikiOCR runtime isn't loaded unless you choose that reader, and your graphics card is used only if you set **Runs on: GPU**.
  
| Measured                              | Result                            |
| ------------------------------------- | --------------------------------- |
| Server memory, idle, no dictionary    | about 75 MB                       |
| Reading a 4-line screen, Windows' reader | about 35 ms                    |
| Reading a 4-line screen, MeikiOCR on CPU | about 240 ms                   |
| Reading a 60-line page, MeikiOCR      | about 0.47 s on GPU, 1.2 s on CPU |

<sub>Measured on a Ryzen 5 1600 with a GTX 1070.</sub>

<!-- Screenshot (record later): the popup over a video with Japanese subtitles, or over an image or PDF.
<p align="center"><img src="docs/video.png" alt="Looking up a word in a video's subtitles"></p>
-->

## Install

Windows 10 or 11 (64-bit). Download the latest version from [Releases](https://github.com/seanmcbroom/blueberry/releases/latest):

- **Installer** (`Yomiberry-<version>-setup.exe`) installs for your user only, with no admin rights needed.
- **Portable** (`Yomiberry-<version>-portable.zip`): unzip it anywhere and run `Yomiberry.exe`.

On first start, click **Download Jitendex** (about 40 MB). Yomiberry lives in the tray: closing its window keeps the hotkeys working. Right-click the blueberry to quit.

## Use it

**On your screen:** hold <kbd>Alt</kbd>+<kbd>E</kbd> and point at a word. The popup stays until you click somewhere else. Click a "See also" word to open it, and the **+** to send the word to Anki.

**Capture card:** select it from the list under the video, drag over the text region once, then press <kbd>Alt</kbd>+<kbd>Q</kbd> to read it (or <kbd>Alt</kbd>+<kbd>A</kbd> to automatically read new text as it appears). Look up words by hovering over the recognized text in the sidebar, or use the usual <kbd>Alt</kbd>+<kbd>E</kbd> hotkey directly over the fullscreen mode to show the popup.

| Hotkey                      | Does                                      |
| --------------------------- | ----------------------------------------- |
| <kbd>Alt</kbd>+<kbd>E</kbd> | Hold to read the screen and look up words |
| <kbd>Alt</kbd>+<kbd>W</kbd> | Ask the tutor (tutor mode)                |
| <kbd>Alt</kbd>+<kbd>Q</kbd> | Read text (capture card)                  |
| <kbd>Alt</kbd>+<kbd>A</kbd> | Auto-read on/off (capture card)           |
| <kbd>Alt</kbd>+<kbd>R</kbd> | Pick the text region (capture card)       |

Change them under **Hotkeys**.

<p align="center"><img src="docs/app.png" alt="The Yomiberry window with the lookup history"></p>

<!-- Screenshot (record later): a card Yomiberry added, open in Anki.
<p align="center"><img src="docs/anki.png" alt="A card made with Yomiberry, in Anki"></p>
-->

### Tips

- **Faster reads:** under **Settings > Hold to read > Area**, a strip at the cursor is much quicker than the whole screen.
- **Text reader:** Windows' reader is the default. MeikiOCR is the better pick for game-style fonts, and **Runs on: GPU** makes it faster but shares your graphics card.
- **Windows' reader needs Japanese:** if the status bar says it's missing, switch to MeikiOCR or run this in an admin PowerShell:
  ```powershell
  Add-WindowsCapability -Online -Name "Language.OCR~~~ja-JP~0.0.1.0"
  ```
- **Anki:** install the AnkiConnect add-on, then pick a deck and note type under **Settings > Anki**.
- **More dictionaries:** drop their `.zip` files into the **Dictionaries** panel.
- **Fullscreen games:** use borderless or windowed mode rather than exclusive fullscreen.
- Your settings, history and dictionaries live in `%APPDATA%\Yomiberry`. Upgrading or uninstalling leaves them alone, and that includes upgrading from Blueberry, its old name.

## Development

Install [Node.js](https://nodejs.org) 24+, then run `npm install` and `npm start`. Run from a checkout, Yomiberry keeps `config.json`, `data/` and `dict/` in the repo folder.

| Command             | What it does                                                                     |
| ------------------- | -------------------------------------------------------------------------------- |
| `npm start`         | Build the web client and start the server (`-- --no-browser` to skip the window) |
| `npm run build`     | Compile `src/web` into `dist/`                                                   |
| `npm run typecheck` | Type-check the server and the web client                                         |
| `npm run lint`      | ESLint (typescript-eslint, type-aware) with Prettier                             |
| `npm run package`   | Build the portable zip and, with [Inno Setup 6](https://jrsoftware.org/isinfo.php), the installer |

How it fits together, and how to check a change: [CLAUDE.md](CLAUDE.md).

## Credits

- [Jitendex](https://jitendex.org) by Stephen Kraus, CC BY-SA 4.0. It's downloaded on first start, not bundled.
- [JMdict](https://www.edrdg.org/jmdict/j_jmdict.html) by the [Electronic Dictionary Research and Development Group](https://www.edrdg.org) (EDRDG), CC BY-SA 4.0, the dictionary data Jitendex is built from.
- [Tatoeba](https://tatoeba.org), CC BY 2.0 FR, the example sentences in Jitendex.
- MeikiOCR models by rtr46, LGPL-3.0, run with ONNX Runtime (MIT).
- [Yomitan](https://github.com/yomidevs/yomitan), GPL-3.0: Yomiberry reads its dictionary format and follows its Anki card fields and furigana splitting.
- Noto Serif JP, SIL Open Font License.
- Microsoft WebView2 SDK, BSD 3-clause.

The full list, with the app's version, is in Settings > Credits.
