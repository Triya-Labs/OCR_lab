import type { DocState } from '../hooks/useDocument';
import type { EngineState } from '../hooks/useEngine';

interface Props {
  shellReady: boolean;
  modelsReady: boolean;
  engine: EngineState;
  doc: DocState;
}

export function StatusBar({ shellReady, modelsReady, engine, doc }: Props) {
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  const cores = navigator.hardwareConcurrency || 1;
  return (
    <footer className="statusbar">
      <span data-testid="isolation">
        {isolated
          ? 'cross-origin isolated (WASM threads available)'
          : 'not isolated (single-threaded WASM)'}
      </span>
      <span>{cores} logical cores</span>
      <span data-testid="shell">
        {shellReady ? 'app shell cached' : 'app shell not cached yet'}
      </span>
      <span>{modelsReady ? 'engine + models cached' : 'engine/models not downloaded'}</span>
      <span data-testid="engine">engine: {engine.status}</span>
      {doc.status === 'open' && <span data-testid="doc">{doc.pageCount} pages</span>}
      <span className="spacer" />
      <span>v{__APP_VERSION__}</span>
    </footer>
  );
}
