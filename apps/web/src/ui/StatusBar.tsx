import type { DocState } from '../hooks/useDocument';
import type { EngineState } from '../hooks/useEngine';
import type { OcrState } from '../hooks/useOcr';
import { devicePlan } from '../runtime/ocr';
import { HOME_URL } from '../report';
import { useSettings } from '../settings';
import { runText, useClock } from './RunProgress';

interface Props {
  shellReady: boolean;
  modelsReady: boolean;
  engine: EngineState;
  doc: DocState;
  ocr: OcrState;
}

/** The footer: privacy and offline state in plain words; the technical details on request. */
export function StatusBar({ shellReady, modelsReady, engine, doc, ocr }: Props) {
  const { technical } = useSettings();
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  const now = useClock(ocr.status === 'running');
  const plan = devicePlan();
  return (
    <footer className="statusbar">
      <span>🔒 Your files stay on this device</span>
      {ocr.status !== 'idle' && (
        <span data-testid="run-status" className="run-status">
          {runText(ocr, now)}
        </span>
      )}
      <span data-testid="shell" hidden={!technical}>
        {shellReady ? 'app shell cached' : 'app shell not cached yet'}
      </span>
      {technical && (
        <>
          <span data-testid="pool-shape">
            pool {plan.workers}×{plan.threadsPerWorker} ({plan.source})
          </span>
          <span data-testid="isolation">
            {isolated
              ? 'cross-origin isolated (WASM threads available)'
              : 'not isolated (single-threaded WASM)'}
          </span>
          <span>{modelsReady ? 'engine + models cached' : 'engine/models not downloaded'}</span>
        </>
      )}
      <span data-testid="engine" hidden={!technical}>
        engine: {engine.status}
      </span>
      {technical && doc.status === 'open' && (
        <span data-testid="doc-pages">{doc.pageCount} pages</span>
      )}
      <span className="spacer" />
      <a href={HOME_URL}>A free tool from Open Engineering Tools</a>
      <span className="muted">v{__APP_VERSION__}</span>
    </footer>
  );
}
