// OCR: read an image, and pick the text reader (engine) and how MeikiOCR runs. Changes of the reader's state reach the page
// as `ocr` events (main.ts).
import {
  OCR_DEVICES,
  OCR_ENGINES,
  isError,
  type OcrSettingsRequest,
  type OcrSettingsResponse,
} from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { HttpError, json, readBody, readJson } from '../http/server.ts';
import { bool, oneOf } from '../http/validate.ts';
import type { OcrManager } from './manager.ts';

function ocrSettings(ocr: OcrManager): OcrSettingsResponse {
  const fallback = ocr.device === 'gpu' ? ocr.gpuFallback : null;
  return {
    engine: ocr.engine,
    device: ocr.device,
    vertical: ocr.vertical,
    ...(fallback ? { gpuFallback: fallback } : {}),
    ready: ocr.ready,
    error: ocr.error,
    meiki: ocr.meikiStatus(),
  };
}

export const ocrRoutes: Routes = {
  // The body is a PNG.
  'POST /api/ocr': async ({ ocr }, req, res) => {
    const result = await ocr.recognize(await readBody(req));
    json(res, isError(result) ? 500 : 200, result);
  },

  'GET /api/ocr/settings': ({ ocr }, _req, res) =>
    json(res, 200, ocrSettings(ocr)),

  // Any of { engine }, { device } (where MeikiOCR runs) and { vertical } (MeikiOCR also reads vertical text).
  'POST /api/ocr/settings': async ({ ocr, saveConfig, overlay }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof OcrSettingsRequest, unknown>>>(req);
    if (
      b.engine === undefined &&
      b.device === undefined &&
      b.vertical === undefined
    )
      throw new HttpError(400, 'engine, device or vertical is required');
    const given = <T>(v: unknown, check: (v: unknown) => T): T | undefined =>
      v === undefined ? undefined : check(v);
    const engine = given(b.engine, v => oneOf('engine', OCR_ENGINES, v));
    const device = given(b.device, v => oneOf('device', OCR_DEVICES, v));
    const vertical = given(b.vertical, v => bool('vertical', v));
    // The device and vertical first, so that switching to MeikiOCR at the same time loads it once, as set.
    if (device) ocr.useDevice(device);
    if (vertical !== undefined) ocr.useVertical(vertical);
    if (engine) ocr.use(engine);
    saveConfig({
      ...(device ? { ocrDevice: device } : {}),
      ...(vertical !== undefined ? { ocrVertical: vertical } : {}),
      ...(engine ? { ocrEngine: engine } : {}),
    });
    // Desktop mode reads a column through the cursor too while MeikiOCR reads vertical text.
    if (engine || vertical !== undefined) overlay.update('readArea');
    json(res, 200, ocrSettings(ocr));
  },
};
