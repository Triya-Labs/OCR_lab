import { useCallback, useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { PACKS, packBytes } from '@ocr-lab/packs';
import { usePacks } from './hooks/usePacks';
import { useLaunchFiles } from './hooks/useLaunchFiles';
import { useEngine } from './hooks/useEngine';
import { useDocument } from './hooks/useDocument';
import { TopBar, type EngineOptions, DEFAULT_OPTIONS } from './ui/TopBar';
import { OfflinePanel } from './ui/OfflinePanel';
import { DocumentPane } from './ui/DocumentPane';
import { PageList } from './ui/PageList';
import { ResultsPane } from './ui/ResultsPane';
import { StatusBar } from './ui/StatusBar';
import { About } from './ui/About';
import { formatBytes } from './format';

function useHashRoute(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash.replace(/^#/, '') || '/';
}

const REQUIRED = PACKS.filter((p) => !p.optional);
const RUNTIME = PACKS.filter((p) => p.origin === 'static');

export function App() {
  const route = useHashRoute();
  const packs = usePacks();
  const sw = useRegisterSW({ immediate: true });
  const [needRefresh] = sw.needRefresh;
  const [file, setFile] = useState<File | null>(null);
  const [page, setPage] = useState(0);
  const [options, setOptions] = useState<EngineOptions>(DEFAULT_OPTIONS);
  const [panelOpen, setPanelOpen] = useState(false);
  const onFile = useCallback((f: File) => {
    setFile(f);
    setPage(0);
  }, []);
  useLaunchFiles(onFile);

  const complete = (id: string) => packs.status[id]?.complete ?? false;
  const runtimeInstalled = RUNTIME.every((p) => complete(p.id));
  const requiredInstalled = REQUIRED.every((p) => complete(p.id));
  const engine = useEngine(runtimeInstalled);
  const doc = useDocument(file, engine.status === 'ready');
  const shellReady = typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;
  const missingBytes = REQUIRED.filter((p) => !complete(p.id)).reduce(
    (s, p) => s + packBytes(p),
    0,
  );

  if (route === '/about') return <About />;

  return (
    <div className="app">
      <TopBar
        file={file}
        onFile={onFile}
        options={options}
        onOptions={setOptions}
        cjkInstalled={complete('indra-cjk@v3.1')}
        offlineReady={shellReady && requiredInstalled}
        onOpenPanel={() => setPanelOpen(true)}
      />
      {needRefresh && (
        <div className="banner" role="status">
          A new version of OCR Lab is ready.
          <button onClick={() => void sw.updateServiceWorker(true)}>Reload</button>
        </div>
      )}
      {!requiredInstalled && (
        <div className="banner info" role="status">
          Download the engine and models once (about {formatBytes(missingBytes)}) to view and OCR
          PDFs offline. Your PDFs never leave this device.
          <button onClick={() => setPanelOpen(true)}>Make available offline</button>
        </div>
      )}
      <main className="workspace">
        <PageList
          doc={doc}
          docKey={file ? file.name + file.size : ''}
          page={page}
          onPage={setPage}
        />
        <DocumentPane file={file} onFile={onFile} doc={doc} engine={engine} page={page} />
        <ResultsPane />
      </main>
      <StatusBar
        shellReady={shellReady}
        modelsReady={requiredInstalled}
        engine={engine}
        doc={doc}
      />
      {panelOpen && (
        <OfflinePanel packs={packs} engine={engine} onClose={() => setPanelOpen(false)} />
      )}
    </div>
  );
}
