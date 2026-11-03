// The page-worker pool (docs/indra-pwa/01-architecture.md §5): a queue of pages
// shared by N workers, results streamed as they finish (out of order) with the
// in-order frontier tracked, cancellation (cooperative first, then terminate a
// worker that does not stop), recycling after N pages, and error isolation (a
// failing page or a crashed worker gives an error page; the document goes on;
// a worker that cannot open the document drops out, and the run fails only when
// none can). Runs are serialised: a run started while a cancelled one winds down
// waits for it, so the two never share workers.
// Workers are abstract here, so the scheduling is tested without browsers.

import {
  errorPage,
  type DocumentResult,
  type EngineOptions,
  type PageProgress,
  type PageResult,
} from './contract';

/** One page worker as the pool drives it (a Comlink-wrapped Worker in the app). */
export interface PageWorker {
  /** Open a document in this worker (each worker holds its own copy). */
  open(bytes: Uint8Array, password: string | null, options: EngineOptions): Promise<void>;
  /** Process one page; errors inside the pipeline come back as an error page. */
  process(index: number, onProgress: (p: PageProgress) => void): Promise<PageResult>;
  /** Ask the running page to stop at its next stage boundary (process then rejects). */
  cancel(): void;
  /** Stop the worker now (it cannot be used again). */
  terminate(): void;
}

export interface PoolOptions {
  /** Number of workers. */
  size: number;
  /** Replace a worker after it has processed this many pages (WASM memory never shrinks). */
  recycleAfter?: number;
  /** After a cancel, how long a running page may take to stop before its worker is terminated. */
  cancelGraceMs?: number;
}

export interface PoolDocument {
  bytes: Uint8Array;
  password?: string | null;
  options: EngineOptions;
  pageCount: number;
  /** Pages to process, in the order they are read (default: all). */
  pages?: number[];
}

export interface RunHooks {
  signal?: AbortSignal;
  /** A page finished (any order); `doc` is the live document state. */
  onPage?: (page: PageResult, doc: DocumentResult & { order: number[] }) => void;
  onProgress?: (p: PageProgress) => void;
}

interface Slot {
  id: number;
  worker: PageWorker | null;
  pages: number;
  doc: PoolDocument | null;
}

export interface PoolStats {
  /** Workers created so far (initial ones, recycled and replaced ones). */
  created: number;
  /** Workers terminated (recycled, crashed or not stopping after a cancel). */
  terminated: number;
}

class Cancelled extends Error {
  override name = 'AbortError';
}

export class PagePool {
  readonly stats: PoolStats = { created: 0, terminated: 0 };
  private readonly slots: Slot[];
  private readonly recycleAfter: number;
  private readonly cancelGraceMs: number;
  /** Settles when the last run started has fully stopped (every worker loop exited). */
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly factory: () => PageWorker,
    opts: PoolOptions,
  ) {
    if (opts.size < 1) throw new Error('a pool needs at least one worker');
    this.slots = Array.from({ length: opts.size }, (_, id) => ({
      id,
      worker: null,
      pages: 0,
      doc: null,
    }));
    this.recycleAfter = opts.recycleAfter ?? 100;
    this.cancelGraceMs = opts.cancelGraceMs ?? 2000;
  }

  get size(): number {
    return this.slots.length;
  }

  /**
   * Process a document's pages; resolves when all are done or the run is cancelled.
   * Waits first for an earlier run to stop (cancel it to make that quick).
   */
  async run(
    doc: PoolDocument,
    hooks: RunHooks = {},
  ): Promise<DocumentResult & { order: number[] }> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((r) => (release = r));
    try {
      await prev;
      return await this.runNow(doc, hooks);
    } finally {
      release();
    }
  }

  private async runNow(
    doc: PoolDocument,
    hooks: RunHooks,
  ): Promise<DocumentResult & { order: number[] }> {
    const t0 = Date.now();
    const order = doc.pages ?? Array.from({ length: doc.pageCount }, (_, i) => i);
    const result: DocumentResult & { order: number[] } = {
      pageCount: doc.pageCount,
      pages: new Array<PageResult | null>(doc.pageCount).fill(null),
      done: 0,
      inOrder: 0,
      cancelled: false,
      ms: 0,
      order,
    };
    const queue = order.slice();
    const signal = hooks.signal;
    let aborted = signal?.aborted ?? false;
    const onAbort: (() => void)[] = [];
    const abortListener = () => {
      aborted = true;
      for (const f of onAbort.splice(0)) f();
    };
    signal?.addEventListener('abort', abortListener);
    // Workers that could open the document, and the first error that stopped one.
    const opened = new Set<Slot>();
    let slotError: unknown = null;

    const record = (r: PageResult) => {
      if (result.pages[r.index]) return;
      result.pages[r.index] = r;
      result.done++;
      while (result.inOrder < order.length && result.pages[order[result.inOrder]!])
        result.inOrder++;
      hooks.onPage?.(r, result);
    };

    const loop = async (slot: Slot) => {
      while (queue.length && !aborted) {
        if (slot.worker && slot.pages >= this.recycleAfter) this.retire(slot);
        if (!slot.worker) {
          slot.worker = this.factory();
          slot.pages = 0;
          slot.doc = null;
          this.stats.created++;
        }
        const w = slot.worker;
        if (slot.doc !== doc) {
          try {
            await w.open(doc.bytes.slice(), doc.password ?? null, doc.options);
            slot.doc = doc;
          } catch (e) {
            // A worker that cannot open the document cannot process its pages; the
            // others go on with them (the run fails below if none could open it).
            this.retire(slot);
            slotError ??= e;
            return;
          }
        }
        opened.add(slot);
        if (aborted) return;
        // Another worker may have taken the last pages while this one was opening.
        if (!queue.length) return;
        const index = queue.shift()!;
        const page = this.guard(
          slot,
          w.process(index, (p) => hooks.onProgress?.(p)),
          onAbort,
        );
        try {
          record(await page);
          slot.pages++;
        } catch (e) {
          if (e instanceof Cancelled || aborted) return; // cancelled: the page stays undone
          // The worker crashed or its RPC failed: an error page, and a fresh worker.
          this.retire(slot);
          record(errorPage(index, e));
        }
      }
    };

    try {
      if (aborted) result.cancelled = true;
      else
        await Promise.all(
          this.slots.slice(0, Math.max(1, order.length)).map(async (slot) => {
            // Anything else that stops a worker loop (a worker that cannot even be
            // created) stops that worker only; the run waits for every loop.
            try {
              await loop(slot);
            } catch (e) {
              this.retire(slot);
              slotError ??= e;
            }
          }),
        );
    } finally {
      signal?.removeEventListener('abort', abortListener);
    }
    if (!aborted && queue.length) {
      // No worker could open the document: the run fails. Otherwise the workers
      // that could have stopped: their pages left are error pages.
      if (!opened.size) throw slotError ?? new Error('no page worker could open the document');
      for (const i of queue.splice(0)) record(errorPage(i, slotError));
    }
    result.cancelled = aborted && result.done < order.length;
    result.ms = Date.now() - t0;
    return result;
  }

  /**
   * The page's promise, raced against cancellation: on abort the worker is asked
   * to stop; if the page has not settled within the grace period, the worker is
   * terminated and the race rejects with Cancelled.
   */
  private guard(
    slot: Slot,
    page: Promise<PageResult>,
    onAbort: (() => void)[],
  ): Promise<PageResult> {
    return new Promise<PageResult>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        settled = true;
        if (timer) clearTimeout(timer);
      };
      page.then(
        (r) => {
          if (settled) return;
          finish();
          resolve(r);
        },
        (e) => {
          if (settled) return;
          finish();
          reject(e);
        },
      );
      onAbort.push(() => {
        if (settled) return;
        try {
          slot.worker?.cancel();
        } catch {
          // a dead worker cannot be asked; the timer terminates it
        }
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          this.retire(slot);
          reject(new Cancelled('cancelled'));
        }, this.cancelGraceMs);
      });
    });
  }

  private retire(slot: Slot): void {
    if (slot.worker) {
      slot.worker.terminate();
      this.stats.terminated++;
    }
    slot.worker = null;
    slot.doc = null;
    slot.pages = 0;
  }

  /** Terminate every worker. */
  dispose(): void {
    for (const s of this.slots) this.retire(s);
  }
}
