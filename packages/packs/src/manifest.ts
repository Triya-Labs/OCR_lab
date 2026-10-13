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

export interface Pack {
  id: string;
  title: string;
  /** Key prefix in the R2 bucket; files are served at `/packs/<prefix>/<name>`. */
  prefix: string;
  /** Immutable upstream the edge Worker pulls a missing file from (`<upstream>/<name>`). */
  upstream: string;
  license: string;
  optional: boolean;
  files: PackFile[];
}

type Upstream = { url: string; license: string };
type RawPack = Omit<Pack, 'license'>;
const upstreams: Record<string, Upstream> = data.upstreams;
const rawPacks: RawPack[] = data.packs;

/** datalab-to/indra-ocr at tag v3.1: the model set indra-ocr 0.3.1 pins. */
export const INDRA_HF_COMMIT = /\/resolve\/([0-9a-f]{40})$/.exec(upstreams['hf-indra']!.url)![1]!;

export const PACKS: readonly Pack[] = rawPacks.map((p) => {
  const up = upstreams[p.upstream];
  if (!up) throw new Error(`pack ${p.id}: unknown upstream ${p.upstream}`);
  return { ...p, upstream: up.url, license: up.license };
});
