// Video sources: capture cards (getUserMedia). Desktop mode uses the native overlay helper instead.

/** Pseudo-source: no video; the native overlay helper captures the real screen. */
export const DESKTOP_SOURCE = 'desktop';

/** Size of the grayscale thumbnail auto-read compares between frames. */
const THUMB_W = 160,
  THUMB_H = 40;

export interface GrabOptions {
  /** Normalized 0..1 crop rectangle; whole frame if omitted. */
  crop?: Region | null;
  /** Upscale (max 3x) until the crop is at least this tall. */
  minHeight?: number;
  /** Downscale so the longest edge is at most this. */
  maxLong?: number;
}

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class Capture {
  /** Current source: a camera deviceId or DESKTOP_SOURCE. */
  source: string | null = null;

  readonly #video: HTMLVideoElement;
  #thumb: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null =
    null;

  constructor(video: HTMLVideoElement) {
    this.#video = video;
  }

  /**
   * List video inputs. Their names are hidden until camera permission is granted, so only then is permission asked for, which
   * briefly opens a camera. Once granted, listing does not touch the capture card (so it stays free for other apps).
   */
  async listCameras(): Promise<MediaDeviceInfo[]> {
    const inputs = async (): Promise<MediaDeviceInfo[]> =>
      (await navigator.mediaDevices.enumerateDevices()).filter(
        d => d.kind === 'videoinput',
      );
    let cameras = await inputs();
    if (cameras.some(d => !d.label)) {
      const tmp = await navigator.mediaDevices.getUserMedia({ video: true });
      tmp.getTracks().forEach(t => t.stop());
      cameras = await inputs();
    }
    return cameras;
  }

  /** Open a capture card (by deviceId) at up to 1080p30 and show it, releasing the previous one. */
  async useCamera(deviceId: string): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        deviceId: { exact: deviceId },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 30 },
      },
    });
    this.#stopStream();
    this.#video.srcObject = stream;
    this.source = deviceId;
  }

  /** Desktop overlay mode: release the camera so other apps can use it. */
  useDesktop(): void {
    this.#stopStream();
    this.#video.srcObject = null;
    this.source = DESKTOP_SOURCE;
  }

  /** The current frame (or a crop of it) on a new canvas, scaled as asked. Throws before the first frame. */
  grab({ crop, minHeight, maxLong }: GrabOptions = {}): HTMLCanvasElement {
    const v = this.#video;
    const vw = v.videoWidth,
      vh = v.videoHeight;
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

  /** Small grayscale copy of `crop` (0..1 of the frame), for cheap change detection. Null until a frame exists. */
  thumbnail(crop: Region): Uint8Array | null {
    const v = this.#video;
    const w = THUMB_W,
      h = THUMB_H;
    if (!v.videoWidth || !v.videoHeight || v.readyState < 2) return null;
    if (!this.#thumb) {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.imageSmoothingQuality = 'medium';
      this.#thumb = { canvas, ctx };
    }
    const sw = Math.max(1, Math.round(crop.w * v.videoWidth)),
      sh = Math.max(1, Math.round(crop.h * v.videoHeight));
    this.#thumb.ctx.drawImage(
      v,
      Math.round(crop.x * v.videoWidth),
      Math.round(crop.y * v.videoHeight),
      sw,
      sh,
      0,
      0,
      w,
      h,
    );
    const px = this.#thumb.ctx.getImageData(0, 0, w, h).data;
    const out = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < out.length; i++, j += 4)
      out[i] =
        ((px[j] ?? 0) * 3 + (px[j + 1] ?? 0) * 6 + (px[j + 2] ?? 0)) / 10;
    return out;
  }

  #stopStream(): void {
    const old = this.#video.srcObject;
    if (old instanceof MediaStream) old.getTracks().forEach(t => t.stop());
  }
}

/** Encode a canvas as an image file (e.g. image/png). */
export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      b => (b ? resolve(b) : reject(new Error('could not encode frame'))),
      type,
    );
  });
}
