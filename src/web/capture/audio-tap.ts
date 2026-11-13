// AudioWorklet processor for card clips (game-audio.ts): keeps the last 60 s of its input, mixed to mono, in a ring indexed by
// the context's frame number, and answers {id, from, to} (frame numbers) with those samples. Runs on the audio thread and
// outputs nothing (game-audio.ts mutes its output, which only keeps it running).

// The AudioWorklet scope's globals, which the DOM lib doesn't have.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new () => AudioWorkletProcessor,
): void;
declare const currentFrame: number;
declare const sampleRate: number;

const RING_SECONDS = 60;

/** A request for the samples of frames `from` to `to`, answered with the same `id`. */
interface ClipRequest {
  id: number;
  from: number;
  to: number;
}

class AudioTap extends AudioWorkletProcessor {
  readonly #ring = new Float32Array(sampleRate * RING_SECONDS);
  /** The frame after the newest one in the ring. */
  #end = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ClipRequest>) => {
      const len = this.#ring.length;
      const from = Math.max(e.data.from, this.#end - len, 0);
      const to = Math.min(e.data.to, this.#end);
      const pcm = new Float32Array(Math.max(0, to - from));
      for (let f = from; f < to; f++) pcm[f - from] = this.#ring[f % len] ?? 0;
      this.port.postMessage({ id: e.data.id, pcm }, [pcm.buffer]);
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0] ?? [];
    const n = channels[0]?.length ?? 128; // no input connected: a quantum of silence, so frame numbers stay time
    const len = this.#ring.length;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (const ch of channels) sum += ch[i] ?? 0;
      this.#ring[(currentFrame + i) % len] = channels.length
        ? sum / channels.length
        : 0;
    }
    this.#end = currentFrame + n;
    return true;
  }
}

registerProcessor('audio-tap', AudioTap);

export {};
