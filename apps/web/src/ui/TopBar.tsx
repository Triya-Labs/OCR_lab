import { useRef } from 'react';
import { formatBytes } from '../format';

export interface EngineOptions {
  mode: 'auto' | 'ocr' | 'text';
  dpi: number;
  cjk: boolean;
  math: boolean;
  furniture: boolean;
}

export const DEFAULT_OPTIONS: EngineOptions = {
  mode: 'auto',
  dpi: 200,
  cjk: false,
  math: false,
  furniture: false,
};

interface Props {
  file: File | null;
  onFile: (f: File) => void;
  options: EngineOptions;
  onOptions: (o: EngineOptions) => void;
  cjkInstalled: boolean;
  offlineReady: boolean;
  onOpenPanel: () => void;
  /** Why OCR cannot run yet, or null when it can. */
  runBlocked: string | null;
  running: boolean;
  onRun: () => void;
  onCancel: () => void;
}

export function TopBar({
  file,
  onFile,
  options,
  onOptions,
  cjkInstalled,
  offlineReady,
  onOpenPanel,
  runBlocked,
  running,
  onRun,
  onCancel,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const set = <K extends keyof EngineOptions>(k: K, v: EngineOptions[K]) =>
    onOptions({ ...options, [k]: v });
  return (
    <header className="topbar">
      <div className="brand">
        <img src="/icons/icon-192.png" alt="" width={28} height={28} />
        <span>OCR Lab</span>
        <span className="engine-tag">Indra OCR</span>
      </div>
      <button className="primary" onClick={() => input.current?.click()}>
        Open PDF
      </button>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = '';
        }}
      />
      {file && (
        <span className="file-chip" title={file.name}>
          {file.name} · {formatBytes(file.size)}
        </span>
      )}
      <div className="options" role="group" aria-label="Engine options">
        <label>
          Mode
          <select
            value={options.mode}
            onChange={(e) => set('mode', e.target.value as EngineOptions['mode'])}
          >
            <option value="auto">auto (text layer + OCR)</option>
            <option value="ocr">ocr (always OCR)</option>
            <option value="text">text (text layer only)</option>
          </select>
        </label>
        <label>
          DPI
          <select value={options.dpi} onChange={(e) => set('dpi', Number(e.target.value))}>
            {[150, 200, 300].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label title={cjkInstalled ? '' : 'Install the Chinese pack first'}>
          <input
            type="checkbox"
            checked={options.cjk && cjkInstalled}
            disabled={!cjkInstalled}
            onChange={(e) => set('cjk', e.target.checked)}
          />
          Chinese
        </label>
        <label title="Math (LaTeX) arrives in stage S9">
          <input type="checkbox" checked={false} disabled />
          Math
        </label>
        <label>
          <input
            type="checkbox"
            checked={options.furniture}
            onChange={(e) => set('furniture', e.target.checked)}
          />
          Headers/footers
        </label>
      </div>
      {running ? (
        <button onClick={onCancel}>Cancel</button>
      ) : (
        <button
          className="primary"
          disabled={runBlocked !== null}
          title={runBlocked ?? 'Run OCR on every page (on this device)'}
          onClick={onRun}
        >
          Run
        </button>
      )}
      <div className="spacer" />
      <button className={offlineReady ? 'badge ok' : 'badge'} onClick={onOpenPanel}>
        {offlineReady ? '● Offline-ready' : '○ Not offline-ready'}
      </button>
      <a className="link" href="#/about">
        About
      </a>
    </header>
  );
}
