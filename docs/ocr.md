# OCR: reading text from the screen

`src/server/ocr/`. Two engines read Japanese text and return one box per character; `OcrManager` holds both and passes
reads to the one chosen in Settings > Text reader (`config.json` `ocrEngine`), switching live without a restart.

## Where images come from

- **Capture card** (the page): the text region is cropped from the `<video>`, upscaled so it is at least 240 px high (160 px
  for Auto-read, where speed matters more; never past the engine's `maxDim`), and sent as a PNG body to `POST /api/ocr`
  (`src/web/app/reader.ts`, `capture/capture.ts`).
- **Desktop mode** (the helper): the screen under the cursor (in a game), or on the desktop a `readHeight` strip through it
  (plus a column with vertical text on: [desktop-mode.md](desktop-mode.md#the-read-area)), is written as raw 8-bit gray to
  `%TEMP%\firefly-<pid>-<n>.gray`, one file per part, and announced with `{type:"ocr", seq, frames}`. `overlay.ts` reads each
  (only files named like that, then deletes it) into a `Raster` (`image.ts` `grayRaster`): a quarter of the bytes of a
  colour frame. A two-part read is recognized one part after the other.

`image.ts` has no dependencies: `decodePng` (8-bit RGB/RGBA, through the built-in zlib) for MeikiOCR, and `encodeGrayBmp`,
which turns a gray raster into an 8-bit palette BMP for the Windows worker.

## The engine interface (`engine.ts`)

```ts
interface OcrEngine {
  ready: boolean; error: string | null; maxDim: number;
  onChange: (() => void) | null;          // ready or error changed
  start(): void; stop(): void;
  recognize(image: Buffer | Raster, signal?: AbortSignal): Promise<OcrResult | ErrorResponse>;
}
```

A result (`OcrResult` in `api.ts`) is the text (lines joined by `\n`), `boxes` (per line, per character: `{ c, x, y, w, h }`
in pixels of the submitted image), the image size, `ms` and, when known, `engineMs`. Errors are values, not throws; a read
stopped through its signal answers `{ error: CANCELLED }`.

## OcrManager (`manager.ts`)

Looks like an engine itself, so the rest of the server just calls `ocr.recognize(...)`.

- `use(engine)` stops the old engine (freeing its memory: MeikiOCR's models, the worker process) and starts the new one.
- `useDevice(device)` moves MeikiOCR between CPU and GPU (now, if it is the engine in use).
- `onChange` fires when the engine changes or the one in use becomes ready or fails; `main.ts` turns that into the `ocr`
  event, so the page never polls for it. `status()` is what `/api/status` and the event carry.
- `meikiStatus()` says whether MeikiOCR can run: its runtime is installed and its models are there.

## Windows OCR (`windows.ts`, `native/ocr.ps1`)

The lighter alternative. Windows' own `Windows.Media.Ocr`, driven from one long-lived PowerShell 5.1 process
(`powershell -File native/ocr.ps1 <lang>`, started through `spawnJsonLines`). Idle, no dictionary: the server ~72 MB plus
the worker ~82 MB, against ~249 MB for the server with MeikiOCR loaded on the CPU (working sets, Ryzen 5 1600).

- **Protocol**: the worker's first line is its status: `{"ready":true,"lang","maxDim"}`, or `{"ready":false,"error"}` when
  the Windows language pack isn't installed. Then one base64 image (PNG or BMP) per line on stdin gets one JSON line back:
  `{width, height, lines:[{text, words:[{t,x,y,w,h}]}], engineMs}` or `{error}`. Answers are matched to requests **in order**
  (FIFO), per worker.
- **Clean-up on the server**: Windows puts spaces between Japanese characters; `cleanLine` removes spaces next to CJK
  characters (Latin spacing stays). `charBoxes` splits each word box evenly into per-character boxes and gives every box the
  line's full height, so the hover boxes are even.
- **Can't be stopped part way**: a request sent to the worker runs to the end, so this engine ignores the abort signal.
- **Crashes**: pending reads fail with "OCR worker crashed" and the worker restarts after 1 s. After 3 exits in a row within
  10 s of starting, it stops restarting and says so (`error`), instead of looping forever.
- Test it alone: pipe one base64 PNG per line into `powershell -File native/ocr.ps1 ja`.

## MeikiOCR (`meiki.ts`)

The default. [MeikiOCR](https://github.com/rtr46/meikiocr): a line detector plus a character recognizer for Japanese
screen text, run with `onnxruntime-node`. Better than Windows OCR on large outlined dialogue over busy backgrounds. Reads
horizontal text, and vertical text too when that is turned on ([below](#vertical-text-configjson-ocrvertical)).

- **Lazy**: `onnxruntime-node` is loaded only when MeikiOCR starts (`loadRuntime()`); the server runs without it, and
  Settings checks it is there without loading it (`meikiRuntimeInstalled()`: `require.resolve`).
- **Loaded with `require`, not `import()`**: Node keeps a failed `import()` of a CommonJS package and gives every later one
  the same error until a restart; a failed `require` is tried afresh. A load that fails (its native library couldn't be
  opened) logs the full error, shows "Could not load the MeikiOCR runtime: …", and **the next read tries again**
  (`#retryLoad`), so it recovers without a restart once the cause is gone. Note that Windows has its own
  `onnxruntime.dll` (1.0) in `System32`, a 2.8 KB stub: if Windows picks it, the load fails with "not a valid Win32
  application". It does when ours is missing beside the binding, and when the server runs with Windows' "prefer System32
  images" DLL policy, which a process inherits from the one that started it and can't turn off. A retry can't fix
  that one: Firefly has to be started again by something without the policy (Explorer: the Start menu, a shortcut). The
  installer's "Launch Firefly Reader" goes through Explorer for this reason ([packaging.md](packaging.md#the-installer-installerfireflyiss-inno-setup-6)).
  Check a running server with `(Get-ProcessMitigation -Id <node pid>).ImageLoad.PreferSystem32`.
- **Models** (LGPL-3.0, committed and packaged) in `models/meiki-desktop/` (~19 MB): trained in the meikiocr lab
  ([seanmcbroom/meikiocr](https://github.com/seanmcbroom/meikiocr)) with rtr46's own models as teachers. A segmentation
  detector (`detect.onnx`), a row reader (`recognize.onnx`, 960×32) and, for vertical text only, a column reader
  (`recognize-vertical.onnx`, 32×480); `recognize-vertical.json` sets the column crop. They can't be downloaded, so a
  missing file asks for a reinstall. (rtr46's original models, the "Games" set, shipped beside them until they read
  worse on nearly everything; see the lab's benchmark.)
  - Against rtr46's models: on 23 pages of everyday browsing (Japanese Wikipedia, a prefecture's site, X, a dictionary
    site; the lab's `real-desktop2`,
    [benchmark](https://github.com/seanmcbroom/meikiocr/blob/main/docs/benchmark.md#the-users-own-desktop-real-desktop2)),
    page error rate 0.110 against 0.145. On the lab's 20 older hand-labelled screenshots
    ([benchmark](https://github.com/seanmcbroom/meikiocr/blob/main/docs/benchmark.md#upstream-against-the-new-models)),
    0.181 against 0.281 on desktop pages, with small text reading better too, and 0.174 against 0.141 on game screens
    (before the game fine-tunes below).
  - The detector was fine-tuned with rtr46's models judging real game frames. It leaves HUD icons, counters, button
    glyphs and furigana alone, as theirs does, and is taught the Japanese lines they find that it missed.
  - The horizontal reader trained on 34 fonts instead of 12, so it copes with odd game fonts. A short fine-tune followed
    on real game lines from five games plus other frames of Steins;Gate, whose broken-stroke dialogue font it misread.
  - Together, on 55 frames of three games: page error rate 0.267 -> 0.185 (FF, Zelda and Steins;Gate). Zelda and FF
    were never trained on. The reader alone gets 94% of Steins;Gate's dialogue characters right (79% before). It finds
    89% of the lines (87% before), and 85% of its boxes are text (83%).
  - Desktop page screenshots are unchanged (0.179 before), game screenshots 0.180 -> 0.177. Taiko no Tatsujin's stylized song
    lists read worse (0.689 -> 0.730).
  - The horizontal reader was then fine-tuned on synthetic lines with Wikipedia-style citation marks (`[58]`, small and
    raised), most of its symbol errors on desktop pages (`hrec-r7`). Everyday desktop pages 0.116 -> 0.110; in lines
    with Japanese, 6.7% of characters wrong -> 5.7%. The other sets hold: game screenshots 0.177 -> 0.174, desktop pages
    0.182 -> 0.181, held-out games 0.185 -> 0.186, Taiko 0.730.
  - `installed` asks for the vertical one only while vertical text is on.
- **A read**, queued one at a time:
  1. `#detect`: the whole image goes into the segmentation detector (see "The detector" below), and its text map becomes
     lines in image pixels. The detector sometimes finds a line twice (a near copy, or a piece of it): `dropDuplicateLines`
     drops a line lying more than 80% inside a larger one about as thick (within 1.5×; a much thicker box is a bad one
     across several lines). The rest are sorted top to bottom. With vertical text on, `layoutLines` then decides which are
     columns and puts them in reading order (see below).
  2. `#readLines`: each line is cut into pieces of at most 40 characters' width (the recognizer reports at most 48), with
     half a line-height of overlap, and the pieces go through the recognizer in batches (`REC_BATCH`: 8 on the CPU, 32 on the
     GPU). The abort signal is checked **between batches**: a released key stops the read and it answers `CANCELLED`.
     A piece scaled up to the recognizer's size (small text) is resampled bicubically (`resizeCubicInto`, OpenCV's
     INTER_CUBIC), one scaled down bilinearly: on the lab's synth-v2 set (400 screens, mostly small text) line error rate
     0.167 → 0.158 and small text 0.223 → 0.205, nothing else worse; about 1.3 ms more per piece.
  3. Characters with confidence ≥ 0.1 are kept. `lineChars` then drops any character overlapping a more confident one by
     more than 30% of its width (the same character read twice where pieces overlap), and gives every box the line's top
     and height, the same shape as the Windows engine's boxes.
- **The detector** (segmentation, from the meikiocr lab): `detect.onnx` has a single output, a map of text "kernels". It
  takes the screen at up to 1600 on its long side (one under 960 is enlarged to 960; sides multiples of 32;
  area-averaged when shrunk), so small text on large screens stays readable, and it has no limit on lines (rtr46's took
  960×544 and found at most 64). `linesFromTextMap` turns its text map into lines: 4-connected regions above 0.3 whose
  mean is at least 0.7, cut into their rows where the rows of dense dialogue touch (`splitBands`: at a row whose summed
  probability is under 0.65 of the fullest row on each side), grown back by the 0.2 shrink the model was trained with.
  `mergeRowFragments` joins pieces of one line that faint or dithered glyphs broke apart (sharing 60% of their height, at
  most half a line height apart); `dropDuplicateLines` and the rest follow as above. The vertical model reads columns as
  they are; `recognize-vertical.json` beside it can move a column's edges first (`{"segCrop": [x1, x2]}`, fractions of
  its width; `readSegCrop`, `vrecCropBox`), and says `[0, 0]`. Lab, synth-v2 (CPU, vertical text on), against rtr46's
  detector: line error rate 0.158 → 0.100, vertical 0.321 → 0.235, small text 0.205 → 0.138, detection F1 0.958 → 0.998.
  Lab, 15 hand-labelled game screenshots: line error rate 0.496 → 0.247 with the cut, the join and the 0.7 threshold
  (0.5 before; 20-40% fewer false lines on game art and UI at the same F1 on the validation sets); 5 desktop screenshots:
  page error rate 0.244 → 0.204. On the GPU (WebGPU) it reads the same text as on the CPU, and a screen size it hasn't
  seen before costs little: the lab's first pass over 20 screenshots had a median of 104 ms per screen, against 78-98 ms
  later.
- **Warm-up**: the first inference is slow (setup; shader compiles on the GPU), so it runs one detection and one full batch
  of each recognizer at load time. "Ready" is announced after that.

### Vertical text (`config.json` `ocrVertical`)

Off by default (Settings > Text reader > Read vertical text), and then nothing changes: the third model isn't loaded and reads
are exactly as without the feature. Turned on, the models reload with it (warm-up took ~9 s on a GTX 1070's GPU):

- `layoutLines`: a line taller than it is wide is a **column**. A nearly square box (within 1.5×: one or two characters)
  takes the shape of the closest clearly shaped line of about the same text size (within 3 sizes), or is a row.
- `orderLines`: rows stay top to bottom, then left to right. Columns that overlap in height and stand at most 1.5 column
  widths apart form a block, read **right to left**; blocks are placed among the rows by their top-left corner. This order is
  what lets a lookup run on from the end of one column into the next.
- `planVerticalPieces`: a column is scaled to 32 wide. If it is then at most 320 high it is read whole; otherwise in segments
  of 320 (scaled) overlapping by 64, the last one ending at the column's bottom. The recognizer reads short inputs much better
  than ones filling its 480 pixels. The vertical recognizer reports at most 24 characters per piece. Rows are read first,
  then columns, each in `REC_BATCH` batches.
- A column's characters run along y: one starting in the padding below the column is dropped, the same 30% overlap rule
  removes doubles, and every box gets the **column's left and width** with the character's own top and height.
- The result marks a column with `vertical: true` (`OcrLine`), and its `chars` run top to bottom.

Measured with the synthetic benchmark in the meikiocr lab (200 game-like screens, 192 of their lines vertical, CPU): vertical
character error rate 1.48 → 0.25 (it read columns as rows before), whole-screen error rate in reading order 0.68 → 0.12,
horizontal lines unchanged (identical output), ~4 ms slower per read. WebGPU gives identical output, in about half the time.

### CPU or GPU (`config.json` `ocrDevice`)

- **CPU** (default): 4 threads (`intraOpNumThreads`), so a read doesn't starve the game.
- **GPU**: ONNX Runtime's **WebGPU** provider (Dawn on Direct3D 12), which needs `dxcompiler.dll` beside `onnxruntime.dll`
  (the package keeps it). **Not DirectML**: with rtr46's models DirectML found no lines and misread characters, at every
  optimization level, so the package deletes `DirectML.dll`.
- A GPU that can't start (no D3D12 adapter, a missing DLL) loads on the CPU instead and reports why as `gpuFallback`
  (Settings shows it).
- A GPU run can't be cancelled, so one that takes over 15 s (60 s during warm-up) is taken as stuck: the read fails with "The
  GPU stopped responding: MeikiOCR moved to the CPU", and MeikiOCR reloads on the CPU. The stuck session isn't released (it
  may still be running).
- Measured on a GTX 1070 (comment in `meiki.ts`), with rtr46's models: detection 58 ms against 115 ms on the CPU, a 60-line
  page 0.47 s against 1.2 s, 630–670 MB of GPU memory.
- On the meikiocr lab's 20 real screenshots (vertical text on, medians), GPU / CPU: a game screen 89 / 208 ms and a
  desktop page 159 / 537 ms (rtr46's models: 128 / 259 ms and 357 / 804 ms). GPU memory after those reads: 1.9 GB
  (rtr46's: 1.26 GB)
  ([lab benchmark](https://github.com/seanmcbroom/meikiocr/blob/main/docs/benchmark.md#upstream-against-the-new-models)).

## Testing OCR

Render synthetic screens with known Japanese text (System.Drawing, game-like fonts and outlines), `POST /api/ocr` them to a
scratch server with each engine, and compare the text and boxes ([development.md](development.md)). A MeikiOCR change
should give identical text and boxes before and after unless it means to change them.
