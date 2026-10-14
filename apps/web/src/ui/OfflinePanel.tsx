import { useState } from 'react';
import { PACKS, packBytes } from '@ocr-lab/packs';
import type { PacksState } from '../hooks/usePacks';
import type { EngineState } from '../hooks/useEngine';
import { getViewer } from '../runtime/viewer';
import type { ModelCheck } from '../runtime/viewer-api';
import { formatBytes } from '../format';
import { PoolSettings } from './PoolSettings';
import { HistorySettings } from './HistorySettings';
import { DiagnosticsSettings } from './DiagnosticsSettings';
import type { OcrState } from '../hooks/useOcr';
import type { HistoryRecord } from '../history';

export function OfflinePanel({
  packs,
  engine,
  onClose,
  onShowRun,
  ocr,
}: {
  packs: PacksState;
  engine: EngineState;
  /** The current run, for the diagnostics report (no document content). */
  ocr: OcrState;
  onClose: () => void;
  onShowRun: (rec: HistoryRecord) => void;
}) {
  const required = PACKS.filter((p) => !p.optional);
  const missing = required.filter((p) => !packs.status[p.id]?.complete);
  const busy = Object.values(packs.progress).some(Boolean);
  const [checks, setChecks] = useState<ModelCheck[] | null>(null);
  const [checking, setChecking] = useState(false);

  const installRequired = async () => {
    for (const p of missing) await packs.install(p);
  };
  const runCheck = async () => {
    setChecking(true);
    try {
      const files = PACKS.filter((p) => p.origin === 'r2' && packs.status[p.id]?.complete)
        .flatMap((p) => p.files.map((f) => f.name))
        .filter((n) => n.endsWith('.onnx'));
      setChecks(await getViewer().checkModels(files));
    } finally {
      setChecking(false);
    }
  };

  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={onClose}
    >
      <div className="panel" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>Settings</h2>
          <button className="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <h3>Offline engine and models</h3>
        <p className="muted">
          Everything downloads once from this site and stays on your device. Each file is checked
          against its published SHA-256 before it is stored.
        </p>
        {missing.length > 0 && (
          <button className="primary" disabled={busy} onClick={() => void installRequired()}>
            Download everything required (
            {formatBytes(missing.reduce((s, p) => s + packBytes(p), 0))})
          </button>
        )}
        <ul className="packs">
          {PACKS.map((p) => {
            const st = packs.status[p.id];
            const pr = packs.progress[p.id];
            const err = packs.errors[p.id];
            return (
              <li key={p.id} data-testid={`pack-${p.id}`}>
                <div className="pack-head">
                  <div>
                    <strong>{p.title}</strong>
                    <div className="muted small">
                      {p.id} · {formatBytes(packBytes(p))} · {p.optional ? 'optional' : 'required'}{' '}
                      · {p.license}
                    </div>
                  </div>
                  {st?.complete ? (
                    <span className="pill ok">installed</span>
                  ) : pr ? (
                    <span className="pill">{Math.floor((100 * pr.loaded) / pr.total)}%</span>
                  ) : null}
                </div>
                {pr && (
                  <progress value={pr.loaded} max={pr.total} aria-label={`${p.id} download`} />
                )}
                {err && <div className="error">Download failed: {err}</div>}
                <div className="pack-actions">
                  {!st?.complete && (
                    <button
                      className="primary"
                      disabled={!!pr}
                      onClick={() => void packs.install(p)}
                    >
                      {st && st.installedFiles > 0 ? 'Resume download' : 'Download'}
                    </button>
                  )}
                  {st?.complete && <button onClick={() => void packs.remove(p)}>Remove</button>}
                </div>
              </li>
            );
          })}
        </ul>

        <h3>Engine check</h3>
        <p className="muted small" data-testid="engine-status">
          {engine.status === 'ready'
            ? `PDFium ready in ${engine.info.pdfiumMs.toFixed(0)} ms · ONNX Runtime ${engine.info.ortThreads} thread(s) · ${
                engine.info.crossOriginIsolated ? 'cross-origin isolated' : 'not isolated'
              }`
            : engine.status === 'error'
              ? `Engine error: ${engine.message}`
              : engine.status === 'loading'
                ? 'Starting the engine…'
                : 'The engine starts once the two runtime packs are installed.'}
        </p>
        <button disabled={engine.status !== 'ready' || checking} onClick={() => void runCheck()}>
          {checking ? 'Checking…' : 'Load and run every installed model'}
        </button>
        {checks && (
          <table className="checks" data-testid="model-checks">
            <thead>
              <tr>
                <th>Model</th>
                <th>Load</th>
                <th>Run</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {checks.map((c) => (
                <tr key={c.model}>
                  <td>{c.model}</td>
                  <td>{c.loadMs.toFixed(0)} ms</td>
                  <td>{c.runMs.toFixed(0)} ms</td>
                  <td className={c.ok ? 'ok' : 'error'}>{c.ok ? `ok ${c.outputs}` : c.error}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <p className="muted small">
          Storage used by this site: {packs.usage === null ? 'unknown' : formatBytes(packs.usage)} ·
          persistent storage:{' '}
          {packs.persisted === null
            ? 'unknown'
            : packs.persisted
              ? 'granted'
              : 'not granted (the browser may evict the files when space runs low)'}{' '}
          {packs.persisted === false && (
            <button className="link-button" onClick={() => void packs.persist()}>
              Ask again
            </button>
          )}
        </p>
        <PoolSettings />
        <HistorySettings
          onShow={(rec) => {
            onShowRun(rec);
            onClose();
          }}
        />
        <DiagnosticsSettings packs={packs} engine={engine} ocr={ocr} />
      </div>
    </div>
  );
}
