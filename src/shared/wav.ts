// A card's game audio clip ({sentence-audio}) as a WAV file: PCM, 16-bit, mono. Made by the page (capture card) and the
// server (the Desktop helper's samples). WAV needs no encoder and plays in every Anki (desktop, AnkiDroid, AnkiMobile, web).

/** The clip's sample rate: plenty for voices, and about 0.4 MB for a 13 s clip. The helper (GameAudio.cs) uses the same. */
export const CLIP_RATE = 16000;

/** `pcm` (mono, 16-bit) as a WAV file at `rate` samples per second. */
export function wavFile(pcm: Int16Array, rate: number): Uint8Array {
  const size = pcm.length * 2;
  const out = new Uint8Array(44 + size);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string): void => {
    for (let i = 0; i < 4; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  tag(0, 'RIFF');
  v.setUint32(4, 36 + size, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true); // the fmt chunk's size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // bytes per second
  v.setUint16(32, 2, true); // bytes per sample
  v.setUint16(34, 16, true); // bits per sample
  tag(36, 'data');
  v.setUint32(40, size, true);
  for (let i = 0; i < pcm.length; i++)
    v.setInt16(44 + i * 2, pcm[i] ?? 0, true);
  return out;
}
