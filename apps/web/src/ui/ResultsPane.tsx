import { useState } from 'react';

const TABS = ['Preview', 'Markdown', 'HTML', 'JSON', 'Chunks', 'Text', 'Lines', 'Timings'] as const;

export function ResultsPane() {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Preview');
  return (
    <section className="results" aria-label="Results">
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={t === tab}
            className={t === tab ? 'tab active' : 'tab'}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel">
        <p className="muted">Results for each page stream in here once the OCR engine runs.</p>
      </div>
    </section>
  );
}
