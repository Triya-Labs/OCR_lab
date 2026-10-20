import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { resolveKey, type Pack, type ResolvedFile } from '@ocr-lab/packs';
import { handlePacks, type PackDeps } from '../src/packs';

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
  async put(key: string, body: ReadableStream, opts: { sha256: string }) {
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    if (sha(bytes) !== opts.sha256) throw new Error('sha256 mismatch');
    this.store.set(key, bytes);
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

function setup(upstream: Uint8Array = CONTENT, len = String(upstream.length)) {
  const bucket = new FakeBucket();
  const fetchUpstream = vi.fn(
    async () => new Response(upstream, { headers: { 'content-length': len } }),
  );
  const deps: PackDeps = {
    bucket: bucket as unknown as R2Bucket,
    fetchUpstream,
    fixedLength: (body) => body,
    resolve: (k) => (k === entry.key ? entry : undefined),
  };
  const get = (path: string, init?: RequestInit) =>
    handlePacks(new Request('https://lab.test' + path, init), deps);
  return { bucket, fetchUpstream, get };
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
    const { get, fetchUpstream } = setup();
    expect((await get('/packs/test/1/other.onnx')).status).toBe(404);
    expect((await get('/packs/test/1/%2e%2e/secret')).status).toBe(404);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('rejects methods other than GET and HEAD', async () => {
    const { get } = setup();
    expect((await get(entry.path, { method: 'PUT', body: 'x' })).status).toBe(405);
  });

  it('pulls a missing file through once, then serves it from R2', async () => {
    const { get, fetchUpstream, bucket } = setup();
    const first = await get(entry.path);
    expect(first.status).toBe(200);
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(CONTENT);
    expect(first.headers.get('cache-control')).toContain('immutable');
    expect(first.headers.get('content-length')).toBe(String(CONTENT.length));
    const second = await get(entry.path);
    expect(second.status).toBe(200);
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
    expect(bucket.store.has(entry.key)).toBe(true);
  });

  it('refuses an upstream whose size differs from the manifest', async () => {
    const { get, bucket } = setup(CONTENT, '999');
    expect((await get(entry.path)).status).toBe(502);
    expect(bucket.store.size).toBe(0);
  });

  it('refuses upstream bytes whose sha256 differs from the manifest', async () => {
    const bad = CONTENT.slice();
    bad[0] = 0;
    const { get, bucket } = setup(bad);
    expect((await get(entry.path)).status).toBe(502);
    expect(bucket.store.size).toBe(0);
  });

  it('answers range requests with 206', async () => {
    const { get } = setup();
    await get(entry.path);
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

  it('serves the 1.1 language models from the manifest as bytes, pulled from the pinned commit', async () => {
    const real = resolveKey('indra/v1.1/lm_world.npz')!;
    expect(real.pack.id).toBe('indra-world@v1.1');
    expect(real.upstreamUrl).toMatch(/\/resolve\/[0-9a-f]{40}\/lm_world\.npz$/);
    expect(resolveKey('indra/v3.1/rec_cjk.onnx')).toBeUndefined();
    const npz = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]);
    const lm: ResolvedFile = {
      ...entry,
      file: { name: 'lm.npz', bytes: npz.length, sha256: sha(npz) },
      key: 'test/1/lm.npz',
      path: '/packs/test/1/lm.npz',
      upstreamUrl: 'https://up.example/c0ffee/lm.npz',
    };
    const bucket = new FakeBucket();
    const res = await handlePacks(new Request('https://lab.test' + lm.path), {
      bucket: bucket as unknown as R2Bucket,
      fetchUpstream: async () => new Response(npz),
      fixedLength: (body) => body,
      resolve: (k) => (k === lm.key ? lm : undefined),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(npz);
  });
});
