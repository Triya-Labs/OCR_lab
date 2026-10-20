// Seeds the local R2 bucket of `wrangler dev` with the model files from
// .cache/models (fetched and sha256-checked by `pnpm models`), so the browser
// OCR tests install model packs without network. With E2E_NETWORK=1 it removes
// what it seeded instead, so those tests exercise the real pull-through from
// Hugging Face.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const STATE = join(ROOT, '.wrangler/e2e-state');
const MODELS = join(ROOT, '.cache/models');
const MARK = join(STATE, 'seeded-models.json');

const wrangler = (args) =>
  execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'r2', 'object', ...args, '--local', '--persist-to', STATE],
    {
      cwd: ROOT,
      stdio: 'ignore',
    },
  );
const bucket = 'indra-lab-packs';

if (process.env.E2E_NETWORK) {
  if (existsSync(MARK)) {
    for (const key of Object.keys(JSON.parse(readFileSync(MARK, 'utf8'))))
      wrangler(['delete', `${bucket}/${key}`]);
    rmSync(MARK);
    console.log('seed-r2: removed the seeded models (E2E_NETWORK=1 pulls them from Hugging Face)');
  }
  process.exit(0);
}
const manifest = JSON.parse(readFileSync(join(ROOT, 'packages/packs/src/packs.json'), 'utf8'));
// The packs the browser tests install: every Indra pack (core, the three script
// packs with their .npz language models, math).
const SEED = new Set(manifest.packs.filter((p) => p.id.startsWith('indra-')).map((p) => p.id));
const seeded = existsSync(MARK) ? JSON.parse(readFileSync(MARK, 'utf8')) : {};
let n = 0;
for (const pack of manifest.packs) {
  if (pack.origin !== 'r2' || !SEED.has(pack.id)) continue;
  for (const f of pack.files) {
    const path = join(MODELS, f.name);
    if (!existsSync(path)) continue;
    const key = `${pack.prefix}/${f.name}`;
    if (seeded[key] === f.sha256) continue;
    const sha = createHash('sha256').update(readFileSync(path)).digest('hex');
    if (sha !== f.sha256) throw new Error(`${path}: sha256 ${sha} != manifest ${f.sha256}`);
    execFileSync(
      'pnpm',
      [
        'exec',
        'wrangler',
        'r2',
        'object',
        'put',
        `${bucket}/${key}`,
        '--file',
        path,
        '--local',
        '--persist-to',
        STATE,
      ],
      { cwd: ROOT, stdio: 'ignore' },
    );
    seeded[key] = f.sha256;
    n++;
  }
}
mkdirSync(STATE, { recursive: true });
writeFileSync(MARK, JSON.stringify(seeded, null, 1));
console.log(`seed-r2: ${n} model file(s) put into local R2 (${Object.keys(seeded).length} seeded)`);
