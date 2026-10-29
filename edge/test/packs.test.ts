import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { resolveKey, type Pack, type ResolvedFile } from '@ocr-lab/packs';
import { contentType, handlePacks, type PackDeps } from '../src/packs';

const CONTENT = new TextEncoder().encode('0123456789abcdefghij');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const pack: Pack = {
  id: 'test@1',
  title: 't',
  prefix: 'test/1',
  origin: 'r2',
  upstream: 'https://up.example/c0ffee',
  license: 'x',
  optional: false,
  files: [{ name: 'model.onnx', bytes: CONTENT.length, sha256: sha(CONTENT) }],
};
const entry: ResolvedFile = {
  pack,
  file: pack.files[0]!,
  key: 'test/1/model.onnx',
  path: '/packs/test/1/model.onnx',
  upstreamUrl: 'https://up.example/c0ffee/model.onnx',
};

/** The subset of R2Bucket that handlePacks uses, backed by a Map. */
class FakeBucket {
  store = new Map<string, Uint8Array>();
  obj(
    key: string,
    bytes: Uint8Array,
    range?: { offset: number; length: number; suffix: undefined },
  ) {
    return {
      key,
      size: bytes.length,
      httpEtag: `"${sha(bytes).slice(0, 8)}"`,
      range,
      writeHttpMetadata: (h: Headers) => h.set('Content-Type', 'application/octet-stream'),
    };
  }
  async head(key: string) {
    const b = this.store.get(key);
    return b ? this.obj(key, b) : null;
  }
  async get(key: string, opts: { onlyIf?: Headers; range?: Headers }) {
    const b = this.store.get(key);
    if (!b) return null;
    const meta = this.obj(key, b);
    if (opts.onlyIf?.get('if-none-match') === meta.httpEtag) return meta; // no body: precondition failed
    let part = b;
    // Shaped like workerd's R2 range: all fields present, unset ones undefined.
    let range: { offset: number; length: number; suffix: undefined } | undefined;
    const m = /bytes=(\d+)-(\d+)/.exec(opts.range?.get('range') ?? '');
    if (m) {
      range = { offset: Number(m[1]), length: Number(m[2]) - Number(m[1]) + 1, suffix: undefined };
      part = b.subarray(range.offset, range.offset + range.length);
    }
    return { ...this.obj(key, b, range), body: new Response(part).body };
  }
}

/** A bucket seeded (as `pnpm r2:seed` does) with the test file, unless `seeded` is false. */
function setup(seeded = true) {
  const bucket = new FakeBucket();
  if (seeded) bucket.store.set(entry.key, CONTENT);
  const deps: PackDeps = {
    bucket: bucket as unknown as R2Bucket,
    resolve: (k) => (k === entry.key ? entry : undefined),
  };
  const get = (path: string, init?: RequestInit) =>
    handlePacks(new Request('https://lab.test' + path, init), deps);
  return { bucket, get };
}

describe('/packs/*', () => {
  it('serves the manifest uncached', async () => {
    const { get } = setup();
    const res = await get('/packs/manifest.json');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(((await res.json()) as { schema: number }).schema).toBe(1);
  });

  it('404s anything not in the manifest, including traversal', async () => {
    const { get } = setup();
    expect((await get('/packs/test/1/other.onnx')).status).toBe(404);
    expect((await get('/packs/test/1/%2e%2e/secret')).status).toBe(404);
  });

  it('rejects methods other than GET and HEAD', async () => {
    const { get } = setup();
    expect((await get(entry.path, { method: 'PUT', body: 'x' })).status).toBe(405);
  });

  it('serves a seeded file from R2, immutable', async () => {
    const { get } = setup();
    const res = await get(entry.path);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(CONTENT);
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(res.headers.get('content-length')).toBe(String(CONTENT.length));
  });

  it('404s a manifest file that is not in R2, and never fetches it from elsewhere', async () => {
    const realFetch = globalThis.fetch;
    let fetched = false;
    globalThis.fetch = (async () => {
      fetched = true;
      return new Response('');
    }) as typeof fetch;
    try {
      const { get, bucket } = setup(false);
      const res = await get(entry.path);
      expect(res.status).toBe(404);
      expect(await res.text()).toContain('pnpm r2:seed');
      expect((await get(entry.path, { method: 'HEAD' })).status).toBe(404);
      expect(bucket.store.size).toBe(0);
      expect(fetched).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('answers range requests with 206', async () => {
    const { get } = setup();
    const res = await get(entry.path, { headers: { range: 'bytes=2-5' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 2-5/${CONTENT.length}`);
    expect(await res.text()).toBe('2345');
  });

  it('answers a matching If-None-Match with 304', async () => {
    const { get } = setup();
    const etag = (await get(entry.path)).headers.get('etag')!;
    const res = await get(entry.path, { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
  });

  it('answers HEAD with the size and no body', async () => {
    const { get } = setup();
    const res = await get(entry.path, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(CONTENT.length));
    expect(res.body).toBeNull();
  });

  it('serves every manifest file, models and runtimes, with its type', async () => {
    expect(resolveKey('indra/v1.1/lm_world.npz')!.pack.id).toBe('indra-world@v1.1');
    expect(resolveKey('indra/v3.1/rec_cjk.onnx')).toBeUndefined();
    expect(resolveKey('ort@1.30.0/ort-wasm-simd-threaded.wasm')!.pack.id).toBe(
      'runtime-ort@1.30.0',
    );
    expect(resolveKey('tessdata/4.0.0_best_int/hin.traineddata.gz')!.pack.id).toBe(
      'tess-hin@4.0.0',
    );
    expect(contentType('lm.npz')).toBe('application/octet-stream');
    expect(contentType('worker.min.js')).toBe('text/javascript');
    expect(contentType('pdfium.wasm')).toBe('application/wasm');
    const { get } = setup();
    expect((await get(entry.path)).headers.get('content-type')).toBe('application/octet-stream');
  });
});
