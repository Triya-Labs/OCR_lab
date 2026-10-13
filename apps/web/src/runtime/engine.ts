import * as Comlink from 'comlink';
import type { EngineApi } from './engine-api';

let engine: Comlink.Remote<EngineApi> | null = null;

/** The engine worker (one per tab for now; the S6 pool replaces this). */
export function getEngine(): Comlink.Remote<EngineApi> {
  engine ??= Comlink.wrap<EngineApi>(
    new Worker(new URL('../workers/engine.worker.ts', import.meta.url), { type: 'module' }),
  );
  return engine;
}
