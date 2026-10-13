import { PACKS, packBytes } from '@ocr-lab/packs';
import type { PacksState } from '../hooks/usePacks';
import { formatBytes } from '../format';

export function OfflinePanel({ packs, onClose }: { packs: PacksState; onClose: () => void }) {
  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Offline models"
      onClick={onClose}
    >
      <div className="panel" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>Offline models</h2>
          <button className="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <p className="muted">
          Models download once from this site and stay on your device. Each file is checked against
          its published SHA-256 before it is stored.
        </p>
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
                      {p.id} · {formatBytes(packBytes(p))} · {p.optional ? 'optional' : 'required'}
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
        <p className="muted small">
          Storage used by this site: {packs.usage === null ? 'unknown' : formatBytes(packs.usage)} ·
          persistent storage:{' '}
          {packs.persisted === null
            ? 'unknown'
            : packs.persisted
              ? 'granted'
              : 'not granted (the browser may evict models when space runs low)'}
        </p>
      </div>
    </div>
  );
}
