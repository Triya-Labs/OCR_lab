import { PACKS, type Pack, type PackFile } from './manifest';
import { PACKS_PATH } from './paths';

export * from './manifest';
export * from './paths';

export interface ResolvedFile {
  pack: Pack;
  file: PackFile;
  /** Object key in R2, e.g. `indra/v3.1/rec.onnx`. */
  key: string;
  /** Same-origin URL path, e.g. `/packs/indra/v3.1/rec.onnx`. */
  path: string;
  /** Immutable upstream URL to pull the file from when R2 lacks it. */
  upstreamUrl: string;
}

export function packFiles(packs: readonly Pack[] = PACKS): ResolvedFile[] {
  return packs.flatMap((pack) =>
    pack.files.map((file) => {
      const key = `${pack.prefix}/${file.name}`;
      return {
        pack,
        file,
        key,
        path: PACKS_PATH + key,
        upstreamUrl: `${pack.upstream}/${file.name}`,
      };
    }),
  );
}

const byKey = new Map(packFiles().map((f) => [f.key, f]));

/** The manifest entry for an R2 key, or undefined when the key is not a known pack file. */
export function resolveKey(key: string): ResolvedFile | undefined {
  return byKey.get(key);
}

export function packBytes(pack: Pack): number {
  return pack.files.reduce((n, f) => n + f.bytes, 0);
}

/** The manifest as served at `/packs/manifest.json`. */
export function manifestJson(): { schema: 1; packs: Pack[] } {
  return { schema: 1, packs: [...PACKS] };
}
