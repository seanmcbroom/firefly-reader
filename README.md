<p align="center"><img src="docs/images/mark.svg" width="175" alt=""></p>
<h1 align="center">Hotaru Reader</h1>
<p align="center"><b>Look up any Japanese word on your screen.</b></p>

Hotaru Reader (蛍 *hotaru*, "firefly") is a popup dictionary for your whole Windows desktop. Hold <kbd>Alt</kbd>+<kbd>E</kbd>, point at a Japanese word anywhere on screen, and its entry pops up right beside it. It reads the screen with OCR, so it doesn't matter whether the text can be selected: a PDF, an image, a video, a chat app or a game all work the same.

https://github.com/user-attachments/assets/60f50bec-6dfb-48dd-8f76-68408deb4e83

<p align="center">
  <img src="docs/images/popup-light.png" width="49%" alt="The popup for 食べたかった in the light theme">
  <img src="docs/images/popup-dark.png" width="49%" alt="The same popup in the dark theme">
</p>
<p align="center"><sub>食べたかった is found as 食べる (past ← want to), with example sentences.</sub></p>

## What it does

Browser popup dictionaries are great until the Japanese isn't on a web page. Hotaru brings the same point-and-read habit to the rest of your PC:

- **Any app:** PDF readers, video players, chat apps, emulators, remote desktops, games. There's one hotkey for all of them, with nothing to install per app.
- **Text that isn't text:** scans, screenshots, video frames, burned-in subtitles, game screens. If you can see it, you can look it up, without copying, text hookers or clipboard tricks.
- **A full dictionary:** Jitendex, a free Japanese–English dictionary, one click away on first start, with grouped senses, notes, example sentences, other spellings and pitch accent (with a pitch dictionary). Conjugated words are found too.
- **The dictionaries you already have:** Hotaru reads Yomitan's dictionary `.zip` files: word dictionaries, bilingual or Japanese–Japanese, and pitch-accent dictionaries. Put them in your order and turn them on or off. (Kanji dictionaries and frequency lists aren't supported yet.)
- **Words inside the popup:** hold the key over a popup and point at its Japanese to look those words up too.
- **One-click Anki cards:** the **+** on an entry adds a card with the word, its reading and meaning, the sentence from the screen and a screenshot. The field markers you know (`{expression}`, `{reading}`, `{furigana}`, `{glossary}`, `{sentence}`…) and the same glossary layout, so your note types keep working.
- **A lookup history** that counts how often you've looked up each word, so the ones that keep coming back stand out.
- **Games and consoles too:** two text readers (Windows' own, and MeikiOCR, trained on game text, on the CPU or GPU), a free mouse in games that lock it, and a capture-card mode for console games.
- **Scene descriptions** (optional): press <kbd>Alt</kbd>+<kbd>W</kbd> and Claude describes what's on screen in the Hotaru window, using your own API key (**Settings > Scene description**).
- Five themes: Light, Cocoa, Dark, Hanami, and Auto (follows Windows).

## Light on your PC

Hotaru is built to sit next to a 3D game without costing it frames:

- **Idle means idle.** There's no polling and no background work. With no key held, the app used 0.000 s of CPU over a 30-second sample.
- **No Electron.** The window is the Edge engine Windows already has, and the only thing added is about 0.9 MB of Microsoft's SDK DLLs.
- **Pay only for what you pick.** The MeikiOCR runtime isn't loaded unless you choose that reader, and your graphics card is used only if you set **Runs on: GPU**.

| Measured                                 | Result                                          |
| ---------------------------------------- | ----------------------------------------------- |
| Server memory, idle, no dictionary       | about 70 MB                                     |
| Server memory, idle, with Jitendex       | about 160 MB (330 MB at its peak while loading) |
| Reading a 4-line screen, Windows' reader | about 35 ms                                     |
| Reading a game screen, MeikiOCR          | about 250 ms on CPU, 75 ms on GPU               |
| Reading a desktop page, MeikiOCR         | about 0.58 s on CPU, 0.16 s on GPU              |

<sub>Measured on a Ryzen 5 1600 with a GTX 1070. MeikiOCR: the median over 15 game screenshots and 5 desktop pages (14-54 lines each) with its Desktop pages models (the default), vertical text on.</sub>

## Install

Windows 10 or 11 (64-bit). Download the latest version from [Releases](https://github.com/seanmcbroom/hotaru/releases/latest):

- **Installer** (`Hotaru-<version>-setup.exe`) installs for your user only, with no admin rights needed.
- **Portable** (`Hotaru-<version>-portable.zip`): unzip it anywhere and run `Hotaru.exe`.

On first start, click **Download Jitendex** (about 40 MB). Hotaru lives in the tray: closing its window keeps the hotkeys working. Right-click its tray icon to quit.

## Use it

**On your screen:** hold <kbd>Alt</kbd>+<kbd>E</kbd> and point at a word. The popup stays until you click somewhere else. Click a "See also" word to open it, and the **+** to send the word to Anki.

**Capture card:** select it from the list under the video, drag over the text region once, then press <kbd>Alt</kbd>+<kbd>Q</kbd> to read it (or <kbd>Alt</kbd>+<kbd>A</kbd> to read new text automatically as it appears). Look words up by pointing at the recognized text in the sidebar, or hold <kbd>Alt</kbd>+<kbd>E</kbd> over the video, in fullscreen too.

| Hotkey                                          | Does                                                       |
| ----------------------------------------------- | ---------------------------------------------------------- |
| <kbd>Alt</kbd>+<kbd>E</kbd>                     | Hold to read the screen and look up words                  |
| <kbd>Shift</kbd> or <kbd>Ctrl</kbd> (optional)  | Hold on its own to read in desktop apps, as in Yomitan     |
| <kbd>Alt</kbd>+<kbd>W</kbd>                     | Describe the scene                                         |
| <kbd>Alt</kbd>+<kbd>Q</kbd>                     | Read text (capture card)                                   |
| <kbd>Alt</kbd>+<kbd>A</kbd>                     | Auto-read on/off (capture card)                            |
| <kbd>Alt</kbd>+<kbd>R</kbd>                     | Pick the text region (capture card)                        |

Change them under **Hotkeys**.

<p align="center"><img src="docs/images/app.png" alt="The Hotaru Reader window with the lookup history"></p>

### Tips

- **Faster reads:** under **Settings > Hold to read > Area**, a strip at the cursor is much quicker than the whole screen.
- **Shift on the desktop, like Yomitan:** **Hotkeys > Hold to read in desktop apps** adds the second hold key, <kbd>Shift</kbd> or <kbd>Ctrl</kbd> held on its own. It still types normally and does nothing in games (or in the apps you list under **Not in**), so it won't clash with a game's own Shift.
- **Text reader:** Windows' reader is the default. MeikiOCR is the better pick for game-style fonts, and **Runs on: GPU** makes it faster but shares your graphics card. Its **Models** setting picks **Desktop pages** (the default): smaller, faster models that read web pages, documents, small text and most games well. Or it picks **Games**: rtr46's original models, still the best on clean game dialogue.
- **Windows' reader needs Japanese:** if the status bar says it's missing, switch to MeikiOCR or run this in an admin PowerShell:
  ```powershell
  Add-WindowsCapability -Online -Name "Language.OCR~~~ja-JP~0.0.1.0"
  ```
- **Anki:** install the AnkiConnect add-on and keep Anki open. Under **Settings > Anki**, pick a deck and a note type, and give each field you want filled a template such as `{expression}`, `{glossary}` or `{sentence}`. The **+** shows up once one is set.
- **More dictionaries:** drop their `.zip` files into the **Dictionaries** panel. Each one that's on stays loaded (Jitendex adds about 90 MB), so turn off the ones you don't use.
- **Fullscreen games:** use borderless or windowed mode rather than exclusive fullscreen.
- Your settings, history and dictionaries live in `%APPDATA%\Hotaru`. Upgrading or uninstalling leaves them alone.

## Build from source

Install [Node.js](https://nodejs.org) 24+, then `npm ci` and `npm start`. From a checkout, Hotaru keeps `config.json`, `data/` and `dict/` in the repo folder. `npm run package` builds the portable zip and, with [Inno Setup 6](https://jrsoftware.org/isinfo.php), the installer.

How it all fits together is in [docs/](docs/README.md); how to contribute is in [CONTRIBUTING](.github/CONTRIBUTING.md).

## Credits

- [Jitendex](https://jitendex.org) by Stephen Kraus, CC BY-SA 4.0. It's downloaded on first start, not bundled.
- [JMdict](https://www.edrdg.org/jmdict/j_jmdict.html) by the [Electronic Dictionary Research and Development Group](https://www.edrdg.org) (EDRDG), CC BY-SA 4.0, the dictionary data Jitendex is built from.
- [Tatoeba](https://tatoeba.org), CC BY 2.0 FR, the example sentences in Jitendex.
- [MeikiOCR](https://github.com/rtr46/meikiocr) by rtr46 (Apache-2.0): Hotaru's text reader is a port of its pipeline. Its models by rtr46 are the Games models, LGPL-3.0. The Desktop pages models are smaller ones trained in [a fork of it](https://github.com/seanmcbroom/meikiocr), with rtr46's models as teachers, also LGPL-3.0. They run with ONNX Runtime (MIT).
- [Yomitan](https://github.com/yomidevs/yomitan), GPL-3.0: Hotaru reads its dictionary format and follows its Anki card fields and furigana splitting.
- Noto Serif JP, SIL Open Font License.
- Microsoft WebView2 SDK, BSD 3-clause.

The full list, with the app's version, is in Settings > Credits.
