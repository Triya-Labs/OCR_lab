// Every pack file in packages/packs/src/packs.json, fetched once from its pinned
// upstream (a Hugging Face commit or an exact npm version on jsDelivr) into
// .cache/models/<name>, size and sha256 checked. File names are unique across
// packs (a test checks it), so the directory is flat. Used by `pnpm models`
// (Node tests), `pnpm r2:seed` (uploads to R2) and the Vite dev server.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = new URL('..', import.meta.url).pathname;
export const MODELS = join(ROOT, '.cache/models');
export const manifest = JSON.parse(
  readFileSync(join(ROOT, 'packages/packs/src/packs.json'), 'utf8'),
);

export const sha256 = (b) => createHash('sha256').update(b).digest('hex');

/** Every pack file: its R2 key, its upstream URL and its path in .cache/models. */
export function allFiles(packIds = null) {
  return manifest.packs
    .filter((p) => !packIds || packIds.includes(p.id))
    .flatMap((pack) =>
      pack.files.map((f) => ({
        pack,
        file: f,
        key: `${pack.prefix}/${f.name}`,
        url: `${manifest.upstreams[pack.upstream].url}/${f.path ?? f.name}`,
        local: join(MODELS, f.name),
      })),
    );
}

/** Make sure every listed file is in .cache/models with the pinned sha256. */
export async function ensureCached(files, log = console.log) {
  mkdirSync(MODELS, { recursive: true });
  for (const { file, url, local } of files) {
    if (existsSync(local) && sha256(readFileSync(local)) === file.sha256) continue;
    let buf;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        buf = Buffer.from(await res.arrayBuffer());
        break;
      } catch (e) {
        if (attempt === 4) throw new Error(`${url}: ${e.message}`);
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    if (buf.length !== file.bytes || sha256(buf) !== file.sha256)
      throw new Error(`${file.name}: size/sha256 mismatch with the manifest (${url})`);
    writeFileSync(local + '.part', buf);
    renameSync(local + '.part', local);
    log(`fetched ${file.name} (${(file.bytes / 1e6).toFixed(1)} MB)`);
  }
}
