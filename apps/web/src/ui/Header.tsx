import { HOME_URL } from '../report';
import { GearIcon, HomeIcon, InfoIcon, OfflineIcon } from './icons';
import { ReportLink } from './ReportLink';

export function Header({
  offlineReady,
  onSettings,
}: {
  offlineReady: boolean;
  onSettings: () => void;
}) {
  return (
    <header className="header">
      <a className="home-link" href={HOME_URL} title="Open Engineering Tools: more free tools">
        <HomeIcon />
        <span className="hide-narrow">Open Engineering Tools</span>
      </a>
      <span className="header-sep" aria-hidden="true" />
      <a className="brand" href="#/" aria-label="OCR Lab home">
        <img src="/icons/icon-192.png" alt="" width={26} height={26} />
        <span>OCR Lab</span>
      </a>
      <span className="spacer" />
      {offlineReady && (
        <span
          className="pill ok hide-narrow"
          data-testid="offline-ready"
          title="The app and its engine are saved in this browser: it works without internet"
        >
          <OfflineIcon size={16} /> Works offline
        </span>
      )}
      <ReportLink className="header-btn" title="">
        <span className="hide-narrow">Report a problem</span>
      </ReportLink>
      <a className="header-btn" href="#/about">
        <InfoIcon />
        <span className="hide-narrow">About</span>
      </a>
      <button className="header-btn" onClick={onSettings} aria-label="Settings">
        <GearIcon />
        <span className="hide-narrow">Settings</span>
      </button>
    </header>
  );
}
