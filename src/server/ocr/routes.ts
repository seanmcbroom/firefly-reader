// OCR: read an image, and pick or install the text reader (engine). Changes of the reader's state reach the page as `ocr`
// events (main.ts), the models' download as `ocr-models` events.
import {
  OCR_DEVICES,
  OCR_ENGINES,
  isError,
  type Accepted,
  type OcrSettingsRequest,
  type OcrSettingsResponse,
} from '../../shared/api.ts';
import type { Routes } from '../http/context.ts';
import { HttpError, json, readBody, readJson } from '../http/server.ts';
import { bool, oneOf } from '../http/validate.ts';
import type { OcrManager } from './manager.ts';

async function ocrSettings(ocr: OcrManager): Promise<OcrSettingsResponse> {
  const fallback = ocr.device === 'gpu' ? ocr.gpuFallback : null;
  return {
    engine: ocr.engine,
    device: ocr.device,
    vertical: ocr.vertical,
    ...(fallback ? { gpuFallback: fallback } : {}),
    ready: ocr.ready,
    error: ocr.error,
    meiki: await ocr.meikiStatus(),
  };
}

export const ocrRoutes: Routes = {
  // The body is a PNG.
  'POST /api/ocr': async ({ ocr }, req, res) => {
    const result = await ocr.recognize(await readBody(req));
    json(res, isError(result) ? 500 : 200, result);
  },

  'GET /api/ocr/settings': async ({ ocr }, _req, res) =>
    json(res, 200, await ocrSettings(ocr)),

  // Any of { engine }, { device } (where MeikiOCR runs) and { vertical } (MeikiOCR also reads vertical text).
  'POST /api/ocr/settings': async ({ ocr, saveConfig }, req, res) => {
    const b =
      await readJson<Partial<Record<keyof OcrSettingsRequest, unknown>>>(req);
    if (
      b.engine === undefined &&
      b.device === undefined &&
      b.vertical === undefined
    )
      throw new HttpError(400, 'engine, device or vertical is required');
    const engine =
      b.engine === undefined
        ? undefined
        : oneOf('engine', OCR_ENGINES, b.engine);
    const device =
      b.device === undefined
        ? undefined
        : oneOf('device', OCR_DEVICES, b.device);
    const vertical =
      b.vertical === undefined ? undefined : bool('vertical', b.vertical);
    // The device and vertical first, so that switching to MeikiOCR at the same time loads it once, as set.
    if (device) ocr.useDevice(device);
    if (vertical !== undefined) ocr.useVertical(vertical);
    if (engine) ocr.use(engine);
    saveConfig({
      ...(device ? { ocrDevice: device } : {}),
      ...(vertical !== undefined ? { ocrVertical: vertical } : {}),
      ...(engine ? { ocrEngine: engine } : {}),
    });
    json(res, 200, await ocrSettings(ocr));
  },

  // Download the MeikiOCR models in the background; progress arrives as `ocr-models` events.
  'POST /api/ocr/models': ({ ocr, events }, _req, res) => {
    void ocr.downloadMeikiModels(m =>
      events.emit({ type: 'ocr-models', ...m }),
    );
    json(res, 202, {} satisfies Accepted);
  },
};
