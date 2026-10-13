export function StatusBar({
  shellReady,
  modelsReady,
}: {
  shellReady: boolean;
  modelsReady: boolean;
}) {
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  const cores = navigator.hardwareConcurrency || 1;
  return (
    <footer className="statusbar">
      <span data-testid="isolation">
        {isolated
          ? 'cross-origin isolated (WASM threads available)'
          : 'not isolated (single-threaded WASM)'}
      </span>
      <span>{cores} logical cores</span>
      <span data-testid="shell">
        {shellReady ? 'app shell cached' : 'app shell not cached yet'}
      </span>
      <span>{modelsReady ? 'models cached' : 'models not downloaded'}</span>
      <span className="spacer" />
      <span>v{__APP_VERSION__}</span>
    </footer>
  );
}
