// /packs/* : every pack file (models, WASM runtimes, Tesseract data) from R2.
// R2 is seeded ahead of time by `pnpm r2:seed` from the pinned upstreams; this
// Worker never fetches anything else, so a file missing from R2 is a 404. Only
// files listed in the pack manifest are served.

import { manifestJson, PACKS_PATH, resolveKey, type ResolvedFile } from '@ocr-lab/packs';

const IMMUTABLE = 'public, max-age=31536000, immutable';

export interface PackDeps {
  bucket: R2Bucket;
  /** Manifest lookup (injectable for tests). */
  resolve?: (key: string) => ResolvedFile | undefined;
}

export function contentType(name: string): string {
  if (name.endsWith('.json')) return 'application/json';
  if (name.endsWith('.js')) return 'text/javascript';
  if (name.endsWith('.wasm')) return 'application/wasm';
  if (name === 'LICENSE' || name.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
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

  const missing = () =>
    new Response(`${key} is not in R2 yet: seed the bucket with \`pnpm r2:seed\``, {
      status: 404,
    });
  if (req.method === 'HEAD') {
    const obj = await deps.bucket.head(key);
    if (!obj) return missing();
    const h = objectHeaders(obj, entry);
    h.set('Content-Length', String(obj.size));
    return new Response(null, { headers: h });
  }

  const hasRange = req.headers.has('range');
  const obj = await deps.bucket.get(key, {
    onlyIf: req.headers,
    ...(hasRange ? { range: req.headers } : {}),
  });
  if (!obj) return missing();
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
