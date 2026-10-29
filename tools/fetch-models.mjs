// Download every pack file in packages/packs/src/packs.json into .cache/models/,
// verifying sizes and sha256. Used by the Node tests (model parity), CI, the
// Vite dev server and `pnpm r2:seed`.
//   node tools/fetch-models.mjs
import { allFiles, ensureCached, MODELS } from './packs-cache.mjs';

await ensureCached(allFiles());
console.log(`models ready in ${MODELS}`);
