// The pack manifest: every large binary the app may download, pinned by
// version, size and sha256. The data lives in packs.json so the edge Worker,
// the app and the Python reference tools (tools/reference) share one source of
// truth. See docs/indra-pwa/01-architecture.md §6.

import data from './packs.json';

export interface PackFile {
  /** File name inside the pack. */
  name: string;
  bytes: number;
  sha256: string;
}

/**
 * Where a pack's files are served from: `r2` at /packs/<prefix>/<name> (the edge
 * Worker, pulled through from `upstream`), `static` at /runtime/<prefix>/<name>
 * (the app's own assets, copied from node_modules at build time).
 */
export type PackOrigin = 'r2' | 'static';

export interface Pack {
  id: string;
  title: string;
  prefix: string;
  origin: PackOrigin;
  /** Immutable upstream for r2 packs (`<upstream>/<name>`); null for static packs. */
  upstream: string | null;
  license: string;
  optional: boolean;
  files: PackFile[];
}

type Upstream = { url: string; license: string };
type RawPack = Omit<Pack, 'upstream' | 'license' | 'origin'> & {
  origin: string;
  upstream: string | null;
  license?: string;
};
const upstreams: Record<string, Upstream> = data.upstreams;
const rawPacks = data.packs as RawPack[];

/** datalab-to/indra-ocr at tag v1.1.0: the model set indra-ocr 1.1.2 downloads. */
export const INDRA_HF_COMMIT = /\/resolve\/([0-9a-f]{40})$/.exec(upstreams['hf-indra']!.url)![1]!;

export const PACKS: readonly Pack[] = rawPacks.map((p) => {
  if (p.origin !== 'r2' && p.origin !== 'static')
    throw new Error(`pack ${p.id}: bad origin ${p.origin}`);
  if (p.origin === 'static')
    return { ...p, origin: 'static', upstream: null, license: p.license ?? '' };
  const up = p.upstream ? upstreams[p.upstream] : undefined;
  if (!up) throw new Error(`pack ${p.id}: unknown upstream ${p.upstream}`);
  return { ...p, origin: 'r2', upstream: up.url, license: up.license };
});
