// The pack manifest: every large binary the app may download, pinned by
// version, size and sha256. The data lives in packs.json so the edge Worker,
// the app and the Python reference tools (tools/reference) share one source of
// truth. See docs/indra-pwa/01-architecture.md §6.

import data from './packs.json';

export interface PackFile {
  /** File name inside the pack. */
  name: string;
  /** Path under the upstream URL when it is not `name` (npm files on jsDelivr). */
  path?: string;
  bytes: number;
  sha256: string;
}

/**
 * Where a pack's files are served from: `r2`, at /packs/<prefix>/<name> by the
 * edge Worker. Every pack is in R2 (seeded by `pnpm r2:seed`); the type stays
 * so the manifest says it.
 */
export type PackOrigin = 'r2';

export interface Pack {
  id: string;
  title: string;
  prefix: string;
  origin: PackOrigin;
  /** Immutable upstream the seed script copies the files from (`<upstream>/<path or name>`). */
  upstream: string;
  license: string;
  /**
   * Not part of an engine's starter set: script and language packs, math.
   * The starter sets are the app's choice (apps/web/src/packs-ui.ts).
   */
  optional: boolean;
  files: PackFile[];
}

type Upstream = { url: string; license: string };
type RawPack = Omit<Pack, 'upstream' | 'license' | 'origin'> & {
  origin: string;
  upstream: string;
  license?: string;
};
const upstreams: Record<string, Upstream> = data.upstreams;
const rawPacks = data.packs as RawPack[];

/** datalab-to/indra-ocr at tag v1.1.0: the model set indra-ocr 1.1.2 downloads. */
export const INDRA_HF_COMMIT = /\/resolve\/([0-9a-f]{40})$/.exec(upstreams['hf-indra']!.url)![1]!;

export const PACKS: readonly Pack[] = rawPacks.map((p) => {
  if (p.origin !== 'r2') throw new Error(`pack ${p.id}: bad origin ${p.origin}`);
  const up = upstreams[p.upstream];
  if (!up) throw new Error(`pack ${p.id}: unknown upstream ${p.upstream}`);
  return { ...p, origin: 'r2', upstream: up.url, license: p.license ?? up.license };
});
