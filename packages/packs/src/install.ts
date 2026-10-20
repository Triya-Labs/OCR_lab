// Download, verify and cache packs for offline use (browser: Cache Storage).
// The service worker only *reads* this cache; files land in it only after
// their sha256 matches the manifest.

import type { Pack, PackFile } from './manifest';
import { PACKS_PATH, RUNTIME_PATH } from './paths';

export const PACKS_CACHE = 'ocr-lab-packs-v1';
const SHA_HEADER = 'X-Pack-Sha256';

export interface InstallProgress {
  packId: string;
  file: string;
  /** Bytes of the whole pack received so far (files already cached count as received). */
  loaded: number;
  total: number;
}

export interface CacheLike {
  match(req: string): Promise<Response | undefined>;
  put(req: string, res: Response): Promise<void>;
  delete(req: string): Promise<boolean>;
  /** Every cached request (Cache Storage: Request objects with absolute URLs). */
  keys?(): Promise<readonly { url: string }[]>;
}

export interface InstallOptions {
  cache: CacheLike;
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  onProgress?: (p: InstallProgress) => void;
  signal?: AbortSignal;
}

export function filePath(pack: Pack, file: PackFile): string {
  return `${pack.origin === 'static' ? RUNTIME_PATH : PACKS_PATH}${pack.prefix}/${file.name}`;
}

export class PackIntegrityError extends Error {}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function isCached(cache: CacheLike, pack: Pack, file: PackFile): Promise<boolean> {
  const hit = await cache.match(filePath(pack, file));
  return hit?.headers.get(SHA_HEADER) === file.sha256;
}

async function download(
  url: string,
  file: PackFile,
  opts: InstallOptions,
  onBytes: (n: number) => void,
): Promise<ArrayBuffer> {
  const res = await (opts.fetchFn ?? fetch)(url, {
    cache: 'no-store',
    signal: opts.signal ?? null,
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = new Uint8Array(file.bytes);
  let n = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > file.bytes) {
      await reader.cancel();
      throw new PackIntegrityError(`${url}: more than the expected ${file.bytes} bytes`);
    }
    buf.set(value, n);
    n += value.length;
    onBytes(value.length);
  }
  if (n !== file.bytes)
    throw new PackIntegrityError(`${url}: got ${n} bytes, expected ${file.bytes}`);
  return buf.buffer;
}

/** Install every file of a pack that is not already cached and verified. */
export async function installPack(pack: Pack, opts: InstallOptions): Promise<void> {
  const total = pack.files.reduce((s, f) => s + f.bytes, 0);
  let loaded = 0;
  for (const file of pack.files) {
    opts.signal?.throwIfAborted();
    const path = filePath(pack, file);
    if (await isCached(opts.cache, pack, file)) {
      loaded += file.bytes;
      opts.onProgress?.({ packId: pack.id, file: file.name, loaded, total });
      continue;
    }
    const data = await download(path, file, opts, (k) => {
      loaded += k;
      opts.onProgress?.({ packId: pack.id, file: file.name, loaded, total });
    });
    const sha = await sha256Hex(data);
    if (sha !== file.sha256) {
      throw new PackIntegrityError(`${path}: sha256 ${sha} does not match the manifest`);
    }
    await opts.cache.put(path, cachedResponse(data, file));
  }
}

/** A verified pack file as the packs cache holds it (and the service worker serves it). */
function cachedResponse(data: ArrayBuffer, file: PackFile): Response {
  return new Response(data, {
    headers: {
      'Content-Type': contentType(file.name),
      // Served to cross-origin-isolated pages and workers (a worker script needs COEP itself).
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Length': String(file.bytes),
      [SHA_HEADER]: file.sha256,
    },
  });
}

/**
 * The type a pack file is served with from the packs cache (scripts must be
 * JavaScript). Models (.onnx), language models (.npz) and the rest are bytes.
 */
export function contentType(name: string): string {
  if (name.endsWith('.json')) return 'application/json';
  if (name.endsWith('.js') || name.endsWith('.mjs')) return 'text/javascript';
  if (name.endsWith('.wasm')) return 'application/wasm';
  return 'application/octet-stream';
}

export interface PackStatus {
  packId: string;
  installedFiles: number;
  totalFiles: number;
  installedBytes: number;
  totalBytes: number;
  complete: boolean;
}

export async function packStatus(pack: Pack, cache: CacheLike): Promise<PackStatus> {
  let installedFiles = 0;
  let installedBytes = 0;
  for (const f of pack.files) {
    if (await isCached(cache, pack, f)) {
      installedFiles++;
      installedBytes += f.bytes;
    }
  }
  const totalBytes = pack.files.reduce((s, f) => s + f.bytes, 0);
  return {
    packId: pack.id,
    installedFiles,
    totalFiles: pack.files.length,
    installedBytes,
    totalBytes,
    complete: installedFiles === pack.files.length,
  };
}

/** Remove a pack's files, except those shared with packs listed in `keep`. */
export async function removePack(
  pack: Pack,
  cache: CacheLike,
  keep: readonly Pack[] = [],
): Promise<void> {
  const shared = new Set(keep.flatMap((p) => p.files.map((f) => filePath(p, f))));
  for (const f of pack.files) {
    const path = filePath(pack, f);
    if (!shared.has(path)) await cache.delete(path);
  }
}

/** Cached paths the service worker keeps that are not pack files (see apps/web/src/sw.ts). */
const KEEP_PATHS = new Set([`${PACKS_PATH}manifest.json`]);

export interface MigrateResult {
  /** Files of current packs taken over from a stale path (same sha256: not downloaded again). */
  adopted: string[];
  /** Stale entries deleted (files of packs no longer in the manifest, e.g. indra/v3.1). */
  removed: string[];
}

/**
 * Bring the packs cache in line with the manifest: a file of a current pack
 * that is cached under an old path with the same sha256 (the math models and
 * LICENSE did not change between indra/v3.1 and indra/v1.1) is copied to its
 * new path; then every entry that is not a current pack file is deleted, so
 * old model versions stop taking space. Needs `cache.keys` (a no-op without).
 */
export async function migratePacks(
  packs: readonly Pack[],
  cache: CacheLike,
): Promise<MigrateResult> {
  const out: MigrateResult = { adopted: [], removed: [] };
  if (!cache.keys) return out;
  const current = new Map<string, PackFile>();
  for (const p of packs) for (const f of p.files) current.set(filePath(p, f), f);
  const stale: string[] = [];
  for (const req of await cache.keys()) {
    const path = new URL(req.url, 'http://cache.invalid').pathname;
    if (!current.has(path) && !KEEP_PATHS.has(path)) stale.push(path);
  }
  if (!stale.length) return out;
  const bySha = new Map<string, string>();
  for (const path of stale) {
    const sha = (await cache.match(path))?.headers.get(SHA_HEADER);
    if (sha) bySha.set(sha, path);
  }
  for (const [path, file] of current) {
    const from = bySha.get(file.sha256);
    if (!from || (await cache.match(path))?.headers.get(SHA_HEADER) === file.sha256) continue;
    const res = await cache.match(from);
    if (!res) continue;
    const data = await res.arrayBuffer();
    // The old entry was verified when it was stored; check again, it is cheap next to a download.
    if (data.byteLength !== file.bytes || (await sha256Hex(data)) !== file.sha256) continue;
    await cache.put(path, cachedResponse(data, file));
    out.adopted.push(path);
  }
  for (const path of stale) if (await cache.delete(path)) out.removed.push(path);
  return out;
}
