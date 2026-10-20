import { useState } from 'react';
import type { ScriptGroup } from '@ocr-lab/engine-api';
import { PACKS } from '@ocr-lab/packs';
import type { OcrState } from '../hooks/useOcr';
import type { PacksState } from '../hooks/usePacks';
import { formatBytes } from '../format';
import { SCRIPT_PACKS } from '../scripts';

type Run = Exclude<OcrState, { status: 'idle' }>;

/** Lines per script group that the run's pages read without that group's recognizer. */
export function unroutedTotals(run: Run): Partial<Record<ScriptGroup, number>> {
  const out: Partial<Record<ScriptGroup, number>> = {};
  for (const i of run.run.order) {
    const u = run.run.pages[i]?.unroutedGroups;
    if (u)
      for (const [g, n] of Object.entries(u) as [ScriptGroup, number][]) out[g] = (out[g] ?? 0) + n;
  }
  return out;
}

/**
 * Lines the script classifier gave to a script whose recognizer was not loaded
 * were read by the core models, which do not know that script: say so, and
 * offer the pack. Nothing downloads until the user clicks (offline-first).
 */
export function UnroutedBanner({
  run,
  packs,
  enabled,
  onEnable,
}: {
  run: Run;
  packs: PacksState;
  /** The options bar's script choices. */
  enabled: Record<ScriptGroup, boolean>;
  onEnable: (g: ScriptGroup) => void;
}) {
  const [dismissed, setDismissed] = useState<number | null>(null);
  const totals = unroutedTotals(run);
  const groups = SCRIPT_PACKS.filter((s) => (totals[s.group] ?? 0) > 0);
  if (!groups.length || dismissed === run.info.startedAt) return null;
  return (
    <div className="banner info" role="status" data-testid="unrouted-banner">
      <div className="unrouted">
        {groups.map((s) => {
          const n = totals[s.group]!;
          const pack = PACKS.find((p) => p.id === s.packId)!;
          const installed = packs.status[s.packId]?.complete ?? false;
          const pr = packs.progress[s.packId];
          const err = packs.errors[s.packId];
          return (
            <p key={s.group} data-group={s.group}>
              {n > 1 ? `${n} lines look` : '1 line looks'} like {s.label} script but{' '}
              {n > 1 ? 'were' : 'was'} read without its recognizer.{' '}
              {!installed ? (
                pr ? (
                  <span>Downloading… {Math.floor((100 * pr.loaded) / pr.total)}%</span>
                ) : (
                  <button onClick={() => void packs.install(pack)}>
                    Download the {s.label} pack ({formatBytes(s.bytes)})
                  </button>
                )
              ) : !enabled[s.group] ? (
                <button onClick={() => onEnable(s.group)}>Use the {s.label} pack</button>
              ) : (
                <span>The pack is ready: run again to read them.</span>
              )}
              {err && <span className="error"> Download failed: {err}</span>}
            </p>
          );
        })}
      </div>
      <button
        className="ghost"
        aria-label="Dismiss"
        onClick={() => setDismissed(run.info.startedAt)}
      >
        ✕
      </button>
    </div>
  );
}
