import { PACKS, type Pack, type PackFile } from './manifest';
import { PACKS_PATH } from './paths';

export * from './manifest';
export * from './paths';

/** The same-origin URL path a pack file is served at. */
export function packFileUrl(pack: Pack, file: PackFile): string {
  return `${PACKS_PATH}${pack.prefix}/${file.name}`;
}

export interface ResolvedFile {
  pack: Pack;
  file: PackFile;
  /** Object key in R2, e.g. `indra/v1.1/rec.onnx`. */
  key: string;
  /** Same-origin URL path, e.g. `/packs/indra/v1.1/rec.onnx`. */
  path: string;
  /** Immutable upstream URL `pnpm r2:seed` copies the file from. */
  upstreamUrl: string;
}

/** Every pack file (the edge Worker serves them all from R2). */
export function packFiles(packs: readonly Pack[] = PACKS): ResolvedFile[] {
  return packs.flatMap((pack) =>
    pack.files.map((file) => {
      const key = `${pack.prefix}/${file.name}`;
      return {
        pack,
        file,
        key,
        path: PACKS_PATH + key,
        upstreamUrl: `${pack.upstream}/${file.path ?? file.name}`,
      };
    }),
  );
}

const byKey = new Map(packFiles().map((f) => [f.key, f]));

/** The manifest entry for an R2 key, or undefined when the key is not a known R2 pack file. */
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
