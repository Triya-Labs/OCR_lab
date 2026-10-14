import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// './pymath' -> './pymath.ts', '../src' -> '../src/index.ts' (TypeScript "Bundler" resolution).
export async function resolve(specifier, context, next) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.endsWith('.ts')) {
    const url = new URL(specifier, context.parentURL);
    const path = fileURLToPath(url);
    if (!/\.[cm]?[jt]s$/.test(path)) {
      if (existsSync(path + '.ts')) return next(url.href + '.ts', context);
      if (existsSync(path) && statSync(path).isDirectory() && existsSync(path + '/index.ts')) {
        return next(url.href.replace(/\/?$/, '/index.ts'), context);
      }
    }
  }
  return next(specifier, context);
}
