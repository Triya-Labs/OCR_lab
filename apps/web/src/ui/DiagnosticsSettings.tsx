import { useMemo, useState } from 'react';
import { diagnostics } from '../diagnostics';
import { copyText } from '../download';
import type { EngineState } from '../hooks/useEngine';
import type { OcrState } from '../hooks/useOcr';
import type { PacksState } from '../hooks/usePacks';
import { devicePlan } from '../runtime/ocr';

/** Opt-in diagnostics: shown here, copied on request, never sent. */
export function DiagnosticsSettings({
  packs,
  engine,
  ocr,
}: {
  packs: PacksState;
  engine: EngineState;
  ocr: OcrState;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const report = useMemo(() => {
    const plan = devicePlan();
    const nav = navigator as Navigator & { deviceMemory?: number };
    return JSON.stringify(
      diagnostics({
        version: __APP_VERSION__,
        userAgent: nav.userAgent,
        crossOriginIsolated: self.crossOriginIsolated,
        hardwareConcurrency: nav.hardwareConcurrency ?? null,
        deviceMemoryGB: nav.deviceMemory ?? null,
        serviceWorker: !!nav.serviceWorker?.controller,
        engine,
        packs: Object.fromEntries(
          Object.entries(packs.status).map(([id, s]) => [id, { complete: s.complete }]),
        ),
        storageUsage: packs.usage,
        pool: {
          workers: plan.workers,
          threadsPerWorker: plan.threadsPerWorker,
          source: plan.source,
          maxPagePixels: plan.maxPagePixels,
        },
        ocr,
      }),
      null,
      2,
    );
  }, [packs, engine, ocr]);
  return (
    <>
      <h3>Diagnostics</h3>
      <p className="muted small">
        Nothing is sent anywhere. If something goes wrong, copy this report and paste it where you
        ask for help: it holds the app, device, packs and the last run’s per-page timings and
        errors, and no document content (no file name, text or images).
      </p>
      <p>
        <button
          onClick={() =>
            void copyText(report).then((ok) => {
              setCopied(ok);
              setTimeout(() => setCopied(null), 2000);
            })
          }
        >
          {copied === null ? 'Copy diagnostics' : copied ? 'Copied' : 'Copy failed'}
        </button>
      </p>
      <details>
        <summary className="small">Show the report</summary>
        <pre className="md small" data-testid="diagnostics">
          {report}
        </pre>
      </details>
    </>
  );
}
