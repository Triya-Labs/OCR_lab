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
    await opts.cache.put(
      path,
      new Response(data, {
        headers: {
          'Content-Type': contentType(file.name),
          // Served to cross-origin-isolated pages and workers (a worker script needs COEP itself).
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Content-Length': String(file.bytes),
          [SHA_HEADER]: sha,
        },
      }),
    );
  }
}

/** The type a pack file is served with from the packs cache (scripts must be JavaScript). */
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
