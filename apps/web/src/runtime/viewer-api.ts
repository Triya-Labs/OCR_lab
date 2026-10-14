// The viewer worker's API (shared types; the worker implements it, the UI calls it via Comlink).

import type { PageResult } from '@ocr-lab/engine-api';
import type { TextLayerStats } from '@ocr-lab/formats/searchable';

export interface OpenResult {
  ok: boolean;
  /** PdfErrorCode when !ok ('password' asks for a password). */
  code?: string;
  message?: string;
  pageCount?: number;
  /** Page sizes in points, as rendered (/Rotate applied). */
  sizes?: [number, number][];
}

export interface RenderedPage {
  index: number;
  width: number;
  height: number;
  /** RGBA pixels (gray expanded), transferable into ImageData. */
  rgba: Uint8ClampedArray;
  ms: number;
}

export interface ModelCheck {
  model: string;
  ok: boolean;
  loadMs: number;
  runMs: number;
  outputs: string;
  error?: string;
}

export interface EngineInfo {
  pdfiumMs: number;
  ortMs: number;
  ortThreads: number;
  crossOriginIsolated: boolean;
}

export interface ViewerApi {
  init(): Promise<EngineInfo>;
  open(bytes: Uint8Array, password?: string): Promise<OpenResult>;
  render(index: number, scale: number): Promise<RenderedPage>;
  checkModels(files: string[]): Promise<ModelCheck[]>;
  /**
   * The searchable PDF: the PDF (its own copy, opened apart from the displayed
   * one) with an invisible text layer from these page results.
   */
  searchablePdf(
    bytes: Uint8Array,
    password: string | null,
    pages: PageResult[],
  ): Promise<{ pdf: Uint8Array; stats: TextLayerStats }>;
}
