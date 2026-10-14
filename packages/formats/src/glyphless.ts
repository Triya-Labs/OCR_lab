// A "glyph-less" TrueType font for an invisible text layer: one empty glyph
// per character the text uses (all 500/1000 em wide, ascent 800, descent 200),
// so it is a few bytes per character and covers every script. Glyph shapes
// never matter for text drawn in render mode 3 (invisible); what matters is
// the character map. PDFium loads it as a CID font (FPDFText_LoadFont with
// cid=true): CID = glyph index, and it writes the ToUnicode map from this cmap,
// which is what text extraction, search and copy read.

/** Advance width of every glyph, in font units (1000 per em). */
export const GLYPH_ADVANCE = 500;
export const UNITS_PER_EM = 1000;
export const ASCENT = 800;
export const DESCENT = -200;

class Writer {
  private b: number[] = [];
  u8(v: number) {
    this.b.push(v & 0xff);
    return this;
  }
  u16(v: number) {
    return this.u8(v >> 8).u8(v);
  }
  i16(v: number) {
    return this.u16(v < 0 ? v + 0x10000 : v);
  }
  u32(v: number) {
    return this.u16(Math.floor(v / 0x10000) & 0xffff).u16(v & 0xffff);
  }
  bytes(a: ArrayLike<number>) {
    for (let i = 0; i < a.length; i++) this.b.push(a[i]!);
    return this;
  }
  pad4() {
    while (this.b.length % 4) this.b.push(0);
    return this;
  }
  get length() {
    return this.b.length;
  }
  done(): Uint8Array {
    return Uint8Array.from(this.b);
  }
}

function checksum(t: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < t.length; i += 4)
    sum =
      (sum +
        (((t[i]! << 24) | ((t[i + 1] ?? 0) << 16) | ((t[i + 2] ?? 0) << 8) | (t[i + 3] ?? 0)) >>>
          0)) >>>
      0;
  return sum;
}

/** Runs of consecutive code points (their glyphs are consecutive too). */
function runs(cps: number[]): [start: number, end: number, glyph: number][] {
  const out: [number, number, number][] = [];
  cps.forEach((cp, i) => {
    const last = out[out.length - 1];
    if (last && cp === last[1] + 1) last[1] = cp;
    else out.push([cp, cp, i + 1]);
  });
  return out;
}

function cmap(cps: number[]): Uint8Array {
  const all = runs(cps);
  // Format 4 (BMP): one segment per run, idDelta maps it onto its glyphs, plus the 0xFFFF end.
  const bmp = runs(cps.filter((c) => c < 0xffff));
  const segs = [...bmp, [0xffff, 0xffff, 1] as [number, number, number]];
  const n = segs.length;
  const pow = 2 ** Math.floor(Math.log2(n));
  const f4 = new Writer()
    .u16(4)
    .u16(16 + 8 * n)
    .u16(0)
    .u16(2 * n)
    .u16(2 * pow)
    .u16(Math.log2(pow))
    .u16(2 * n - 2 * pow);
  for (const [, end] of segs) f4.u16(end);
  f4.u16(0);
  for (const [start] of segs) f4.u16(start);
  segs.forEach(([start, , glyph], i) => f4.u16(i === n - 1 ? 1 : (glyph - start) & 0xffff));
  for (let i = 0; i < n; i++) f4.u16(0);
  // Format 12 (all planes): one group per run.
  const f12 = new Writer()
    .u16(12)
    .u16(0)
    .u32(16 + 12 * all.length)
    .u32(0)
    .u32(all.length);
  for (const [start, end, glyph] of all) f12.u32(start).u32(end).u32(glyph);
  const a = f4.done();
  const b = f12.done();
  return new Writer()
    .u16(0)
    .u16(2)
    .u16(3)
    .u16(1)
    .u32(4 + 16)
    .u16(3)
    .u16(10)
    .u32(4 + 16 + a.length)
    .bytes(a)
    .bytes(b)
    .done();
}

function nameTable(family: string): Uint8Array {
  const records: [number, string][] = [
    [1, family],
    [2, 'Regular'],
    [4, family],
    [6, family],
  ];
  const strings = records.map(([, s]) => {
    const w = new Writer();
    for (const ch of s) w.u16(ch.charCodeAt(0));
    return w.done();
  });
  const w = new Writer()
    .u16(0)
    .u16(records.length)
    .u16(6 + 12 * records.length);
  let off = 0;
  records.forEach(([id], i) => {
    w.u16(3).u16(1).u16(0x409).u16(id).u16(strings[i]!.length).u16(off);
    off += strings[i]!.length;
  });
  for (const s of strings) w.bytes(s);
  return w.done();
}

/**
 * The font for these characters (each code point once; U+0020 is always
 * there). PostScript name `family` (ASCII).
 */
export function glyphlessFont(text: Iterable<string>, family = 'OcrLabGlyphless'): Uint8Array {
  const set = new Set<number>([0x20]);
  for (const s of text) for (const ch of s) set.add(ch.codePointAt(0)!);
  const cps = [...set]
    .filter((c) => c > 0 && (c < 0xd800 || c > 0xdfff) && c <= 0x10ffff)
    .sort((a, b) => a - b);
  const numGlyphs = cps.length + 1; // glyph 0: .notdef
  if (numGlyphs > 0xffff) throw new Error(`too many distinct characters (${cps.length})`);
  const tables: Record<string, Uint8Array> = {
    'OS/2': new Writer()
      .u16(4)
      .i16(GLYPH_ADVANCE)
      .u16(400)
      .u16(5)
      .u16(0) // fsType: installable embedding
      .i16(650)
      .i16(600)
      .i16(0)
      .i16(75)
      .i16(650)
      .i16(600)
      .i16(0)
      .i16(350)
      .i16(50)
      .i16(250)
      .i16(0)
      .bytes(new Array(10).fill(0))
      .u32(0)
      .u32(0)
      .u32(0)
      .u32(0)
      .bytes([79, 67, 82, 76]) // vendor "OCRL"
      .u16(0x40) // fsSelection: REGULAR
      .u16(Math.min(cps[0]!, 0xffff))
      .u16(Math.min(cps[cps.length - 1]!, 0xffff))
      .i16(ASCENT)
      .i16(DESCENT)
      .i16(0)
      .u16(ASCENT)
      .u16(-DESCENT)
      .u32(1)
      .u32(0)
      .i16(500)
      .i16(700)
      .u16(0)
      .u16(0x20)
      .u16(1)
      .done(),
    cmap: cmap(cps),
    glyf: new Uint8Array(4), // every glyph is empty (zero length in loca)
    head: new Writer()
      .u32(0x00010000)
      .u32(0x00010000)
      .u32(0) // checkSumAdjustment, set below
      .u32(0x5f0f3cf5)
      .u16(0x000b)
      .u16(UNITS_PER_EM)
      .u32(0)
      .u32(0)
      .u32(0)
      .u32(0)
      .i16(0)
      .i16(DESCENT)
      .i16(GLYPH_ADVANCE)
      .i16(ASCENT)
      .u16(0)
      .u16(8)
      .i16(2)
      .i16(0) // short loca
      .i16(0)
      .done(),
    hhea: new Writer()
      .u32(0x00010000)
      .i16(ASCENT)
      .i16(DESCENT)
      .i16(0)
      .u16(GLYPH_ADVANCE)
      .i16(0)
      .i16(0)
      .i16(0)
      .i16(1)
      .i16(0)
      .i16(0)
      .bytes(new Array(8).fill(0))
      .i16(0)
      .u16(1) // one advance for every glyph
      .done(),
    hmtx: new Writer()
      .u16(GLYPH_ADVANCE)
      .i16(0)
      .bytes(new Array(2 * (numGlyphs - 1)).fill(0))
      .done(),
    loca: new Uint8Array(2 * (numGlyphs + 1)),
    maxp: new Writer()
      .u32(0x00010000)
      .u16(numGlyphs)
      .bytes(new Array(8).fill(0)) // points, contours, composite points and contours
      .u16(2) // maxZones
      .bytes(new Array(16).fill(0))
      .done(),
    name: nameTable(family),
    post: new Writer()
      .u32(0x00030000)
      .u32(0)
      .i16(-100)
      .i16(50)
      .u32(1) // fixed pitch
      .u32(0)
      .u32(0)
      .u32(0)
      .u32(0)
      .done(),
  };
  const tags = Object.keys(tables).sort();
  const n = tags.length;
  const pow = 2 ** Math.floor(Math.log2(n));
  const font = new Writer()
    .u32(0x00010000)
    .u16(n)
    .u16(16 * pow)
    .u16(Math.log2(pow))
    .u16(16 * n - 16 * pow);
  let offset = 12 + 16 * n;
  const offsets: number[] = [];
  for (const tag of tags) {
    const t = tables[tag]!;
    font
      .bytes([...tag].map((c) => c.charCodeAt(0)))
      .u32(checksum(t))
      .u32(offset)
      .u32(t.length);
    offsets.push(offset);
    offset += Math.ceil(t.length / 4) * 4;
  }
  for (const tag of tags) font.bytes(tables[tag]!).pad4();
  const out = font.done();
  const adj = (0xb1b0afba - checksum(out)) >>> 0;
  const head = offsets[tags.indexOf('head')]! + 8;
  out[head] = adj >>> 24;
  out[head + 1] = (adj >>> 16) & 0xff;
  out[head + 2] = (adj >>> 8) & 0xff;
  out[head + 3] = adj & 0xff;
  return out;
}
