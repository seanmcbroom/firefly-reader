// Runs native/Overlay.cs (compiled with Windows' own csc.exe): transparent click-through hover overlay over a PC game,
// plus global hotkeys and screen capture. Talks JSON lines over stdin/stdout, like OcrWorker.
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Hotkeys, OverlayRegion } from '../shared/api.ts';
import type { Config } from './config.ts';
import { saveConfig } from './config.ts';
import { describeScene } from './describe.ts';
import type { Dictionary } from './dictionary.ts';
import type { Events } from './events.ts';
import type { OcrWorker } from './ocr.ts';

type Msg = Record<string, unknown> & { type: string };

export interface OverlayDeps {
  root: string;
  config: Config;
  ocr: OcrWorker;
  dict: Dictionary;
  events: Events;
}

export class Overlay {
  readonly #d: OverlayDeps;
  #proc: ChildProcessWithoutNullStreams | null = null;
  #lastText = '';

  constructor(deps: OverlayDeps) {
    this.#d = deps;
  }

  get running(): boolean { return this.#proc !== null; }

  /** Compile the helper if needed, then launch it. Throws with a readable message on failure. */
  start(): void {
    if (this.#proc) return;
    const exe = this.#build();
    const proc = spawn(exe, [], { windowsHide: true });
    this.#proc = proc;
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try { void this.#onMessage(JSON.parse(line) as Msg); } catch (e) { console.error('[overlay] bad message:', (e as Error).message); }
      }
    });
    proc.stderr.on('data', (d: Buffer) => console.error('[overlay stderr]', d.toString().trim()));
    proc.on('exit', (code) => {
      if (this.#proc === proc) this.#proc = null;
      console.log(`[overlay] stopped (${code})`);
      this.#d.events.emit({ type: 'overlay', running: false });
    });
    this.setHotkeys(this.#d.config.hotkeys);
    const r = this.#d.config.overlayRegion;
    if (r) this.#send({ type: 'region', ...r });
    if (this.#d.config.autoOcr) this.#send({ type: 'autoOcr', enabled: true });
    console.log('[overlay] started');
    this.#d.events.emit({ type: 'overlay', running: true });
  }

  stop(): void {
    const proc = this.#proc;
    this.#proc = null;
    proc?.stdin.end(); // the helper exits when stdin closes
    setTimeout(() => proc?.kill(), 500).unref();
  }

  setHotkeys(hotkeys: Hotkeys): void {
    this.#send({ type: 'hotkeys', hotkeys });
  }

  #build(): string {
    const src = path.join(this.#d.root, 'native', 'Overlay.cs');
    const manifest = path.join(this.#d.root, 'native', 'Overlay.manifest');
    const exe = path.join(this.#d.root, 'bin', 'overlay.exe');
    const newest = Math.max(fs.statSync(src).mtimeMs, fs.statSync(manifest).mtimeMs);
    if (fs.existsSync(exe) && fs.statSync(exe).mtimeMs >= newest) return exe;
    const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    if (!fs.existsSync(csc)) throw new Error('csc.exe (.NET Framework 4) not found; cannot build the overlay helper');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    console.log('[overlay] compiling native/Overlay.cs…');
    try {
      execFileSync(csc, [
        '/nologo', '/target:winexe', '/optimize+', `/out:${exe}`, `/win32manifest:${manifest}`,
        '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', src,
      ], { encoding: 'utf8' });
    } catch (e) {
      throw new Error(`overlay helper failed to compile: ${((e as { stdout?: string }).stdout ?? '').trim()}`, { cause: e });
    }
    return exe;
  }

  #send(msg: Msg): void {
    if (this.#proc?.stdin.writable) this.#proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  async #onMessage(m: Msg): Promise<void> {
    const { ocr, dict, events, config, root } = this.#d;
    switch (m.type) {
      case 'ocr': {
        const out = await ocr.recognize(Buffer.from(String(m.png), 'base64'));
        if ('error' in out) { this.#send({ type: 'toast', msg: `OCR failed: ${out.error}` }); return; }
        if (out.text && out.text !== this.#lastText) {
          this.#lastText = out.text;
          events.emit({ type: 'ocr', text: out.text, ms: out.ms });
        }
        this.#send({ type: 'boxes', scale: m.scale, lines: out.boxes.map((l) => ({ chars: l.chars })) });
        return;
      }
      case 'lookup': {
        const res = dict.lookup(String(m.q));
        this.#send({ type: 'lookupResult', id: m.id, length: res.length, entries: res.entries });
        return;
      }
      case 'describe': {
        try {
          const out = await describeScene({ image: String(m.jpeg), mediaType: 'image/jpeg', context: this.#lastText }, config.describe);
          events.emit({ type: 'scene', text: out.text + (out.truncated ? '\n…(cut off)' : '') });
          this.#send({ type: 'toast', msg: 'Scene description is in the Blueberry window' });
        } catch (e) {
          this.#send({ type: 'toast', msg: `Describe failed: ${(e as Error).message}` });
        }
        return;
      }
      case 'region': {
        const region: OverlayRegion = { x: Number(m.x), y: Number(m.y), w: Number(m.w), h: Number(m.h) };
        config.overlayRegion = region;
        saveConfig(root, { overlayRegion: region });
        return;
      }
      case 'autoOcr':
        config.autoOcr = Boolean(m.enabled);
        saveConfig(root, { autoOcr: config.autoOcr });
        return;
      case 'log':
        console.log('[overlay]', m.msg);
        return;
    }
  }
}
