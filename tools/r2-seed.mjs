// Upload every pack file to the R2 bucket the edge Worker serves /packs/* from.
// The Worker never fetches from Hugging Face or npm itself: R2 must hold every
// file before users can download it. Files come from .cache/models (fetched
// from their pinned upstream and sha256-checked first, see packs-cache.mjs).
//
//   pnpm r2:seed                       upload to the real bucket (wrangler login first)
//   pnpm r2:seed --site https://ocr-lab.openengtools.com
//                                      skip the files that site already serves
//   pnpm r2:seed --only runtime-ort@1.30.0,indra-core@v1.1
//   pnpm r2:seed --dry-run             list what would be uploaded
//   node tools/r2-seed.mjs --local --persist-to .wrangler/e2e-state
//                                      seed the local R2 of `wrangler dev` (e2e)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { allFiles, ensureCached, ROOT } from './packs-cache.mjs';

const { values: args } = parseArgs({
  options: {
    local: { type: 'boolean', default: false },
    'persist-to': { type: 'string' },
    bucket: { type: 'string', default: 'indra-lab-packs' },
    site: { type: 'string' },
    only: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false },
  },
});
const log = args.quiet ? () => {} : console.log;
const files = allFiles(args.only ? args.only.split(',') : null);
await ensureCached(files, log);

const target = args.local
  ? ['--local', ...(args['persist-to'] ? ['--persist-to', args['persist-to']] : [])]
  : ['--remote'];
// Local seeding remembers what it put (re-runs of `pnpm e2e` upload nothing).
const mark = args.local && args['persist-to'] ? join(args['persist-to'], 'seeded-packs.json') : null;
const seeded = mark && existsSync(mark) ? JSON.parse(readFileSync(mark, 'utf8')) : {};

async function served(key, bytes) {
  if (!args.site) return false;
  try {
    const res = await fetch(new URL(`/packs/${key}`, args.site), { method: 'HEAD' });
    return res.ok && Number(res.headers.get('content-length')) === bytes;
  } catch {
    return false;
  }
}

const TYPES = [
  ['.json', 'application/json'],
  ['.js', 'text/javascript'],
  ['.wasm', 'application/wasm'],
  ['LICENSE', 'text/plain; charset=utf-8'],
];
let put = 0;
let bytes = 0;
for (const { file, key, local } of files) {
  if (seeded[key] === file.sha256 || (await served(key, file.bytes))) continue;
  const type = TYPES.find(([s]) => file.name.endsWith(s))?.[1] ?? 'application/octet-stream';
  log(`${args['dry-run'] ? 'would put' : 'put'} ${key} (${(file.bytes / 1e6).toFixed(1)} MB)`);
  if (!args['dry-run']) {
    execFileSync(
      'pnpm',
      [
        'exec',
        'wrangler',
        'r2',
        'object',
        'put',
        `${args.bucket}/${key}`,
        '--file',
        local,
        '--content-type',
        type,
        '--cache-control',
        'public, max-age=31536000, immutable',
        ...target,
      ],
      { cwd: ROOT, stdio: args.quiet ? 'ignore' : ['ignore', 'ignore', 'inherit'] },
    );
    seeded[key] = file.sha256;
  }
  put++;
  bytes += file.bytes;
}
if (mark) {
  mkdirSync(args['persist-to'], { recursive: true });
  writeFileSync(mark, JSON.stringify(seeded, null, 1));
}
console.log(
  `r2-seed: ${put} file(s), ${(bytes / 1e6).toFixed(1)} MB ${args['dry-run'] ? 'to upload' : 'uploaded'} to ${args.local ? 'local' : 'remote'} ${args.bucket}; ${files.length - put} already there`,
);
