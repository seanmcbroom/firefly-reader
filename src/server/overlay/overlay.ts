// Desktop mode's native helper (native/overlay/, compiled with Windows' own csc.exe): the global hotkeys, the screen capture,
// the transparent hover layer over the recognized text and the lookup popups. It speaks JSON lines over stdin/stdout; the
// messages are listed at the top of native/overlay/Program.cs and in docs/desktop-mode.md.
import fs from 'node:fs';
import path from 'node:path';
import {
  ankiConfigured,
  errorMessage,
  isError,
  type AnkiCardRequest,
} from '../../shared/api.ts';
import type { Anki } from '../anki/anki.ts';
import type { Config } from '../config.ts';
import type { ApiKeyStore } from '../describe/api-key.ts';
import { describeScene } from '../describe/describe.ts';
import type { Dictionary } from '../dictionary/dictionary.ts';
import { popupEntries } from '../dictionary/display.ts';
import type { Events } from '../events.ts';
import { spawnJsonLines, type JsonLinesProcess } from '../jsonl.ts';
import type { LookupStore } from '../lookups/store.ts';
import { CANCELLED, type OcrEngine } from '../ocr/engine.ts';
import { grayRaster, type Raster } from '../ocr/image.ts';
import { ensureOverlay } from './compile.ts';

type Msg = Record<string, unknown> & { type: string };

/** The settings the helper is told about: all of them when it starts, then each one when it changes. */
export type OverlaySetting =
  | 'hotkeys'
  | 'theme'
  | 'freeCursor'
  | 'readHeight'
  | 'desktopKey'
  | 'popupStyle'
  | 'ankiConfig';
const SETTINGS: OverlaySetting[] = [
  'hotkeys',
  'theme',
  'freeCursor',
  'readHeight',
  'desktopKey',
  'popupStyle',
  'ankiConfig',
];

/** The helper's frames: %TEMP%\hotaru-<pid>-<seq>.gray. Only files named like that are read (and then deleted). */
const FRAME_FILE = /^hotaru-\d+-\d+\.gray$/;

/** Read and delete a frame the helper wrote: w*h gray bytes, row by row from the top. */
async function readFrame(file: string, w: number, h: number): Promise<Raster> {
  if (!path.isAbsolute(file) || !FRAME_FILE.test(path.basename(file)))
    throw new Error('unexpected frame file');
  try {
    return grayRaster(w, h, await fs.promises.readFile(file));
  } finally {
    await fs.promises.rm(file, { force: true });
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** How often, at most, a read reminds you that no dictionary is installed. */
const DICT_WARN_MS = 60_000;

interface OverlayDeps {
  root: string;
  config: Config;
  ocr: OcrEngine;
  dict: Dictionary;
  events: Events;
  lookups: LookupStore;
  anki: Anki;
  apiKey: ApiKeyStore;
}

export class Overlay {
  readonly #deps: OverlayDeps;
  #helper: JsonLinesProcess | null = null;
  /** The last text read: the context a scene description gets. */
  #lastText = '';
  #lastDictWarn = 0;
  /** The read in flight: released before its boxes came back (ocrCancel), or replaced by a new read, it stops between batches. */
  #reading: { seq: unknown; stop: AbortController } | null = null;

  /** What each message from the helper does. */
  readonly #handlers: Record<string, (m: Msg) => Promise<void> | void> = {
    ocr: m => this.#read(m),
    // The key was released before the boxes came back: they would never be shown.
    ocrCancel: m => {
      const reading = this.#reading;
      if (reading && reading.seq === m.seq) reading.stop.abort();
    },
    lookup: m => this.#lookup(m),
    describe: m => this.#describe(m),
    ankiCheck: m => this.#ankiCheck(m),
    anki: m => this.#ankiAdd(m),
    // The helper's popup stayed up long enough to count as a lookup.
    seen: m => {
      const item = this.#deps.lookups.record({
        term: str(m.term),
        reading: str(m.reading),
        gloss: str(m.gloss),
      });
      if (item) console.log(`[overlay] counted ${item.term} (${item.count}×)`);
    },
    log: m => console.log('[overlay]', m.msg),
  };

  constructor(deps: OverlayDeps) {
    this.#deps = deps;
  }

  get running(): boolean {
    return this.#helper !== null;
  }

  /** Compile the helper if needed, then launch it. Throws with a readable message when it can't be built or found. */
  start(): void {
    if (this.#helper) return;
    const exe = ensureOverlay(this.#deps.root);
    if (!fs.existsSync(exe))
      throw new Error(`${exe} is missing. Reinstall Hotaru.`);
    const helper = spawnJsonLines(
      exe,
      [],
      'overlay',
      msg => this.#handle(msg as Msg),
      code => {
        if (this.#helper === helper) this.#helper = null;
        console.log(`[overlay] stopped (${code})`);
      },
    );
    this.#helper = helper;
    this.update(...SETTINGS);
    console.log('[overlay] started');
  }

  stop(): void {
    const helper = this.#helper;
    this.#helper = null;
    helper?.proc.stdin.end(); // the helper exits when stdin closes
    setTimeout(() => helper?.proc.kill(), 500).unref();
  }

  /** Tell the helper the current value of these settings (from the config). */
  update(...settings: OverlaySetting[]): void {
    for (const s of settings) this.#send(this.#setting(s));
  }

  #setting(s: OverlaySetting): Msg {
    const c = this.#deps.config;
    switch (s) {
      case 'hotkeys':
        return { type: 'hotkeys', hotkeys: c.hotkeys };
      case 'theme':
        return { type: 'theme', mode: c.theme }; // auto follows Windows' app mode: Light or Dark
      case 'freeCursor':
        return { type: 'freeCursor', mode: c.freeCursor };
      case 'readHeight':
        return { type: 'readHeight', px: c.readHeight };
      case 'desktopKey':
        return {
          type: 'desktopKey',
          key: c.desktopKey,
          ignore: c.desktopKeyIgnore,
        };
      case 'popupStyle': // text size and max height in percent; applies from the next lookup on
        return {
          type: 'popupStyle',
          size: c.dictionary.textSize,
          width: c.dictionary.width,
          maxHeight: c.dictionary.maxHeight,
        };
      case 'ankiConfig': // whether the popup shows add-to-Anki buttons
        return { type: 'ankiConfig', enabled: ankiConfigured(c.anki) };
    }
  }

  #send(msg: Msg): void {
    this.#helper?.writeLine(JSON.stringify(msg));
  }

  #handle(m: Msg): void {
    const handler = this.#handlers[m.type];
    if (!handler) return;
    // A failing handler must not become an unhandled rejection, which would stop the server.
    Promise.resolve()
      .then(() => handler(m))
      .catch((e: unknown) =>
        console.error(`[overlay] ${m.type} failed:`, errorMessage(e)),
      );
  }

  /** The key went down: read the frame the helper captured and send back a box per character. */
  async #read(m: Msg): Promise<void> {
    const { ocr, dict } = this.#deps;
    let image: Raster;
    try {
      image = await readFrame(str(m.raw), Number(m.w), Number(m.h));
    } catch (e) {
      return this.#send({
        type: 'toast',
        msg: `OCR failed: ${errorMessage(e)}`,
      });
    }
    this.#reading?.stop.abort(); // a new press: the previous read is no longer wanted
    const reading = { seq: m.seq, stop: new AbortController() };
    this.#reading = reading;
    const out = await ocr.recognize(image, reading.stop.signal);
    if (this.#reading === reading) this.#reading = null;
    if (isError(out)) {
      if (out.error === CANCELLED)
        console.log(
          `[overlay] read ${String(m.seq)} stopped (released or replaced)`,
        );
      else this.#send({ type: 'toast', msg: `OCR failed: ${out.error}` });
      return;
    }
    console.log(
      `[overlay] ocr ${out.ms} ms (engine ${out.engineMs ?? '?'} ms), ${out.boxes.length} lines`,
    );
    if (out.text) this.#lastText = out.text;
    const empty = dict.whyEmpty();
    if (empty && Date.now() - this.#lastDictWarn > DICT_WARN_MS) {
      this.#lastDictWarn = Date.now();
      this.#send({ type: 'toast', msg: empty });
    }
    this.#send({
      type: 'boxes',
      scale: m.scale,
      seq: m.seq,
      lines: out.boxes.map(l => ({ chars: l.chars })),
    });
  }

  /** A word under the cursor, or (`exact`) a click on a cross-reference in the popup; `ref` is echoed back for the latter. */
  #lookup(m: Msg): void {
    const { dict, config } = this.#deps;
    const res = popupEntries(dict, config.dictionary, {
      q: str(m.q),
      exact: Boolean(m.exact),
      reading: str(m.reading) || undefined,
      merge: true,
    });
    this.#send({
      type: 'lookupResult',
      id: m.id,
      length: res.length,
      entries: res.entries,
      ...(m.ref ? { ref: true } : {}),
    });
  }

  async #describe(m: Msg): Promise<void> {
    const { config, apiKey, events } = this.#deps;
    try {
      const out = await describeScene(
        {
          image: str(m.jpeg),
          mediaType: 'image/jpeg',
          context: this.#lastText,
        },
        config.describe,
        apiKey,
      );
      events.emit({
        type: 'scene',
        text: out.text + (out.truncated ? '\n…(cut off)' : ''),
      });
      this.#send({
        type: 'toast',
        msg: 'Scene description is in the Hotaru window',
      });
    } catch (e) {
      this.#send({ type: 'toast', msg: `Describe failed: ${errorMessage(e)}` });
    }
  }

  /** Which of the popup's words are already in Anki? (The helper marks those buttons as added.) */
  async #ankiCheck(m: Msg): Promise<void> {
    const words = (Array.isArray(m.items) ? (m.items as Msg[]) : []).map(w => ({
      term: str(w.term),
      reading: str(w.reading),
    }));
    try {
      this.#send({
        type: 'ankiChecked',
        id: m.id,
        canAdd: await this.#deps.anki.canAdd(words),
      });
    } catch {
      /* Anki closed: leave the buttons as they are */
    }
  }

  async #ankiAdd(m: Msg): Promise<void> {
    try {
      await this.#deps.anki.add(m.card as AnkiCardRequest);
      this.#send({ type: 'ankiResult', id: m.id, ok: true });
    } catch (e) {
      this.#send({
        type: 'ankiResult',
        id: m.id,
        ok: false,
        error: errorMessage(e),
      });
    }
  }
}
