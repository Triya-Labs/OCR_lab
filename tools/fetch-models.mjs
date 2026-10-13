// Download every pack file in packages/packs/src/packs.json into .cache/models/,
// verifying sizes and sha256. Used by the Node tests (model parity) and CI.
//   node tools/fetch-models.mjs
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(join(root, 'packages/packs/src/packs.json'), 'utf8'));
const out = join(root, '.cache/models');
mkdirSync(out, { recursive: true });
const sha = (b) => createHash('sha256').update(b).digest('hex');

for (const pack of manifest.packs) {
  if (pack.origin !== 'r2') continue; // runtime packs come from node_modules
  const base = manifest.upstreams[pack.upstream].url;
  for (const f of pack.files) {
    const dest = join(out, f.name);
    if (existsSync(dest) && sha(readFileSync(dest)) === f.sha256) continue;
    let buf;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(`${base}/${f.name}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        buf = Buffer.from(await res.arrayBuffer());
        break;
      } catch (e) {
        if (attempt === 4) throw e;
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    if (buf.length !== f.bytes || sha(buf) !== f.sha256) throw new Error(`${f.name}: size/sha256 mismatch`);
    writeFileSync(dest + '.part', buf);
    renameSync(dest + '.part', dest);
    console.log(`fetched ${f.name} (${(f.bytes / 1e6).toFixed(1)} MB)`);
  }
}
console.log(`models ready in ${out}`);
