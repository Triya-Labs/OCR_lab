// Pool sizing (docs/indra-pwa/01-architecture.md §5), from what the browser tells us.

export interface DeviceInfo {
  /** navigator.hardwareConcurrency */
  hardwareConcurrency: number;
  /** globalThis.crossOriginIsolated (SharedArrayBuffer, so WASM threads) */
  crossOriginIsolated: boolean;
  /** navigator.deviceMemory in GB (Chromium only; rounded down, capped at 8) */
  deviceMemory?: number;
}

export interface PoolPlan {
  workers: number;
  threadsPerWorker: number;
  /** Largest page render (pixels): lower on small devices; larger pages render at a lower dpi. */
  maxPagePixels: number;
}

/** About what one page worker holds: ORT wasm, PDFium, the models and page buffers. */
export const WORKER_MB = 120;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function poolPlan(d: DeviceInfo): PoolPlan {
  const hc = Math.max(1, d.hardwareConcurrency || 1);
  let workers = d.crossOriginIsolated ? clamp(Math.floor(hc / 2), 1, 4) : clamp(hc - 1, 1, 4);
  const threadsPerWorker = d.crossOriginIsolated && hc >= 2 ? 2 : 1;
  if (d.deviceMemory) {
    // workers x 120 MB must stay under a quarter of the device memory
    const budget = (d.deviceMemory * 1024 * 0.25) / WORKER_MB;
    workers = clamp(Math.min(workers, Math.floor(budget)), 1, 4);
  }
  const maxPagePixels = d.deviceMemory !== undefined && d.deviceMemory <= 4 ? 20e6 : 40e6;
  return { workers, threadsPerWorker, maxPagePixels };
}
