import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Pack } from '../src';
import {
  contentType,
  installPack,
  migratePacks,
  packStatus,
  removePack,
  PackIntegrityError,
  type CacheLike,
} from '../src/browser';

const a = new TextEncoder().encode('alpha-model-bytes');
const b = new TextEncoder().encode('beta');
const sha = (x: Uint8Array) => createHash('sha256').update(x).digest('hex');
const pack: Pack = {
  id: 'p@1',
  title: 'p',
  prefix: 'p/1',
  origin: 'r2',
  upstream: 'https://up/x',
  license: 'l',
  optional: false,
  files: [
    { name: 'a.onnx', bytes: a.length, sha256: sha(a) },
    { name: 'b.json', bytes: b.length, sha256: sha(b) },
  ],
};

class MapCache implements CacheLike {
  m = new Map<string, Response>();
  async match(k: string) {
    return this.m.get(k)?.clone();
  }
  async put(k: string, r: Response) {
    this.m.set(k, r);
  }
  async delete(k: string) {
    return this.m.delete(k);
  }
  async keys() {
    return [...this.m.keys()].map((k) => ({ url: `https://lab.example${k}` }));
  }
}

/** A fetch that serves the given bytes in 3-byte chunks. */
function server(files: Record<string, Uint8Array>) {
  return vi.fn(async (url: string) => {
    const data = files[url];
    if (!data) return new Response('nope', { status: 404 });
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < data.length; i += 3) c.enqueue(data.slice(i, i + 3));
        c.close();
      },
    });
    return new Response(body);
  });
}

describe('installPack', () => {
  it('downloads, verifies, caches, and reports monotonic progress', async () => {
    const cache = new MapCache();
    const fetchFn = server({ '/packs/p/1/a.onnx': a, '/packs/p/1/b.json': b });
    const seen: number[] = [];
    await installPack(pack, { cache, fetchFn, onProgress: (p) => seen.push(p.loaded) });
    expect(seen.at(-1)).toBe(a.length + b.length);
    expect([...seen].sort((x, y) => x - y)).toEqual(seen);
    const hit = await cache.match('/packs/p/1/a.onnx');
    expect(new Uint8Array(await hit!.arrayBuffer())).toEqual(a);
    expect((await packStatus(pack, cache)).complete).toBe(true);
  });

  it('skips files already cached with the right hash', async () => {
    const cache = new MapCache();
    await installPack(pack, {
      cache,
      fetchFn: server({ '/packs/p/1/a.onnx': a, '/packs/p/1/b.json': b }),
    });
    const again = server({});
    await installPack(pack, { cache, fetchFn: again });
    expect(again).not.toHaveBeenCalled();
  });

  it('rejects corrupted bytes and caches nothing for that file', async () => {
    const cache = new MapCache();
    const bad = a.slice();
    bad[3] = 0;
    await expect(
      installPack(pack, {
        cache,
        fetchFn: server({ '/packs/p/1/a.onnx': bad, '/packs/p/1/b.json': b }),
      }),
    ).rejects.toBeInstanceOf(PackIntegrityError);
    expect(await cache.match('/packs/p/1/a.onnx')).toBeUndefined();
  });

  it('rejects truncated and oversized downloads', async () => {
    const cache = new MapCache();
    await expect(
      installPack(pack, { cache, fetchFn: server({ '/packs/p/1/a.onnx': a.slice(0, 5) }) }),
    ).rejects.toBeInstanceOf(PackIntegrityError);
    const big = new Uint8Array(a.length + 1);
    await expect(
      installPack(pack, { cache, fetchFn: server({ '/packs/p/1/a.onnx': big }) }),
    ).rejects.toBeInstanceOf(PackIntegrityError);
  });

  it('stops when aborted', async () => {
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      installPack(pack, { cache: new MapCache(), fetchFn: server({}), signal: ctl.signal }),
    ).rejects.toThrow();
  });

  it('removePack keeps files shared with other packs', async () => {
    const cache = new MapCache();
    await installPack(pack, {
      cache,
      fetchFn: server({ '/packs/p/1/a.onnx': a, '/packs/p/1/b.json': b }),
    });
    const other: Pack = { ...pack, id: 'o@1', files: [pack.files[1]!] };
    await removePack(pack, cache, [other]);
    expect(await cache.match('/packs/p/1/a.onnx')).toBeUndefined();
    expect(await cache.match('/packs/p/1/b.json')).toBeDefined();
  });
});

describe('migratePacks', () => {
  // The device has the previous version installed: v0 of the pack under p/0.
  const old: Pack = { ...pack, id: 'p@0', prefix: 'p/0' };
  const c = new TextEncoder().encode('gamma-retrained');
  const next: Pack = {
    ...pack,
    id: 'p@2',
    prefix: 'p/2',
    // b.json is unchanged; a.onnx was retrained (new bytes).
    files: [{ name: 'a.onnx', bytes: c.length, sha256: sha(c) }, pack.files[1]!],
  };

  async function installedOld() {
    const cache = new MapCache();
    await installPack(old, {
      cache,
      fetchFn: server({ '/packs/p/0/a.onnx': a, '/packs/p/0/b.json': b }),
    });
    await cache.put('/packs/manifest.json', new Response('{}'));
    return cache;
  }

  it('removes files of packs that left the manifest, keeps the cached manifest', async () => {
    const cache = await installedOld();
    const r = await migratePacks([next], cache);
    expect(r.removed.sort()).toEqual(['/packs/p/0/a.onnx', '/packs/p/0/b.json']);
    expect([...cache.m.keys()].sort()).toEqual(['/packs/manifest.json', '/packs/p/2/b.json']);
  });

  it('adopts unchanged files under their new path (no download), verified', async () => {
    const cache = await installedOld();
    const r = await migratePacks([next], cache);
    expect(r.adopted).toEqual(['/packs/p/2/b.json']);
    const st = await packStatus(next, cache);
    expect([st.installedFiles, st.complete]).toEqual([1, false]);
    const hit = (await cache.match('/packs/p/2/b.json'))!;
    expect(hit.headers.get('Content-Type')).toBe('application/json');
    expect(hit.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(new Uint8Array(await hit.arrayBuffer())).toEqual(b);
    // Completing the pack downloads only the retrained file.
    const fetchFn = server({ '/packs/p/2/a.onnx': c });
    await installPack(next, { cache, fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect((await packStatus(next, cache)).complete).toBe(true);
  });

  it('leaves current files alone and is idempotent', async () => {
    const cache = new MapCache();
    await installPack(pack, {
      cache,
      fetchFn: server({ '/packs/p/1/a.onnx': a, '/packs/p/1/b.json': b }),
    });
    expect(await migratePacks([pack], cache)).toEqual({ adopted: [], removed: [] });
    expect((await packStatus(pack, cache)).complete).toBe(true);
  });

  it('moves runtimes cached under /runtime/ (S11 static assets) to their R2 path', async () => {
    const wasm = new TextEncoder().encode('\0asm-runtime');
    const rt: Pack = {
      ...pack,
      id: 'runtime-rt@1',
      prefix: 'rt@1',
      files: [{ name: 'rt.wasm', bytes: wasm.length, sha256: sha(wasm) }],
    };
    const cache = new MapCache();
    // As the S11 installer stored it, at its static-asset path.
    await cache.put(
      '/runtime/rt@1/rt.wasm',
      new Response(wasm, { headers: { 'X-Pack-Sha256': sha(wasm) } }),
    );
    const r = await migratePacks([rt], cache);
    expect(r).toEqual({ adopted: ['/packs/rt@1/rt.wasm'], removed: ['/runtime/rt@1/rt.wasm'] });
    expect((await packStatus(rt, cache)).complete).toBe(true);
    expect((await cache.match('/packs/rt@1/rt.wasm'))!.headers.get('Content-Type')).toBe(
      'application/wasm',
    );
  });

  it('is a no-op on a cache without keys()', async () => {
    const cache = await installedOld();
    const bare: CacheLike = {
      match: (k) => cache.match(k),
      put: (k, r) => cache.put(k, r),
      delete: (k) => cache.delete(k),
    };
    expect(await migratePacks([next], bare)).toEqual({ adopted: [], removed: [] });
  });
});

describe('contentType', () => {
  it('serves language models and models as bytes, scripts as JavaScript', () => {
    expect(contentType('lm_cjk.npz')).toBe('application/octet-stream');
    expect(contentType('rec.onnx')).toBe('application/octet-stream');
    expect(contentType('meta.json')).toBe('application/json');
    expect(contentType('worker.min.js')).toBe('text/javascript');
    expect(contentType('ort.wasm')).toBe('application/wasm');
  });
});
