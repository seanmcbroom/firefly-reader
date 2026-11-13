// The capture card's sound, kept for card clips ({sentence-audio}): the card's own audio input, mixed to mono 16 kHz into a
// 60 s ring by an AudioWorklet (audio-tap.ts). Only while a camera is open and a card field uses the token (Reader.syncAudio);
// nothing is played or saved. Positions are the AudioContext's frame numbers, so they are points in time.
import { CLIP_RATE } from '../../shared/wav.ts';
import { errorMessage } from '../lib/util.ts';

/** An answer from the worklet: the samples asked for under `id`. */
interface ClipReply {
  id: number;
  pcm: Float32Array;
}

/** A clip request the worklet doesn't answer by then has lost its context (closed meanwhile): give up on it. */
const REPLY_TIMEOUT_MS = 2000;

/** Chrome adds a USB device's vendor:product id to its names: "USB Video (534d:2109)". */
const usbId = (label: string): string =>
  /\(([0-9a-f]{4}:[0-9a-f]{4})\)\s*$/i.exec(label)?.[1]?.toLowerCase() ?? '';

/**
 * The audio input of the capture card whose video input is `videoId`: the one in the same device group, else the one with
 * the same USB id. Device names and groups are hidden until microphone permission is granted, so it is asked for first.
 */
async function matchingInput(videoId: string): Promise<string | null> {
  let devices = await navigator.mediaDevices.enumerateDevices();
  if (devices.some(d => d.kind === 'audioinput' && !d.label)) {
    const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
    tmp.getTracks().forEach(t => t.stop());
    devices = await navigator.mediaDevices.enumerateDevices();
  }
  const video = devices.find(
    d => d.kind === 'videoinput' && d.deviceId === videoId,
  );
  if (!video) return null;
  // "default" and "communications" are Windows' aliases for another input.
  const inputs = devices.filter(
    d =>
      d.kind === 'audioinput' &&
      d.deviceId !== 'default' &&
      d.deviceId !== 'communications',
  );
  const id = usbId(video.label);
  const match =
    inputs.find(d => video.groupId && d.groupId === video.groupId) ??
    inputs.find(d => id && usbId(d.label) === id);
  return match?.deviceId ?? null;
}

export class GameAudio {
  /** Why the capture card's audio isn't recorded, or '' once it is (or recording is turned off). */
  onProblem: ((problem: string) => void) | null = null;

  #camera: string | null = null;
  /** Bumped by every set(): a start that finds it changed was overtaken and undoes itself. */
  #gen = 0;
  #ctx: AudioContext | null = null;
  #node: AudioWorkletNode | null = null;
  #stream: MediaStream | null = null;
  #ids = 0;
  readonly #waiting = new Map<number, (pcm: Float32Array) => void>();
  /** A context started without a user gesture may be suspended: the next click or key resumes it. */
  readonly #resume = (): void => {
    if (this.#ctx?.state === 'suspended') void this.#ctx.resume();
  };

  get recording(): boolean {
    return this.#node !== null;
  }

  /** The newest position (in CLIP_RATE samples). */
  now(): number {
    return this.#ctx ? Math.round(this.#ctx.currentTime * CLIP_RATE) : 0;
  }

  /** Record the audio of capture card `camera` (its video deviceId), or stop (null). */
  async set(camera: string | null): Promise<void> {
    if (camera === this.#camera) return;
    this.#camera = camera;
    const gen = ++this.#gen;
    this.#stop();
    if (!camera) {
      this.onProblem?.('');
      return;
    }
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    try {
      const input = await matchingInput(camera);
      if (gen !== this.#gen) return;
      if (!input) {
        this.onProblem?.(
          "This capture card's audio input wasn't found, so its cards get no {sentence-audio}.",
        );
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: input },
          // Game sound, not a voice call: nothing filtered out or levelled.
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      ctx = new AudioContext({ sampleRate: CLIP_RATE });
      await ctx.audioWorklet.addModule(
        new URL('./audio-tap.js', import.meta.url),
      );
      if (gen !== this.#gen) throw new Error('overtaken');
      const node = new AudioWorkletNode(ctx, 'audio-tap');
      node.port.onmessage = (e: MessageEvent<ClipReply>) => {
        this.#waiting.get(e.data.id)?.(e.data.pcm);
        this.#waiting.delete(e.data.id);
      };
      // The worklet only runs while connected to the output; at gain 0 nothing is heard.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      ctx
        .createMediaStreamSource(stream)
        .connect(node)
        .connect(mute)
        .connect(ctx.destination);
      this.#ctx = ctx;
      this.#node = node;
      this.#stream = stream;
      document.addEventListener('pointerdown', this.#resume);
      document.addEventListener('keydown', this.#resume);
      this.#resume();
      this.onProblem?.('');
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      void ctx?.close();
      if (gen === this.#gen)
        this.onProblem?.(
          `The capture card's audio can't be recorded: ${errorMessage(e)}`,
        );
    }
  }

  /** The samples from position `from` to `to`, cut to what the ring still holds; empty when not recording. */
  clip(from: number, to: number): Promise<Int16Array> {
    const node = this.#node;
    if (!node || to <= from) return Promise.resolve(new Int16Array(0));
    const id = ++this.#ids;
    return new Promise(resolve => {
      const done = (pcm: Float32Array): void => {
        clearTimeout(timer);
        const out = new Int16Array(pcm.length);
        for (let i = 0; i < pcm.length; i++)
          out[i] = Math.round(Math.max(-1, Math.min(1, pcm[i] ?? 0)) * 32767);
        resolve(out);
      };
      const timer = window.setTimeout(() => {
        this.#waiting.delete(id);
        done(new Float32Array(0));
      }, REPLY_TIMEOUT_MS);
      this.#waiting.set(id, done);
      node.port.postMessage({ id, from, to });
    });
  }

  #stop(): void {
    this.#stream?.getTracks().forEach(t => t.stop());
    void this.#ctx?.close();
    for (const done of this.#waiting.values()) done(new Float32Array(0));
    this.#waiting.clear();
    document.removeEventListener('pointerdown', this.#resume);
    document.removeEventListener('keydown', this.#resume);
    this.#ctx = null;
    this.#node = null;
    this.#stream = null;
  }
}
