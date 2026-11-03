import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OPTIONS,
  documentMarkdown,
  PagePool,
  poolPlan,
  type PageProgress,
  type PageResult,
  type PageWorker,
} from '../src';

const page = (index: number, markdown = `p${index}`): PageResult => ({
  index,
  size: { widthPt: 612, heightPt: 792, renderScale: 200 / 72 },
  source: 'ocr',
  note: '',
  rotation: 0,
  skew: 0,
  vertical: false,
  lines: [],
  blocks: [],
  markdown,
  timings: { total_ms: 1 },
});

interface FakeOpts {
  /** ms per page index */
  delay?: (i: number) => number;
  /** throw (crash) on these pages */
  crash?: Set<number>;
  /** ignore cancel (a hung stage) */
  stubborn?: boolean;
  /** ms to open the document, per worker (in creation order) */
  openMs?: (worker: number) => number;
  /** these workers (in creation order) fail to open the document */
  openFails?: (worker: number) => boolean;
}

/** A fake page worker: async pages with per-page delays, cooperative cancel, crashes. */
function fakeFactory(o: FakeOpts = {}) {
  const log = { created: 0, terminated: 0, opened: 0, processed: [] as number[] };
  const factory = (): PageWorker => {
    const id = log.created++;
    let cancelled = false;
    let dead = false;
    return {
      async open() {
        log.opened++;
        const ms = o.openMs?.(id) ?? 0;
        if (ms) await new Promise((r) => setTimeout(r, ms));
        if (o.openFails?.(id)) throw new Error(`worker ${id} cannot open`);
      },
      process(i, onProgress) {
        if (dead) return Promise.reject(new Error('worker is dead'));
        cancelled = false;
        return new Promise((resolve, reject) => {
          onProgress({ index: i, stage: 'render' } satisfies PageProgress);
          const ms = o.delay?.(i) ?? 1;
          const tick = setInterval(() => {
            if (cancelled && !o.stubborn) {
              clearInterval(tick);
              clearTimeout(done);
              reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
            }
          }, 1);
          const done = setTimeout(() => {
            clearInterval(tick);
            if (dead) return;
            if (o.crash?.has(i)) return reject(new Error(`worker crashed on ${i}`));
            log.processed.push(i);
            resolve(page(i));
          }, ms);
        });
      },
      cancel() {
        cancelled = true;
      },
      terminate() {
        dead = true;
        log.terminated++;
      },
    };
  };
  return { factory, log };
}

const doc = (pageCount: number) => ({
  bytes: new Uint8Array(4),
  options: DEFAULT_OPTIONS,
  pageCount,
});

describe('PagePool', () => {
  it('processes every page once; results arrive out of order, the frontier tracks order', async () => {
    // page 0 is slow: later pages finish first
    const { factory } = fakeFactory({ delay: (i) => (i === 0 ? 60 : 5) });
    const pool = new PagePool(factory, { size: 3 });
    const arrivals: number[] = [];
    const frontiers: number[] = [];
    const r = await pool.run(doc(10), {
      onPage: (p, d) => {
        arrivals.push(p.index);
        frontiers.push(d.inOrder);
      },
    });
    expect(r.done).toBe(10);
    expect(r.inOrder).toBe(10);
    expect(r.cancelled).toBe(false);
    expect([...arrivals].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(arrivals[0]).not.toBe(0); // out of order...
    expect(frontiers.slice(0, -1).every((f) => f === 0)).toBe(true); // ...but nothing shown before page 0
    expect(documentMarkdown(r)).toBe('p0\n\np1\n\np2\n\np3\n\np4\n\np5\n\np6\n\np7\n\np8\n\np9');
  });

  it('a crashing worker gives an error page and is replaced; the document goes on', async () => {
    const { factory, log } = fakeFactory({ crash: new Set([3]) });
    const pool = new PagePool(factory, { size: 2 });
    const r = await pool.run(doc(8));
    expect(r.done).toBe(8);
    expect(r.pages[3]!.source).toBe('error');
    expect(r.pages[3]!.note).toBe('Error: worker crashed on 3');
    expect(r.pages.filter((p) => p!.source !== 'error')).toHaveLength(7);
    expect(log.terminated).toBe(1);
    expect(log.created).toBe(3);
  });

  it('recycles workers after N pages, across documents', async () => {
    const { factory, log } = fakeFactory();
    const pool = new PagePool(factory, { size: 1, recycleAfter: 4 });
    await pool.run(doc(6));
    await pool.run(doc(6));
    // 12 pages, one worker, a new one every 4 pages: 3 workers, 2 retired
    expect(log.created).toBe(3);
    expect(log.terminated).toBe(2);
    expect(log.processed).toHaveLength(12);
    // each worker opens each document it works on once
    expect(log.opened).toBe(4);
  });

  it('cancel stops dispatching; running pages stop cooperatively', async () => {
    const { factory, log } = fakeFactory({ delay: () => 30 });
    const pool = new PagePool(factory, { size: 2, cancelGraceMs: 500 });
    const ac = new AbortController();
    const run = pool.run(doc(20), {
      signal: ac.signal,
      onPage: (_, d) => d.done === 3 && ac.abort(),
    });
    const r = await run;
    expect(r.cancelled).toBe(true);
    expect(r.done).toBeLessThan(20);
    expect(r.done).toBeGreaterThanOrEqual(3);
    expect(log.terminated).toBe(0); // they stopped by themselves
    // the pool is usable again with the same workers
    const again = await pool.run(doc(4));
    expect(again.done).toBe(4);
    expect(log.created).toBe(2);
  });

  it('a page that ignores cancel has its worker terminated after the grace period', async () => {
    const { factory, log } = fakeFactory({ delay: () => 10_000, stubborn: true });
    const pool = new PagePool(factory, { size: 2, cancelGraceMs: 50 });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const t0 = Date.now();
    const r = await pool.run(doc(5), { signal: ac.signal });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.cancelled).toBe(true);
    expect(r.done).toBe(0);
    expect(log.terminated).toBe(2);
    pool.dispose();
  });

  it('runs only the requested pages, with the frontier in their order', async () => {
    const { factory } = fakeFactory();
    const pool = new PagePool(factory, { size: 2 });
    const r = await pool.run({ ...doc(10), pages: [2, 3, 4] });
    expect(r.done).toBe(3);
    expect(r.inOrder).toBe(3);
    expect(r.pages.map((p) => p?.index ?? null)).toEqual([
      null,
      null,
      2,
      3,
      4,
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe('PagePool, slow opens', () => {
  it('a worker that opens after the queue drained processes nothing', async () => {
    const { factory, log } = fakeFactory({ openMs: (w) => (w === 0 ? 0 : 60) });
    const pool = new PagePool(factory, { size: 3 });
    const r = await pool.run(doc(4));
    expect(r.done).toBe(4);
    expect(log.processed.sort()).toEqual([0, 1, 2, 3]);
    expect(Object.keys(r.pages)).toEqual(['0', '1', '2', '3']);
  });

  it('starts no more workers than there are pages', async () => {
    const { factory, log } = fakeFactory();
    const pool = new PagePool(factory, { size: 4 });
    const r = await pool.run({ ...doc(5), pages: [3] });
    expect(r.done).toBe(1);
    expect(log.created).toBe(1);
  });
});

describe('PagePool, overlapping runs and failed opens', () => {
  it('a run started while a cancelled one winds down waits for it, without an error', async () => {
    let active = 0;
    let maxActive = 0;
    const { factory } = fakeFactory({ delay: () => 20 });
    const counting = (): PageWorker => {
      const w = factory();
      return {
        ...w,
        async process(i, onProgress) {
          active++;
          maxActive = Math.max(maxActive, active);
          try {
            return await w.process(i, onProgress);
          } finally {
            active--;
          }
        },
      };
    };
    const pool = new PagePool(counting, { size: 2, cancelGraceMs: 500 });
    const ac = new AbortController();
    const first = pool.run(doc(10), { signal: ac.signal, onPage: () => ac.abort() });
    const second = pool.run(doc(4));
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.cancelled).toBe(true);
    expect(r2.done).toBe(4);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('a worker that cannot open the document drops out; the others read every page', async () => {
    const { factory, log } = fakeFactory({ openFails: (w) => w === 1, delay: () => 5 });
    const pool = new PagePool(factory, { size: 3 });
    const r = await pool.run(doc(9));
    expect(r.done).toBe(9);
    expect(r.pages.every((p) => p && p.source !== 'error')).toBe(true);
    expect(log.terminated).toBe(1);
    // and the pool is usable again
    expect((await pool.run(doc(2))).done).toBe(2);
  });

  it('the run fails only when no worker can open the document, after every loop exits', async () => {
    const { factory } = fakeFactory({ openFails: () => true, openMs: (w) => w * 20 });
    const pool = new PagePool(factory, { size: 3 });
    await expect(pool.run(doc(6))).rejects.toThrow('cannot open');
    // nothing was left running: a new run starts at once
    const ok = new PagePool(fakeFactory().factory, { size: 1 });
    expect((await ok.run(doc(1))).done).toBe(1);
  });

  it('pages left when every opened worker stopped become error pages', async () => {
    let n = 0;
    const { factory } = fakeFactory({ crash: new Set([0]), delay: () => 5 });
    // the first worker opens, crashes on page 0; its replacement cannot be created
    const flaky = (): PageWorker => {
      if (n++ > 0) throw new Error('cannot create a worker');
      return factory();
    };
    const pool = new PagePool(flaky, { size: 1 });
    const r = await pool.run(doc(3));
    expect(r.done).toBe(3);
    expect(r.pages.map((p) => p!.source)).toEqual(['error', 'error', 'error']);
  });
});

describe('poolPlan', () => {
  it('runs one single-threaded worker per core (speed first), within the memory guard', () => {
    expect(poolPlan({ hardwareConcurrency: 4, crossOriginIsolated: true })).toEqual({
      workers: 4,
      threadsPerWorker: 1,
      maxPagePixels: 40e6,
    });
    expect(poolPlan({ hardwareConcurrency: 4, crossOriginIsolated: false }).workers).toBe(4);
    expect(poolPlan({ hardwareConcurrency: 32, crossOriginIsolated: true }).workers).toBe(8);
    expect(poolPlan({ hardwareConcurrency: 1, crossOriginIsolated: true }).workers).toBe(1);
    // 8 GB (the most browsers report): 4 GB for workers of 340 MB -> 12, capped at 8
    expect(
      poolPlan({ hardwareConcurrency: 16, crossOriginIsolated: true, deviceMemory: 8 }).workers,
    ).toBe(8);
    // 4 GB: 2 GB -> 6 workers; and the page pixel cap is lowered
    expect(
      poolPlan({ hardwareConcurrency: 16, crossOriginIsolated: true, deviceMemory: 4 }),
    ).toEqual({
      workers: 6,
      threadsPerWorker: 1,
      maxPagePixels: 20e6,
    });
    // 1 GB: 512 MB -> 1 worker
    expect(
      poolPlan({ hardwareConcurrency: 8, crossOriginIsolated: true, deviceMemory: 1 }).workers,
    ).toBe(1);
  });
});
