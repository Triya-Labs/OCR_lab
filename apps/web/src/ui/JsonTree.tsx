// A collapsible, coloured JSON viewer. Children render only when opened, and
// long arrays a hundred items at a time, so large documents stay fast.

import { useState } from 'react';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const PAGE = 100;

function Primitive({ v }: { v: Json }) {
  if (v === null) return <span className="j-null">null</span>;
  if (typeof v === 'string') return <span className="j-str">{JSON.stringify(v)}</span>;
  if (typeof v === 'number') return <span className="j-num">{String(v)}</span>;
  return <span className="j-bool">{String(v)}</span>;
}

function Node({
  name,
  v,
  depth,
  open: openDepth,
  last,
}: {
  name: string | null;
  v: Json;
  depth: number;
  /** Levels open at first. */
  open: number;
  last: boolean;
}) {
  const [open, setOpen] = useState(depth < openDepth);
  const [shown, setShown] = useState(PAGE);
  const key = name !== null && (
    <>
      <span className="j-key">{JSON.stringify(name)}</span>:{' '}
    </>
  );
  const comma = last ? '' : ',';
  if (v === null || typeof v !== 'object')
    return (
      <div className="j-row">
        {key}
        <Primitive v={v} />
        {comma}
      </div>
    );
  const arr = Array.isArray(v);
  const entries: [string, Json][] = arr
    ? (v as Json[]).map((x, i) => [String(i), x])
    : Object.entries(v as Record<string, Json>);
  const [o, c] = arr ? ['[', ']'] : ['{', '}'];
  if (!entries.length)
    return (
      <div className="j-row">
        {key}
        {o + c}
        {comma}
      </div>
    );
  return (
    <div className="j-node">
      <div className="j-row">
        <button
          className="j-toggle"
          aria-expanded={open}
          aria-label={open ? 'Collapse' : 'Expand'}
          onClick={() => setOpen(!open)}
        >
          {open ? '▾' : '▸'}
        </button>
        {key}
        {o}
        {!open && (
          <>
            <button className="j-more" onClick={() => setOpen(true)}>
              {arr ? `${entries.length} items` : `${entries.length} keys`}
            </button>
            {c}
            {comma}
          </>
        )}
      </div>
      {open && (
        <>
          <div className="j-children">
            {entries.slice(0, shown).map(([k, x], i) => (
              <Node
                key={k}
                name={arr ? null : k}
                v={x}
                depth={depth + 1}
                open={openDepth}
                last={i === entries.length - 1}
              />
            ))}
            {entries.length > shown && (
              <button className="j-more" onClick={() => setShown(shown + PAGE)}>
                Show {Math.min(PAGE, entries.length - shown)} more of {entries.length - shown}
              </button>
            )}
          </div>
          <div className="j-row">
            {c}
            {comma}
          </div>
        </>
      )}
    </div>
  );
}

/** `value`: any JSON-serialisable value. `open`: levels expanded at first. */
export function JsonTree({ value, open = 2 }: { value: unknown; open?: number }) {
  return (
    <div className="json-tree">
      <Node name={null} v={value as Json} depth={0} open={open} last />
    </div>
  );
}
