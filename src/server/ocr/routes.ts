// OCR: read an image, and pick or install the text reader (engine).
import { isError, type OcrSettingsResponse } from '../../shared/api.ts';
import { updateConfig } from '../config.ts';
import type { Routes } from '../http/context.ts';
import { json, readBody, readJson } from '../http/server.ts';
import type { OcrManager } from './manager.ts';

async function ocrSettings(ocr: OcrManager): Promise<OcrSettingsResponse> {
  const fallback = ocr.device === 'gpu' ? ocr.gpuFallback : null;
  return {
    engine: ocr.engine,
    device: ocr.device,
    ...(fallback ? { gpuFallback: fallback } : {}),
    ready: ocr.ready,
    error: ocr.error,
    meiki: await ocr.meikiStatus(),
  };
}

export const ocrRoutes: Routes = {
  'POST /api/ocr': async ({ ocr }, req, res) => {
    const result = await ocr.recognize(await readBody(req));
    json(res, isError(result) ? 500 : 200, result);
  },

  'GET /api/ocr/settings': async ({ ocr }, _req, res) =>
    json(res, 200, await ocrSettings(ocr)),

  // { engine } and/or { device } (where MeikiOCR runs).
  'POST /api/ocr/settings': async (
    { ocr, config, dataDir, events },
    req,
    res,
  ) => {
    const b = await readJson<{ engine?: unknown; device?: unknown }>(req);
    if (b.engine === undefined && b.device === undefined)
      return json(res, 400, { error: 'engine or device is required' });
    if (
      b.engine !== undefined &&
      b.engine !== 'windows' &&
      b.engine !== 'meiki'
    )
      return json(res, 400, { error: 'engine must be "windows" or "meiki"' });
    if (b.device !== undefined && b.device !== 'cpu' && b.device !== 'gpu')
      return json(res, 400, { error: 'device must be "cpu" or "gpu"' });
    // The device first, so that switching to MeikiOCR at the same time loads it once, in the right place.
    if (b.device !== undefined) {
      ocr.useDevice(b.device);
      updateConfig(config, dataDir, { ocrDevice: b.device });
    }
    if (b.engine !== undefined) {
      ocr.use(b.engine);
      updateConfig(config, dataDir, { ocrEngine: b.engine });
    }
    events.emit({ type: 'ocr-engine', engine: ocr.engine });
    json(res, 200, await ocrSettings(ocr));
  },

  'POST /api/ocr/models': ({ ocr, events }, _req, res) => {
    // Download in the background; progress arrives as ocr-models events.
    const emit = (): void => {
      void ocr.meikiStatus().then(m =>
        events.emit({
          type: 'ocr-models',
          downloading: m.downloading,
          pct: m.pct,
          ...(m.error ? { error: m.error } : {}),
        }),
      );
    };
    void ocr.downloadMeikiModels(emit);
    json(res, 202, {});
  },
};
