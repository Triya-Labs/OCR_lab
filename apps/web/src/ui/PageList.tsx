import type { DocState } from '../hooks/useDocument';
import { PageCanvas } from './PageCanvas';

const THUMB_W = 132;
const MAX_THUMBS = 200;

/** A page's state in the current run: queued, a stage name, done or error; absent when not in it. */
export type PageStates = Record<number, string>;

const MARK: Record<string, string> = { done: '✓', error: '!', queued: '…' };

export function PageList({
  doc,
  docKey,
  page,
  onPage,
  states,
}: {
  doc: DocState;
  docKey: string;
  page: number;
  onPage: (i: number) => void;
  states: PageStates;
}) {
  return (
    <aside className="pages" aria-label="Pages">
      <h2>Pages{doc.status === 'open' ? ` (${doc.pageCount})` : ''}</h2>
      {doc.status !== 'open' ? (
        <p className="muted">No document</p>
      ) : (
        <ol className="thumbs">
          {doc.sizes.slice(0, MAX_THUMBS).map(([w, h], i) => (
            <li key={i}>
              <button
                className={i === page ? 'thumb active' : 'thumb'}
                onClick={() => onPage(i)}
                aria-label={`Show page ${i + 1}`}
              >
                <PageCanvas
                  index={i}
                  scale={(THUMB_W * devicePixelRatio) / w}
                  docKey={docKey}
                  label={`Page ${i + 1} thumbnail`}
                  lazy
                  // Sized before it is drawn, so only the thumbnails in view render.
                  style={{ width: THUMB_W, maxWidth: '100%', aspectRatio: `${w} / ${h}` }}
                />
                <span>
                  {i + 1}
                  {states[i] && (
                    <em
                      className={`page-state ${states[i]}`}
                      data-testid={`thumb-state-${i}`}
                      data-page-state={states[i]}
                      title={states[i]}
                    >
                      {MARK[states[i]!] ?? '⟳'}
                    </em>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
