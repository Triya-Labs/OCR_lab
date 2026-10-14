import * as Comlink from 'comlink';
import type { ViewerApi } from './viewer-api';

let viewer: Comlink.Remote<ViewerApi> | null = null;

/**
 * The viewer worker: opens and renders PDFs for display, and checks the models
 * (one per tab). OCR runs in the page-worker pool (ocr.ts).
 */
export function getViewer(): Comlink.Remote<ViewerApi> {
  viewer ??= Comlink.wrap<ViewerApi>(
    new Worker(new URL('../workers/viewer.worker.ts', import.meta.url), { type: 'module' }),
  );
  return viewer;
}
