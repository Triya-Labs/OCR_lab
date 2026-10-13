// /packs/* : model files from R2, pulled through from their pinned upstream on
// first request. Only files listed in the pack manifest are served, so the
// Worker can never be used as an open proxy.

import { manifestJson, PACKS_PATH, resolveKey, type ResolvedFile } from '@ocr-lab/packs';

const IMMUTABLE = 'public, max-age=31536000, immutable';

export interface PackDeps {
  bucket: R2Bucket;
  fetchUpstream: (url: string) => Promise<Response>;
  /** Wraps a body so R2 knows its length (FixedLengthStream in workerd). */
  fixedLength: (body: ReadableStream, bytes: number) => ReadableStream;
  /** Manifest lookup (injectable for tests). */
  resolve?: (key: string) => ResolvedFile | undefined;
}

function contentType(name: string): string {
  if (name.endsWith('.json')) return 'application/json';
  if (name === 'LICENSE' || name.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

/** Copy one manifest file from its upstream into R2. R2 checks the sha256 on write. */
export async function pullThrough(entry: ResolvedFile, deps: PackDeps): Promise<void> {
  const res = await deps.fetchUpstream(entry.upstreamUrl);
  if (!res.ok || !res.body) throw new Error(`upstream ${res.status} for ${entry.key}`);
  const len = res.headers.get('content-length');
  if (len !== null && Number(len) !== entry.file.bytes) {
    await res.body.cancel();
    throw new Error(`upstream size ${len} != manifest ${entry.file.bytes} for ${entry.key}`);
  }
  await deps.bucket.put(entry.key, deps.fixedLength(res.body, entry.file.bytes), {
    httpMetadata: { contentType: contentType(entry.file.name), cacheControl: IMMUTABLE },
    customMetadata: { source: entry.upstreamUrl },
    sha256: entry.file.sha256,
  });
}

function objectHeaders(obj: R2Object, entry: ResolvedFile): Headers {
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set('Content-Type', contentType(entry.file.name));
  h.set('Cache-Control', IMMUTABLE);
  h.set('ETag', obj.httpEtag);
  h.set('Accept-Ranges', 'bytes');
  return h;
}

function rangeOf(range: R2Range, size: number): { start: number; end: number } {
  // R2 returns every field of the union, unset ones as undefined.
  const r = range as { offset?: number; length?: number; suffix?: number };
  if (r.suffix !== undefined) return { start: size - r.suffix, end: size - 1 };
  const start = r.offset ?? 0;
  const end = r.length !== undefined ? start + r.length - 1 : size - 1;
  return { start, end };
}

export async function handlePacks(req: Request, deps: PackDeps): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response('method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const key = decodeURIComponent(new URL(req.url).pathname.slice(PACKS_PATH.length));
  if (key === 'manifest.json') {
    return new Response(req.method === 'HEAD' ? null : JSON.stringify(manifestJson()), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
    });
  }
  const entry = (deps.resolve ?? resolveKey)(key);
  if (!entry) return new Response('not found', { status: 404 });

  if (!(await deps.bucket.head(key))) {
    try {
      await pullThrough(entry, deps);
    } catch (e) {
      return new Response(`could not fetch ${key}: ${(e as Error).message}`, { status: 502 });
    }
  }

  if (req.method === 'HEAD') {
    const obj = await deps.bucket.head(key);
    if (!obj) return new Response('not found', { status: 404 });
    const h = objectHeaders(obj, entry);
    h.set('Content-Length', String(obj.size));
    return new Response(null, { headers: h });
  }

  const hasRange = req.headers.has('range');
  const obj = await deps.bucket.get(key, {
    onlyIf: req.headers,
    ...(hasRange ? { range: req.headers } : {}),
  });
  if (!obj) return new Response('not found', { status: 404 });
  const h = objectHeaders(obj, entry);
  if (!('body' in obj)) return new Response(null, { status: 304, headers: h });
  if (hasRange && obj.range) {
    const { start, end } = rangeOf(obj.range, obj.size);
    h.set('Content-Range', `bytes ${start}-${end}/${obj.size}`);
    h.set('Content-Length', String(end - start + 1));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set('Content-Length', String(obj.size));
  return new Response(obj.body, { headers: h });
}
