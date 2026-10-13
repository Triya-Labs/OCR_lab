import { useCallback, useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { PACKS } from '@ocr-lab/packs';
import { usePacks } from './hooks/usePacks';
import { useLaunchFiles } from './hooks/useLaunchFiles';
import { TopBar, type EngineOptions, DEFAULT_OPTIONS } from './ui/TopBar';
import { OfflinePanel } from './ui/OfflinePanel';
import { DocumentPane } from './ui/DocumentPane';
import { ResultsPane } from './ui/ResultsPane';
import { StatusBar } from './ui/StatusBar';
import { About } from './ui/About';

function useHashRoute(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash.replace(/^#/, '') || '/';
}

export function App() {
  const route = useHashRoute();
  const packs = usePacks();
  const sw = useRegisterSW({ immediate: true });
  const [needRefresh] = sw.needRefresh;
  const [file, setFile] = useState<File | null>(null);
  const [options, setOptions] = useState<EngineOptions>(DEFAULT_OPTIONS);
  const [panelOpen, setPanelOpen] = useState(false);
  const onFile = useCallback((f: File) => setFile(f), []);
  useLaunchFiles(onFile);

  const core = PACKS.find((p) => !p.optional)!;
  const modelsReady = packs.status[core.id]?.complete ?? false;
  const shellReady = typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;

  if (route === '/about') return <About />;

  return (
    <div className="app">
      <TopBar
        file={file}
        onFile={onFile}
        options={options}
        onOptions={setOptions}
        cjkInstalled={packs.status['indra-cjk@v3.1']?.complete ?? false}
        offlineReady={shellReady && modelsReady}
        onOpenPanel={() => setPanelOpen(true)}
      />
      {needRefresh && (
        <div className="banner" role="status">
          A new version of OCR Lab is ready.
          <button onClick={() => void sw.updateServiceWorker(true)}>Reload</button>
        </div>
      )}
      {!modelsReady && (
        <div className="banner info" role="status">
          Download the models once (about{' '}
          {Math.round(core.files.reduce((s, f) => s + f.bytes, 0) / 1e6)} MB) to OCR offline. Your
          PDFs never leave this device.
          <button onClick={() => setPanelOpen(true)}>Make available offline</button>
        </div>
      )}
      <main className="workspace">
        <aside className="pages" aria-label="Pages">
          <h2>Pages</h2>
          <p className="muted">
            {file ? 'Thumbnails arrive with the PDF engine (stage S3).' : 'No document'}
          </p>
        </aside>
        <DocumentPane file={file} onFile={onFile} />
        <ResultsPane />
      </main>
      <StatusBar shellReady={shellReady} modelsReady={modelsReady} />
      {panelOpen && <OfflinePanel packs={packs} onClose={() => setPanelOpen(false)} />}
    </div>
  );
}
