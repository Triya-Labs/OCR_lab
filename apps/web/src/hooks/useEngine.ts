import { useEffect, useState } from 'react';
import { getEngine } from '../runtime/engine';
import type { EngineInfo } from '../runtime/engine-api';

export type EngineState =
  | { status: 'unavailable' }
  | { status: 'loading' }
  | { status: 'ready'; info: EngineInfo }
  | { status: 'error'; message: string };

/** Starts the engine worker once the runtime packs (PDFium, ONNX Runtime) are cached. */
export function useEngine(runtimeInstalled: boolean): EngineState {
  const [state, setState] = useState<EngineState>({ status: 'unavailable' });
  useEffect(() => {
    if (!runtimeInstalled) return;
    let alive = true;
    setState({ status: 'loading' });
    getEngine()
      .init()
      .then((info) => alive && setState({ status: 'ready', info }))
      .catch((e: unknown) => alive && setState({ status: 'error', message: String(e) }));
    return () => {
      alive = false;
    };
  }, [runtimeInstalled]);
  return state;
}
