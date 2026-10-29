import { WORKER_MB } from '@ocr-lab/engine-api';
import { deviceDefault, devicePlan } from '../runtime/ocr';
import { updateSettings, useSettings } from '../settings';

const WORKER_CHOICES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16];
const THREAD_CHOICES = [1, 2, 4];

/** The page-worker pool shape: the device default (speed first) or a fixed one. */
export function PoolSettings() {
  const settings = useSettings();
  const def = deviceDefault();
  const plan = devicePlan();
  const isolated = globalThis.crossOriginIsolated ?? false;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const mb = plan.workers * WORKER_MB;
  return (
    <section aria-label="Performance">
      <h4>Speed</h4>
      <p className="muted small">
        Pages are read in parallel, one page per worker. Lower the number of workers if the browser
        runs out of memory on large documents. The default is one single-threaded worker per core (
        {nav.hardwareConcurrency ?? 1} cores
        {nav.deviceMemory ? `, ${nav.deviceMemory} GB memory reported` : ''}): the fastest shape we
        measured. Each worker needs up to about {WORKER_MB} MB.
      </p>
      <div className="settings-row">
        <label>
          Workers
          <select
            aria-label="Workers"
            value={settings.workers ?? ''}
            onChange={(e) =>
              updateSettings({ workers: e.target.value ? Number(e.target.value) : null })
            }
          >
            <option value="">default ({def.workers})</option>
            {WORKER_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label title={isolated ? '' : 'Needs cross-origin isolation'}>
          Threads per worker
          <select
            aria-label="Threads per worker"
            value={settings.threads ?? ''}
            disabled={!isolated}
            onChange={(e) =>
              updateSettings({ threads: e.target.value ? Number(e.target.value) : null })
            }
          >
            <option value="">default ({def.threadsPerWorker})</option>
            {THREAD_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="muted small" data-testid="pool-plan">
        Next run: {plan.workers} worker{plan.workers > 1 ? 's' : ''} × {plan.threadsPerWorker}{' '}
        thread{plan.threadsPerWorker > 1 ? 's' : ''} ({plan.source}), up to about{' '}
        {mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`} of memory.
        {nav.deviceMemory && mb > nav.deviceMemory * 1024 * 0.75
          ? ' That is close to this device’s memory: the browser may stop a worker.'
          : ''}
      </p>
    </section>
  );
}
