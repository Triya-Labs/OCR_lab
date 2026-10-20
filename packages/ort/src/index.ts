// onnxruntime-web (WASM execution provider) set up like indra-ocr's Python
// sessions: graph optimization "all", no CPU memory arena (it grew without bound
// on changing batch shapes), one session per model per worker.

import * as ort from 'onnxruntime-web/wasm';

export { ort };
export type Tensor = ort.Tensor;

export interface OrtConfig {
  /** The ort-wasm-simd-threaded.wasm bytes (from the verified runtime pack). */
  wasmBinary: ArrayBuffer | Uint8Array;
  /** Intra-op threads; >1 needs cross-origin isolation (SharedArrayBuffer). Default 1. */
  numThreads?: number;
}

let configured: OrtConfig | null = null;

/** Configure the runtime once per JS realm (worker), before the first session. */
export function configureOrt(cfg: OrtConfig): void {
  if (configured) {
    if (
      configured.wasmBinary !== cfg.wasmBinary ||
      (configured.numThreads ?? 1) !== (cfg.numThreads ?? 1)
    ) {
      throw new Error('onnxruntime-web is already configured differently in this realm');
    }
    return;
  }
  const threads = cfg.numThreads ?? 1;
  const canThread =
    typeof SharedArrayBuffer !== 'undefined' && (globalThis.crossOriginIsolated ?? true);
  ort.env.wasm.wasmBinary = cfg.wasmBinary;
  ort.env.wasm.numThreads = canThread ? threads : 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  configured = cfg;
}

export function ortThreads(): number {
  return ort.env.wasm.numThreads ?? 1;
}

export interface RunStats {
  runs: number;
  totalMs: number;
}

/** An InferenceSession with cumulative timing. */
export class Session {
  readonly stats: RunStats = { runs: 0, totalMs: 0 };

  private constructor(
    readonly name: string,
    readonly inner: ort.InferenceSession,
  ) {}

  static async create(name: string, model: ArrayBuffer | Uint8Array): Promise<Session> {
    if (!configured) throw new Error('call configureOrt() before creating sessions');
    const bytes = model instanceof Uint8Array ? model : new Uint8Array(model);
    const inner = await ort.InferenceSession.create(bytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      enableCpuMemArena: false,
    });
    return new Session(name, inner);
  }

  get inputNames(): readonly string[] {
    return this.inner.inputNames;
  }

  get outputNames(): readonly string[] {
    return this.inner.outputNames;
  }

  /** `fetches`: only these outputs (the others are not computed when the graph allows it). */
  async run(
    feeds: Record<string, ort.Tensor>,
    fetches?: readonly string[],
  ): Promise<Record<string, ort.Tensor>> {
    const t0 = performance.now();
    // Feed only the inputs the graph declares (exports drop unused ones, as Python's MathReader handles).
    const used: Record<string, ort.Tensor> = {};
    for (const n of this.inner.inputNames) {
      const t = feeds[n];
      if (!t) throw new Error(`${this.name}: missing input ${n}`);
      used[n] = t;
    }
    const out = await (fetches ? this.inner.run(used, [...fetches]) : this.inner.run(used));
    this.stats.runs++;
    this.stats.totalMs += performance.now() - t0;
    return out as Record<string, ort.Tensor>;
  }

  async release(): Promise<void> {
    await this.inner.release();
  }
}

// ---------------------------------------------------------------------------
// Tensor helpers
// ---------------------------------------------------------------------------

export function f32(data: Float32Array, dims: readonly number[]): ort.Tensor {
  return new ort.Tensor('float32', data, dims);
}

export function i64(
  values: ArrayLike<number> | BigInt64Array,
  dims: readonly number[],
): ort.Tensor {
  const data =
    values instanceof BigInt64Array
      ? values
      : BigInt64Array.from(Array.from(values, (v) => BigInt(v)));
  return new ort.Tensor('int64', data, dims);
}

export function bool(values: ArrayLike<boolean | number>, dims: readonly number[]): ort.Tensor {
  return new ort.Tensor('bool', Uint8Array.from(Array.from(values, (v) => (v ? 1 : 0))), dims);
}

/** An int64 tensor's values as numbers (ids, lengths: all well inside 2^53). */
export function int64ToNumbers(t: ort.Tensor): number[] {
  return Array.from(t.data as BigInt64Array, (v) => Number(v));
}
