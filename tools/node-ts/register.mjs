// Run the workspace's TypeScript directly in Node 22 (no build step), for the
// parity harness and the benchmark:
//   node --experimental-transform-types --no-warnings --import ./tools/node-ts/register.mjs <file.ts>
// Node strips the types; this hook only resolves the extensionless relative
// imports the sources use ('./pymath' -> './pymath.ts').
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url);
