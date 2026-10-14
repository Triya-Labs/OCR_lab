import { useEffect, useState } from 'react';
import type { DocState } from '../hooks/useDocument';
import type { EngineState } from '../hooks/useEngine';
import type { OcrState } from '../hooks/useOcr';
import { devicePlan } from '../runtime/ocr';
import { useSettings } from '../settings';

interface Props {
  shellReady: boolean;
  modelsReady: boolean;
  engine: EngineState;
  doc: DocState;
  ocr: OcrState;
}

/** Ticks once a second while `on`, so rates and the ETA move between pages. */
function useClock(on: boolean): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return on ? Math.max(now, performance.now()) : now;
}

const seconds = (ms: number) =>
  ms < 60_000
    ? `${Math.ceil(ms / 1000)} s`
    : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;

function runLabel(ocr: Exclude<OcrState, { status: 'idle' }>, now: number): string[] {
  const { run, info } = ocr;
  const total = run.order.length;
  const elapsed = (ocr.status === 'running' ? now - info.startedAt : run.ms) || 1;
  const rate = (1000 * run.done) / elapsed;
  const parts = [`${run.done}/${total} pages`];
  if (run.done > 0) parts.push(`${rate.toFixed(1)} pages/s`);
  parts.push(`workers ${info.workers}×${info.threads} thread${info.threads > 1 ? 's' : ''} · wasm`);
  if (ocr.status === 'running') {
    if (run.done > 0) parts.push(`ETA ${seconds(((total - run.done) / rate) * 1000)}`);
  } else parts.push(`${ocr.status} in ${seconds(run.ms)}`);
  return parts;
}

export function StatusBar({ shellReady, modelsReady, engine, doc, ocr }: Props) {
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  useSettings(); // the planned shape follows the settings
  const now = useClock(ocr.status === 'running');
  const plan = devicePlan();
  return (
    <footer className="statusbar">
      {ocr.status !== 'idle' ? (
        <span data-testid="run-status" className="run-status">
          {runLabel(ocr, now).join(' · ')}
        </span>
      ) : (
        <span data-testid="pool-shape">
          pool {plan.workers}×{plan.threadsPerWorker} ({plan.source})
        </span>
      )}
      <span data-testid="isolation">
        {isolated
          ? 'cross-origin isolated (WASM threads available)'
          : 'not isolated (single-threaded WASM)'}
      </span>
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
