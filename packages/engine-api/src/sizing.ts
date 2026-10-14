// Pool sizing (docs/indra-pwa/01-architecture.md §5), from what the browser tells us.
//
// Speed first (the project's choice, S7): one single-threaded page worker per
// logical core. Measured on 4 cores (lab/bench/README.md, S6/S7): 4 × 1 runs a
// 30-page document 1.75x faster than 2 × 2, and beats 3 × 1, 4 × 2 and an
// oversubscribed 5 × 1. Memory is spent for it: each worker holds up to ~280 MB.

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

/** What one page worker can hold (ORT wasm, PDFium, the models, the largest page's buffers), measured in S6. */
export const WORKER_MB = 280;
/** Share of device memory the page workers may use together. */
export const MEMORY_SHARE = 0.5;
/** More workers than this stop paying off (sessions and memory per worker). */
export const MAX_WORKERS = 8;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function poolPlan(d: DeviceInfo): PoolPlan {
  const hc = Math.max(1, d.hardwareConcurrency || 1);
  let workers = clamp(hc, 1, MAX_WORKERS);
  if (d.deviceMemory) {
    // workers x 280 MB must stay within half of the device memory
    const budget = (d.deviceMemory * 1024 * MEMORY_SHARE) / WORKER_MB;
    workers = clamp(Math.min(workers, Math.floor(budget)), 1, MAX_WORKERS);
  }
  const maxPagePixels = d.deviceMemory !== undefined && d.deviceMemory <= 4 ? 20e6 : 40e6;
  return { workers, threadsPerWorker: 1, maxPagePixels };
}
