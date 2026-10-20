import { useEffect, useRef, useState } from 'react';
import type { PageResult } from '@ocr-lab/engine-api';
import { getViewer } from '../runtime/viewer';
import type { Overlays } from '../settings';
import { LOW_CONF, blockColor } from './blocks';

/** Largest canvas the viewer draws (pixels): deep zoom on a big page stays in memory. */
const MAX_CANVAS_PIXELS = 24e6;

interface Props {
  index: number;
  docKey: string;
  /** Page size in points, as rendered (/Rotate applied). */
  sizePt: [number, number];
  /** Width the page is drawn at, in CSS pixels. */
  cssWidth: number;
  result: PageResult | null;
  overlays: Overlays;
  selected: number | null;
  onSelect: (block: number | null) => void;
}

/**
 * One page with the OCR overlays. Indra reports boxes on the page as it read it:
 * turned upright (`rotation` degrees clockwise) and at `renderScale` pixels per
 * point, so the page is drawn turned the same way and the overlay is an SVG in
 * those pixel units. A vertical page (columns of Chinese or Japanese) has
 * rotation 0 and its boxes on the page as it is: each line box is a column.
 * Picture blocks (figure regions, no text) are drawn dashed.
 */
export function PageView({
  index,
  docKey,
  sizePt,
  cssWidth,
  result,
  overlays,
  selected,
  onSelect,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [ms, setMs] = useState<number | null>(null);
  const r = result && result.source !== 'error' ? result : null;
  const turn = ((((r?.rotation ?? 0) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const odd = turn % 180 !== 0;
  // The page as Indra read it, in points.
  const [wPt, hPt] = odd ? [sizePt[1], sizePt[0]] : sizePt;
  const want = (cssWidth * devicePixelRatio) / wPt;
  const scale = Math.min(want, Math.sqrt(MAX_CANVAS_PIXELS / (wPt * hPt)));

  useEffect(() => {
    let alive = true;
    void (async () => {
      const p = await getViewer().render(index, scale);
      const c = canvas.current;
      if (!alive || !c) return;
      const img = new ImageData(
        new Uint8ClampedArray(p.rgba.buffer as ArrayBuffer),
        p.width,
        p.height,
      );
      if (!turn) {
        c.width = p.width;
        c.height = p.height;
        c.getContext('2d')!.putImageData(img, 0, 0);
      } else {
        const bmp = await createImageBitmap(img);
        if (!alive) return bmp.close();
        c.width = odd ? p.height : p.width;
        c.height = odd ? p.width : p.height;
        const ctx = c.getContext('2d')!;
        ctx.translate(c.width / 2, c.height / 2);
        ctx.rotate((turn * Math.PI) / 180);
        ctx.drawImage(bmp, -p.width / 2, -p.height / 2);
        bmp.close();
      }
      setMs(p.ms);
    })().catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [index, scale, docKey, turn, odd]);

  // A block chosen in the output: bring it into view.
  useEffect(() => {
    if (selected === null) return;
    svg.current
      ?.querySelector(`[data-block="${selected}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, r]);

  const s = r?.size.renderScale ?? 1;
  const W = wPt * s;
  const H = hPt * s;
  const u = Math.max(1, W / 640); // page pixels per screen pixel, about (label sizes)
  const centres = r
    ? r.lines.map((l) => [(l.box[0]! + l.box[2]!) / 2, (l.box[1]! + l.box[3]!) / 2])
    : [];

  return (
    <div className="page-view" style={{ width: cssWidth }}>
      <canvas
        ref={canvas}
        className="page-canvas"
        aria-label={`Page ${index + 1}`}
        data-render-ms={ms ?? undefined}
        data-rotation={turn}
        data-vertical={r?.vertical ? 'true' : undefined}
        style={{ width: cssWidth, aspectRatio: `${wPt} / ${hPt}` }}
      />
      {r && (
        <svg
          ref={svg}
          className="page-overlay"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          data-testid="page-overlay"
          onClick={() => onSelect(null)}
        >
          {overlays.blocks &&
            r.blocks.map((b, k) => {
              const [x0, y0, x1, y1] = b.bbox as [number, number, number, number];
              const col = blockColor(b.label);
              return (
                <g
                  key={`b${k}`}
                  className={
                    'ov-block' +
                    (b.label === 'Picture' ? ' picture' : '') +
                    (k === selected ? ' on' : '')
                  }
                  data-block={k}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(k === selected ? null : k);
                  }}
                >
                  <title>{b.text ? `${b.label}: ${b.text.slice(0, 200)}` : b.label}</title>
                  <rect
                    x={x0 - 3}
                    y={y0 - 3}
                    width={x1 - x0 + 6}
                    height={y1 - y0 + 6}
                    stroke={col}
                    strokeWidth={1.5 * u}
                    fill={col}
                  />
                  {overlays.labels && (
                    <text
                      x={x0 - 2}
                      y={Math.max(11 * u, y0 - 5 * u)}
                      fill={col}
                      fontSize={11 * u}
                      strokeWidth={3 * u}
                    >
                      {b.label}
                    </text>
                  )}
                </g>
              );
            })}
          {(overlays.lines || overlays.lowConf) &&
            r.lines.map((l, k) => {
              const low = l.conf < LOW_CONF;
              if (!overlays.lines && !low) return null;
              const [x0, y0, x1, y1] = l.box as [number, number, number, number];
              return (
                <rect
                  key={`l${k}`}
                  className={low && overlays.lowConf ? 'ov-line low' : 'ov-line'}
                  data-line={k}
                  x={x0}
                  y={y0}
                  width={x1 - x0}
                  height={y1 - y0}
                  strokeWidth={u}
                >
                  <title>{`${l.text} (${l.conf.toFixed(2)})`}</title>
                </rect>
              );
            })}
          {overlays.order && centres.length > 1 && (
            <g className="ov-order">
              <path
                d={'M' + centres.map((c) => c.join(',')).join(' L')}
                strokeWidth={1.5 * u}
                fill="none"
              />
              {centres.map((c, k) => (
                <g key={k}>
                  <circle cx={c[0]} cy={c[1]} r={7 * u} />
                  <text x={c[0]} y={c[1]} fontSize={8 * u}>
                    {k + 1}
                  </text>
                </g>
              ))}
            </g>
          )}
        </svg>
      )}
    </div>
  );
}
