import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { EngineId } from '@ocr-lab/engine-api';
import { PACKS, packBytes, type Pack } from '@ocr-lab/packs';
import type { PacksState } from '../hooks/usePacks';
import type { EngineState } from '../hooks/useEngine';
import { getViewer } from '../runtime/viewer';
import type { ModelCheck } from '../runtime/viewer-api';
import { RUNTIME_ORT } from '../runtime/pack-files';
import { formatBytes } from '../format';
import { TESS_LANGUAGES } from '../languages';
import { CORE_LANGUAGES, INDRA_MATH, SCRIPT_PACKS } from '../scripts';
import { updateSettings, useSettings, type Theme } from '../settings';
import { ENGINES, STARTER } from '../starter';
import { PoolSettings } from './PoolSettings';
import { HistorySettings } from './HistorySettings';
import { DiagnosticsSettings } from './DiagnosticsSettings';
import type { OcrState } from '../hooks/useOcr';
import type { HistoryRecord } from '../history';
import { CheckIcon, XIcon } from './icons';

const THEMES: [Theme, string][] = [
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['system', 'Match my device'],
];

/**
 * One download in plain words: a pack, or a set of packs (an engine's basic
 * set) that downloads and shows as one. Language packs can be removed again.
 */
function DownloadRow({
  packs,
  list,
  title,
  detail,
  removable,
  testId,
}: {
  packs: PacksState;
  list: readonly Pack[];
  title: string;
  detail?: string;
  removable: boolean;
  testId: string;
}) {
  const missing = list.filter((p) => !packs.status[p.id]?.complete);
  const done = missing.length === 0;
  const busy = list.some((p) => packs.progress[p.id]);
  const err = list.map((p) => packs.errors[p.id]).find(Boolean);
  const total = list.reduce((s, p) => s + packBytes(p), 0);
  const loaded = list.reduce(
    (s, p) =>
      s +
      (packs.status[p.id]?.complete
        ? packBytes(p)
        : (packs.progress[p.id]?.loaded ?? packs.status[p.id]?.installedBytes ?? 0)),
    0,
  );
  // A pack started and not finished (a shared pack already installed does not count).
  const partial = missing.some((p) => (packs.status[p.id]?.installedFiles ?? 0) > 0);
  const toGet = missing.reduce((s, p) => s + packBytes(p), 0);
  const install = async () => {
    for (const p of missing) if (!(await packs.install(p))) break;
  };
  return (
    <li className="download-row" data-testid={testId}>
      <div className="download-text">
        <strong>{title}</strong>
        {detail && <span className="muted small">{detail}</span>}
        {busy && <progress value={loaded} max={total} aria-label={`${title} download`} />}
        {err && <span className="error small">Download failed: {err}</span>}
      </div>
      <span className="muted small size">{formatBytes(done ? total : toGet)}</span>
      {done ? (
        <span className="download-actions">
          <span className="pill ok">
            <CheckIcon size={14} /> installed
          </span>
          {removable && (
            <button
              className="icon-button"
              aria-label={`Remove ${title}`}
              title="Remove (frees space; you can download it again)"
              onClick={() => void Promise.all(list.map((p) => packs.remove(p)))}
            >
              <XIcon size={16} />
            </button>
          )}
        </span>
      ) : busy ? (
        <span className="pill">{Math.floor((100 * loaded) / total)}%</span>
      ) : (
        <button className="primary small-button" onClick={() => void install()}>
          {partial ? 'Resume' : 'Download'}
        </button>
      )}
    </li>
  );
}

const pack = (id: string) => PACKS.find((p) => p.id === id)!;

function EngineDownloads({ engine, packs }: { engine: EngineId; packs: PacksState }) {
  return (
    <div className="engine-downloads">
      <h4>{ENGINES[engine].name}</h4>
      <ul className="downloads">
        <DownloadRow
          packs={packs}
          list={STARTER[engine]}
          title="Engine with English"
          detail={
            engine === 'indra'
              ? `Reads ${CORE_LANGUAGES}.`
              : 'The Tesseract engine and its English model.'
          }
          removable={false}
          testId={`starter-${engine}`}
        />
        {engine === 'indra' &&
          SCRIPT_PACKS.map((s) => (
            <DownloadRow
              key={s.group}
              packs={packs}
              list={[pack(s.packId)]}
              title={s.label}
              detail={s.languages}
              removable
              testId={`pack-${s.packId}`}
            />
          ))}
        {engine === 'indra' && (
          <DownloadRow
            packs={packs}
            list={[pack(INDRA_MATH)]}
            title="Math formulas"
            detail="Reads formulas as LaTeX (Options → Math formulas)."
            removable
            testId={`pack-${INDRA_MATH}`}
          />
        )}
        {engine === 'tesseract' &&
          TESS_LANGUAGES.filter((l) => l.code !== 'eng').map((l) => (
            <DownloadRow
              key={l.code}
              packs={packs}
              list={[pack(l.packId)]}
              title={l.label}
              removable
              testId={`pack-${l.packId}`}
            />
          ))}
      </ul>
    </div>
  );
}

export function SettingsPanel({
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
  const settings = useSettings();
  const [checks, setChecks] = useState<ModelCheck[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const ortInstalled = packs.status[RUNTIME_ORT]?.complete ?? false;

  const runCheck = async () => {
    setChecking(true);
    try {
      const files = PACKS.filter((p) => packs.status[p.id]?.complete)
        .flatMap((p) => p.files.map((f) => f.name))
        .filter((n) => n.endsWith('.onnx'));
      setChecks(await getViewer().checkModels(files));
    } finally {
      setChecking(false);
    }
  };

  // A modal dialog: focus moves in (and back where it was on close), Tab stays
  // inside, Escape closes it.
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => before?.focus?.();
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !panel.current) return;
    const items = [
      ...panel.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === panel.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={onClose}
      onKeyDown={onKeyDown}
    >
      <div className="panel" ref={panel} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>Settings</h2>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <XIcon />
          </button>
        </header>

        <section className="settings-section" aria-label="Appearance">
          <h3>Appearance</h3>
          <div className="segmented" role="radiogroup" aria-label="Theme">
            {THEMES.map(([t, label]) => (
              <button
                key={t}
                role="radio"
                aria-checked={settings.theme === t}
                className={settings.theme === t ? 'on' : ''}
                onClick={() => updateSettings({ theme: t })}
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        <section className="settings-section" aria-label="Languages and downloads">
          <h3>Languages and downloads</h3>
          <p className="muted small">
            Each download happens once and stays in this browser, so the app also works without
            internet. Add only the languages you need.
          </p>
          <EngineDownloads engine="indra" packs={packs} />
          <EngineDownloads engine="tesseract" packs={packs} />
        </section>

        <section className="settings-section" aria-label="Privacy and storage">
          <h3>Privacy and storage</h3>
          <p className="muted small">
            Your PDFs are read on this device and are never uploaded. This site uses{' '}
            {packs.usage === null ? 'some' : formatBytes(packs.usage)} of storage for the engine and
            languages.
            {packs.persisted === false && (
              <>
                {' '}
                The browser may clear it when space runs low.{' '}
                <button className="link-button" onClick={() => void packs.persist()}>
                  Ask to keep it
                </button>
              </>
            )}
          </p>
          <HistorySettings
            onShow={(rec) => {
              onShowRun(rec);
              onClose();
            }}
          />
          <p className="row">
            {confirmClear ? (
              <>
                <span className="small">Remove every download? You can download them again.</span>
                <button
                  className="danger small-button"
                  onClick={() => void packs.removeAll().then(() => setConfirmClear(false))}
                >
                  Remove all
                </button>
                <button className="small-button" onClick={() => setConfirmClear(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button className="small-button" onClick={() => setConfirmClear(true)}>
                Free up space: remove all downloads
              </button>
            )}
          </p>
        </section>

        <details className="settings-section advanced">
          <summary>
            <h3>Advanced</h3>
          </summary>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.technical}
              onChange={(e) => updateSettings({ technical: e.target.checked })}
            />
            Show technical details (line and timing tabs, detection overlays, engine status)
          </label>
          <PoolSettings />
          <h4>Engine check</h4>
          <p className="muted small" data-testid="engine-status">
            {engine.status === 'ready'
              ? `PDF engine ready in ${engine.info.pdfiumMs.toFixed(0)} ms · ${
                  engine.info.crossOriginIsolated ? 'cross-origin isolated' : 'not isolated'
                }`
              : engine.status === 'error'
                ? `Engine error: ${engine.message}`
                : engine.status === 'loading'
                  ? 'Starting the engine…'
                  : 'The engine starts once a basic set is downloaded.'}
          </p>
          <button
            className="small-button"
            disabled={engine.status !== 'ready' || !ortInstalled || checking}
            onClick={() => void runCheck()}
          >
            {checking ? 'Checking…' : 'Load and run every downloaded Indra model'}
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
          <DiagnosticsSettings packs={packs} engine={engine} ocr={ocr} />
        </details>
      </div>
    </div>
  );
}
