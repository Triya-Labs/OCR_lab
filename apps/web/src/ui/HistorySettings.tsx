import { useCallback, useEffect, useState } from 'react';
import {
  clearRuns,
  deleteRun,
  getRun,
  listRuns,
  type HistoryEntry,
  type HistoryRecord,
} from '../history';
import { HISTORY_FAILED, HISTORY_SAVED } from '../hooks/useOcr';
import { updateSettings, useSettings } from '../settings';
import { formatBytes } from '../format';

// A failed save is remembered for when Settings opens (the panel is usually closed then).
let lastSaveError: string | null = null;
addEventListener(HISTORY_FAILED, (e) => {
  lastSaveError = String((e as CustomEvent).detail);
});

/** Settings → History: opt-in, stored in this browser only (results, never the PDF). */
export function HistorySettings({ onShow }: { onShow: (rec: HistoryRecord) => void }) {
  const { history } = useSettings();
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    listRuns()
      .then(setEntries)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  const [saveError, setSaveError] = useState<string | null>(lastSaveError);
  useEffect(() => {
    refresh();
    const saved = () => {
      lastSaveError = null;
      setSaveError(null);
      refresh();
    };
    addEventListener(HISTORY_SAVED, saved);
    return () => removeEventListener(HISTORY_SAVED, saved);
  }, [refresh]);
  return (
    <section aria-label="History">
      <label className="check">
        <input
          type="checkbox"
          checked={history}
          onChange={(e) => updateSettings({ history: e.target.checked })}
        />
        Remember my recent conversions in this browser (the results only, never the PDF)
      </label>
      {error && <p className="error">History is unavailable: {error}</p>}
      {saveError && (
        <p className="error" data-testid="history-save-error">
          The last conversion could not be saved: {saveError}
        </p>
      )}
      {entries && entries.length > 0 && (
        <>
          <ul className="history" data-testid="history">
            {entries.map((e) => (
              <li key={e.id}>
                <div>
                  <strong>{e.fileName}</strong>
                  <div className="muted small">
                    {new Date(e.savedAt).toLocaleString()} · {e.pages} pages ·{' '}
                    {(e.ms / 1000).toFixed(1)} s · {formatBytes(e.fileSize)}
                    {e.status === 'cancelled' ? ' · cancelled' : ''}
                  </div>
                </div>
                <div className="pack-actions">
                  <button onClick={() => void getRun(e.id).then((rec) => rec && onShow(rec))}>
                    Show
                  </button>
                  <button onClick={() => void deleteRun(e.id).then(refresh)}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
          <button className="small-button" onClick={() => void clearRuns().then(refresh)}>
            Clear history
          </button>
        </>
      )}
      {entries && entries.length === 0 && history && (
        <p className="muted small">No conversions saved yet.</p>
      )}
    </section>
  );
}
