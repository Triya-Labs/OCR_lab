import { useMemo, useState } from 'react';
import { diagnostics } from '../diagnostics';
import { copyText } from '../download';
import type { EngineState } from '../hooks/useEngine';
import type { OcrState } from '../hooks/useOcr';
import type { PacksState } from '../hooks/usePacks';
import { devicePlan } from '../runtime/ocr';
import { ReportLink } from './ReportLink';

/** The diagnostics report as text (no document content). */
export function diagnosticsReport(packs: PacksState, engine: EngineState, ocr: OcrState): string {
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
}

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
  const report = useMemo(() => diagnosticsReport(packs, engine, ocr), [packs, engine, ocr]);
  return (
    <>
      <h4>Diagnostics</h4>
      <p className="muted small">
        Nothing is sent anywhere. “Report a problem” opens a GitHub issue with this report filled
        in, for you to review before posting. It holds the app, device, downloads and the last
        conversion’s per-page timings and errors: no document content (no file name, text or
        images).
      </p>
      <p className="row">
        <ReportLink className="button-link" title="">
          Report a problem
        </ReportLink>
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
