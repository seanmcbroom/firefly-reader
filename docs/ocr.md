# OCR: reading text from the screen

`src/server/ocr/`. Two engines read Japanese text and return one box per character; `OcrManager` holds both and passes
reads to the one chosen in Settings > Text reader (`config.json` `ocrEngine`), switching live without a restart.

## Where images come from

- **Capture card** (the page): the text region is cropped from the `<video>`, upscaled so it is at least 240 px high (160 px
  for Auto-read, where speed matters more; never past the engine's `maxDim`), and sent as a PNG body to `POST /api/ocr`
  (`src/web/app/reader.ts`, `capture/capture.ts`).
- **Desktop mode** (the helper): the screen under the cursor (or a `readHeight` strip) is written as raw 8-bit gray to
  `%TEMP%\firefly-<pid>-<seq>.gray` and announced with `{type:"ocr", raw, w, h, seq}`. `overlay.ts` reads it (only files named
  like that, then deletes it) into a `Raster` (`image.ts` `grayRaster`): a quarter of the bytes of a colour frame.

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
- `downloadMeikiModels(onProgress)` fetches the models missing from `models/meiki/` (only those), with whole-percent
  progress (`ocr-models` events), then loads them if MeikiOCR is in use.

## Windows OCR (`windows.ts`, `native/ocr.ps1`)

The default. Windows' own `Windows.Media.Ocr`, driven from one long-lived PowerShell 5.1 process
(`powershell -File native/ocr.ps1 <lang>`, started through `spawnJsonLines`).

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

[MeikiOCR](https://github.com/rtr46/meikiocr): a line detector plus a character recognizer trained on Japanese game text,
run with `onnxruntime-node`. Better than Windows OCR on large outlined dialogue over busy backgrounds. Reads horizontal text,
and vertical text too when that is turned on ([below](#vertical-text-configjson-ocrvertical)).

- **Lazy**: `onnxruntime-node` is loaded only when MeikiOCR starts (`loadRuntime()`); the server runs without it, and
  Settings checks it is there without loading it (`meikiRuntimeInstalled()`: `require.resolve`).
- **Loaded with `require`, not `import()`**: Node keeps a failed `import()` of a CommonJS package and gives every later one
  the same error until a restart; a failed `require` is tried afresh. A load that fails (its native library couldn't be
  opened) logs the full error, shows "Could not load the MeikiOCR runtime: …", and **the next read tries again**
  (`#retryLoad`), so it recovers without a restart once the cause is gone. Note that Windows has its own old
  `onnxruntime.dll` (1.0) in `System32`: if ours is missing beside the binding, Windows finds that one and the load fails
  with "not a valid Win32 application".
- **Models** (LGPL-3.0, committed and packaged): two sets with the same file names, and Settings > Text reader > Models
  (`config.json` `ocrModels`) picks one. Only that one is loaded; switching frees the old set and loads the new one.
  - **Games** (`games`): rtr46's own, in `models/meiki/` (~44 MB). The detector takes 960×544 and finds at
    most 64 lines; `recognize.onnx` reads rows (960×32) and, for vertical text only, `recognize-vertical.onnx` reads
    columns (32×480). A missing file is downloaded from their Hugging Face repositories (`MEIKI_MODELS`).
  - **Desktop pages** (`desktop`, the default): smaller ones trained in the meikiocr lab
    ([seanmcbroom/meikiocr](https://github.com/seanmcbroom/meikiocr)) with rtr46's models as teachers, in
    `models/meiki-desktop/` (~19 MB). The detector is a segmentation one (see "A segmentation detector" below), and
    `recognize-vertical.json` sets the vertical model's column crop. They come only with Firefly: they can't be
    downloaded, so a missing file asks for a reinstall.
  - Why two: on 23 pages of everyday browsing (Japanese Wikipedia, a prefecture's site, X, a dictionary site; the lab's
    `real-desktop2`, [benchmark](https://github.com/seanmcbroom/meikiocr/blob/main/docs/benchmark.md#the-users-own-desktop-real-desktop2)),
    page error rate is 0.145 with Games and 0.110 with Desktop pages. On the lab's 20 older hand-labelled screenshots
    ([benchmark](https://github.com/seanmcbroom/meikiocr/blob/main/docs/benchmark.md#upstream-against-the-new-models)),
    it's 0.281 against 0.181 on desktop pages, with small text reading better too, and 0.141 against 0.174 on game
    screens.
  - The Desktop pages detector was fine-tuned with rtr46's models judging real game frames. It leaves HUD icons,
    counters, button glyphs and furigana alone, as theirs does, and is taught the Japanese lines they find that it
    missed.
  - The Desktop pages horizontal reader trained on 34 fonts instead of 12, so it copes with odd game fonts. A short
    fine-tune followed on real game lines from five games plus other frames of Steins;Gate, whose broken-stroke
    dialogue font it misread.
  - Together, on 55 frames of three games: page error rate 0.267 -> 0.185 (FF, Zelda and Steins;Gate). Zelda and FF
    were never trained on. The reader alone gets 94% of Steins;Gate's dialogue characters right (79% before). It finds
    89% of the lines (87% before), and 85% of its boxes are text (83%).
  - Desktop pages are unchanged (0.179 before), game screenshots 0.180 -> 0.177. Taiko no Tatsujin's stylized song
    lists read worse (0.689 -> 0.730).
  - The horizontal reader was then fine-tuned on synthetic lines with Wikipedia-style citation marks (`[58]`, small and
    raised), most of its symbol errors on desktop pages (`hrec-r7`). Everyday desktop pages 0.116 -> 0.110; in lines
    with Japanese, 6.7% of characters wrong -> 5.7%. The other sets hold: game screenshots 0.177 -> 0.174, desktop pages
    0.182 -> 0.181, held-out games 0.185 -> 0.186, Taiko 0.730.
  - `installed` asks for the vertical one only while vertical text is on.
- **A read**, queued one at a time:
  1. `#detect`: the whole image goes into the detector. A screen close to its 16:9 shape (within 1.15×) is stretched, as
     the model was trained; a very wide or tall strip is scaled uniformly, centred and padded with its own average colour.
     Lines with confidence > 0.4 are kept and mapped back to image pixels. The detector sometimes finds a line twice (a near
     copy, or a piece of it): `dropDuplicateLines` drops a line lying more than 80% inside a larger one about as thick
     (within 1.5×; a much thicker box is a bad one across several lines). The rest are sorted top to bottom. With vertical
     text on, `layoutLines` then decides which are columns and puts them in reading order (see below).
  2. `#readLines`: each line is cut into pieces of at most 40 characters' width (the recognizer reports at most 48), with
     half a line-height of overlap, and the pieces go through the recognizer in batches (`REC_BATCH`: 8 on the CPU, 32 on the
     GPU). The abort signal is checked **between batches**: a released key stops the read and it answers `CANCELLED`.
     A piece scaled up to the recognizer's size (small text) is resampled bicubically (`resizeCubicInto`, OpenCV's
     INTER_CUBIC), one scaled down bilinearly: on the lab's synth-v2 set (400 screens, mostly small text) line error rate
     0.167 → 0.158 and small text 0.223 → 0.205, nothing else worse; about 1.3 ms more per piece.
  3. Characters with confidence ≥ 0.1 are kept. `lineChars` then drops any character overlapping a more confident one by
     more than 30% of its width (the same character read twice where pieces overlap), and gives every box the line's top
     and height, the same shape as the Windows engine's boxes.
- **A segmentation detector** (the Desktop pages set's, from the meikiocr lab): a `detect.onnx` with a single output is read as one
  (`segDet`), with nothing else to set. It takes the screen at up to 1600 on its long side (one under 960 is enlarged to
  960; sides multiples of 32; area-averaged when shrunk) instead of 960×544, so small text on large screens stays
  readable, and it has no limit on lines. `linesFromTextMap` turns its text map into lines: 4-connected regions above 0.3
  whose mean is at least 0.7, cut into their rows where the rows of dense dialogue touch (`splitBands`: at a row whose
  summed probability is under 0.65 of the fullest row on each side), grown back by the 0.2 shrink the model was trained
  with. `mergeRowFragments` joins pieces of one line that faint or dithered glyphs broke apart (sharing 60% of their
  height, at most half a line height apart); `dropDuplicateLines` and the rest follow as above. Columns are read from a
  strip a little narrower and further left (`vrecCropBox`), where the shipped vertical recognizer reads best; a
  lab-trained vertical model reads them as they are, and `recognize-vertical.json` beside it (`{"segCrop": [0, 0]}`) says
  so (`readSegCrop`). Lab, synth-v2 (CPU, vertical text on): line error rate 0.158 → 0.100, vertical 0.321 → 0.235, small
  text 0.205 → 0.138, detection F1 0.958 → 0.998. Lab, 15 hand-labelled game screenshots: line error rate 0.496 → 0.247
  with the cut, the join and the 0.7 threshold (0.5 before; 20-40% fewer false lines on game art and UI at the same F1 on
  the validation sets); 5 desktop screenshots: page error rate 0.244 → 0.204. With the original detector, reads are
  byte-identical to before. On the GPU (WebGPU) it reads the same text as on the CPU, and a screen size it hasn't seen
  before costs little: the lab's first pass over 20 screenshots had a median of 104 ms per screen, against 78-98 ms later.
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
  (the package keeps it). **Not DirectML**: with these models DirectML finds no lines and misreads characters, at every
  optimization level, so the package deletes `DirectML.dll`.
- A GPU that can't start (no D3D12 adapter, a missing DLL) loads on the CPU instead and reports why as `gpuFallback`
  (Settings shows it).
- A GPU run can't be cancelled, so one that takes over 15 s (60 s during warm-up) is taken as stuck: the read fails with "The
  GPU stopped responding: MeikiOCR moved to the CPU", and MeikiOCR reloads on the CPU. The stuck session isn't released (it
  may still be running).
- Measured on a GTX 1070 (comment in `meiki.ts`), with rtr46's models: detection 58 ms against 115 ms on the CPU, a 60-line
  page 0.47 s against 1.2 s, 630–670 MB of GPU memory.
- On the meikiocr lab's 20 real screenshots (vertical text on, medians), GPU / CPU: Games models, a game screen 128 / 259 ms
  and a desktop page 357 / 804 ms; Desktop pages models, 89 / 208 ms and 159 / 537 ms. GPU memory after those reads: 1.26 GB
  with the Games models, 1.9 GB with the Desktop pages ones
  ([lab benchmark](https://github.com/seanmcbroom/meikiocr/blob/main/docs/benchmark.md#upstream-against-the-new-models)).

## Testing OCR

Render synthetic screens with known Japanese text (System.Drawing, game-like fonts and outlines), `POST /api/ocr` them to a
scratch server with each engine, and compare the text and boxes ([development.md](development.md)). A MeikiOCR change
should give identical text and boxes before and after unless it means to change them.
