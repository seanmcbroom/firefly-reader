// Video sources: capture cards (getUserMedia). PC games use the native desktop overlay instead.

/** Pseudo-source: no video; the native overlay helper captures the real screen. */
export const DESKTOP_SOURCE = 'desktop';

export interface GrabOptions {
  /** Normalized 0..1 crop rectangle; whole frame if omitted. */
  crop?: Region | null;
  /** Upscale (max 3x) until the crop is at least this tall. */
  minHeight?: number;
  /** Downscale so the longest edge is at most this. */
  maxLong?: number;
}

export interface Region { x: number; y: number; w: number; h: number }

export class Capture {
  /** Current source: a camera deviceId or DESKTOP_SOURCE. */
  source: string | null = null;

  readonly #video: HTMLVideoElement;

  constructor(video: HTMLVideoElement) {
    this.#video = video;
  }

  /** Ask for camera permission once (so labels are visible), then list video inputs. */
  async listCameras(): Promise<MediaDeviceInfo[]> {
    const tmp = await navigator.mediaDevices.getUserMedia({ video: true });
    tmp.getTracks().forEach((t) => t.stop());
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput');
  }

  async useCamera(deviceId: string): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
    });
    this.#setStream(stream, deviceId);
  }

  /** Desktop overlay mode: release the camera so other apps can use it. */
  useDesktop(): void {
    const old = this.#video.srcObject;
    if (old instanceof MediaStream) old.getTracks().forEach((t) => t.stop());
    this.#video.srcObject = null;
    this.source = DESKTOP_SOURCE;
  }

  grab({ crop, minHeight, maxLong }: GrabOptions = {}): HTMLCanvasElement {
    const v = this.#video;
    const vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) throw new Error('No video yet');
    const sx = crop ? Math.round(crop.x * vw) : 0;
    const sy = crop ? Math.round(crop.y * vh) : 0;
    const sw = crop ? Math.max(1, Math.round(crop.w * vw)) : vw;
    const sh = crop ? Math.max(1, Math.round(crop.h * vh)) : vh;
    let scale = 1;
    if (minHeight && sh < minHeight) scale = Math.min(3, minHeight / sh);
    if (maxLong) scale = Math.min(scale, maxLong / Math.max(sw, sh));

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(sw * scale);
    canvas.height = Math.round(sh * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(v, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  #setStream(stream: MediaStream, source: string): void {
    const old = this.#video.srcObject;
    if (old instanceof MediaStream) old.getTracks().forEach((t) => t.stop());
    this.#video.srcObject = stream;
    this.source = source;
  }
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode frame'))), type, quality);
  });
}
