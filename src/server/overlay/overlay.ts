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
  type OcrLine,
  type OcrResult,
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
  | 'readArea'
  | 'desktopKey'
  | 'popupStyle'
  | 'ankiConfig';
const SETTINGS: OverlaySetting[] = [
  'hotkeys',
  'theme',
  'freeCursor',
  'readArea',
  'desktopKey',
  'popupStyle',
  'ankiConfig',
];

/** The helper's frames: %TEMP%\firefly-<pid>-<n>.gray. Only files named like that are read (and then deleted). */
const FRAME_FILE = /^firefly-\d+-\d+\.gray$/;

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

/**
 * One part of a read: the gray frame file `raw` of `w`×`h` pixels at `x`, `y` in the area the helper read. `keep` says which
 * of its lines count (a desktop cross: the row band keeps rows, the column band columns); absent, all of them.
 */
export interface Frame {
  raw: string;
  x: number;
  y: number;
  w: number;
  h: number;
  keep?: 'rows' | 'columns';
}

/** The `frames` of an `ocr` message: one or two, else null. */
function parseFrames(v: unknown): Frame[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > 2) return null;
  const frames: Frame[] = [];
  for (const f of v as Record<string, unknown>[]) {
    const { raw, x, y, w, h, keep } = f;
    if (typeof raw !== 'string' || ![x, y, w, h].every(Number.isInteger))
      return null;
    frames.push({
      raw,
      x: x as number,
      y: y as number,
      w: w as number,
      h: h as number,
      ...(keep === 'rows' || keep === 'columns' ? { keep } : {}),
    });
  }
  return frames;
}

/** A frame's lines as the read area sees them: only those it keeps, moved by its position. */
export function placeLines(out: OcrResult, frame: Frame): OcrLine[] {
  const { x, y, keep } = frame;
  return out.boxes
    .filter(l => !keep || (keep === 'columns') === Boolean(l.vertical))
    .map(l => ({
      ...l,
      chars: l.chars.map(c => ({ ...c, x: c.x + x, y: c.y + y })),
    }));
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
    ankiOpen: m => this.#ankiOpen(m),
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
      throw new Error(`${exe} is missing. Reinstall Firefly.`);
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
      case 'readArea': // the desktop strip; a column too when vertical text is read
        return {
          type: 'readArea',
          px: c.readHeight,
          columns: c.ocrEngine === 'meiki' && c.ocrVertical,
        };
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

  /**
   * The key went down: read the frames the helper captured (the whole screen, a strip, or a strip and a column) and send back a
   * box per character, in pixels of the area it read.
   */
  async #read(m: Msg): Promise<void> {
    const { ocr, dict } = this.#deps;
    const frames = parseFrames(m.frames);
    if (!frames)
      return this.#send({ type: 'toast', msg: 'OCR failed: bad frames' });
    // Every file is read, and so deleted, even when another one fails.
    const settled = await Promise.allSettled(
      frames.map(async frame => ({
        frame,
        image: await readFrame(frame.raw, frame.w, frame.h),
      })),
    );
    const parts: { frame: Frame; image: Raster }[] = [];
    for (const r of settled) {
      if (r.status === 'rejected')
        return this.#send({
          type: 'toast',
          msg: `OCR failed: ${errorMessage(r.reason)}`,
        });
      parts.push(r.value);
    }
    this.#reading?.stop.abort(); // a new press: the previous read is no longer wanted
    const reading = { seq: m.seq, stop: new AbortController() };
    this.#reading = reading;
    const lines: OcrLine[] = [];
    let ms = 0;
    let engineMs: number | undefined;
    let error: string | null = null;
    for (const { frame, image } of parts) {
      const out = reading.stop.signal.aborted
        ? { error: CANCELLED }
        : await ocr.recognize(image, reading.stop.signal);
      if (isError(out)) {
        error = out.error;
        break;
      }
      lines.push(...placeLines(out, frame));
      ms += out.ms;
      if (out.engineMs !== undefined) engineMs = (engineMs ?? 0) + out.engineMs;
    }
    if (this.#reading === reading) this.#reading = null;
    if (error !== null) {
      if (error === CANCELLED)
        console.log(
          `[overlay] read ${String(m.seq)} stopped (released or replaced)`,
        );
      else this.#send({ type: 'toast', msg: `OCR failed: ${error}` });
      return;
    }
    console.log(
      `[overlay] ocr ${ms} ms (engine ${engineMs ?? '?'} ms), ${lines.length} lines` +
        (parts.length > 1 ? ` from ${parts.length} frames` : ''),
    );
    const text = lines.map(l => l.text).join('\n');
    if (text) this.#lastText = text;
    const empty = dict.whyEmpty();
    if (empty && Date.now() - this.#lastDictWarn > DICT_WARN_MS) {
      this.#lastDictWarn = Date.now();
      this.#send({ type: 'toast', msg: empty });
    }
    this.#send({
      type: 'boxes',
      seq: m.seq,
      lines: lines.map(l => ({
        chars: l.chars,
        ...(l.vertical ? { vertical: true } : {}),
      })),
    });
  }

  /** A word under the cursor, or (`exact`) a click on a cross-reference in a popup. */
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
        msg: 'Scene description is in the Firefly window',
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

  /** Adds a card. The answer carries its note id, which the button then opens. */
  #ankiAdd(m: Msg): Promise<void> {
    return this.#ankiReply(m, async () => ({
      noteId: await this.#deps.anki.add(m.card as AnkiCardRequest),
    }));
  }

  /** Shows the word's card in Anki's browser: the note added from the popup (`noteId`), else the word's note in the deck. */
  #ankiOpen(m: Msg): Promise<void> {
    const noteId = Number.isSafeInteger(m.noteId) ? (m.noteId as number) : 0;
    return this.#ankiReply(m, async () => {
      await this.#deps.anki.open({
        term: str(m.term),
        reading: str(m.reading),
        ...(noteId > 0 ? { noteId } : {}),
      });
      return {};
    });
  }

  /** Answers an Anki request with `ankiResult`: ok, with what `call` gives, or why it failed. */
  async #ankiReply(
    m: Msg,
    call: () => Promise<Record<string, unknown>>,
  ): Promise<void> {
    try {
      this.#send({ type: 'ankiResult', id: m.id, ok: true, ...(await call()) });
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
