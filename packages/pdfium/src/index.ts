// A typed, leak-safe wrapper over PDFium WASM (@embedpdf/pdfium), shaped after
// the pypdfium2 calls indra-ocr makes (docs/indra-pwa/04-python-to-ts-port-map.md §3).
// Every handle has an explicit close(); closing a document closes its pages and
// text pages. Works in Web Workers and in Node (tests).

import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium';

/** FPDF_GetLastError codes, as names. */
export type PdfErrorCode = 'unknown' | 'file' | 'format' | 'password' | 'security' | 'page';
const ERROR_CODES: Record<number, PdfErrorCode> = {
  1: 'unknown',
  2: 'file',
  3: 'format',
  4: 'password',
  5: 'security',
  6: 'page',
};

export class PdfiumError extends Error {
  constructor(
    readonly code: PdfErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PdfiumError';
  }
}

/** FPDF_PAGEOBJ_* */
export const PageObjectType = { TEXT: 1, PATH: 2, IMAGE: 3, SHADING: 4, FORM: 5 } as const;
/** FPDF_TEXTRENDERMODE_INVISIBLE */
export const TEXT_RENDER_INVISIBLE = 3;

const FPDF_ANNOT = 0x01;
const FPDF_GRAYSCALE = 0x08;
const FPDFBitmap_Gray = 1;

export interface GrayImage {
  width: number;
  height: number;
  /** Row-major uint8, no padding (stride == width). */
  data: Uint8Array;
}

export interface PageObjectInfo {
  type: number;
  /** Nesting level: 0 for page objects, +1 inside each Form XObject. */
  level: number;
  /** Text render mode for text objects, -1 otherwise. */
  textRenderMode: number;
}

type Heap = { HEAPU8: Uint8Array; HEAPF64: Float64Array; HEAP32: Int32Array };

/** One PDFium instance (one per worker: PDFium is not thread-safe). */
export class Pdfium {
  private constructor(readonly m: WrappedPdfiumModule) {}

  /** Instantiate from the pdfium.wasm bytes (served as a runtime pack). */
  static async load(wasmBinary: ArrayBuffer | Uint8Array): Promise<Pdfium> {
    const bin =
      wasmBinary instanceof Uint8Array
        ? (wasmBinary.buffer.slice(
            wasmBinary.byteOffset,
            wasmBinary.byteOffset + wasmBinary.byteLength,
          ) as ArrayBuffer)
        : wasmBinary;
    const m = await init({ wasmBinary: bin });
    m.PDFiumExt_Init();
    return new Pdfium(m);
  }

  /** The WASM heap views (re-read on every access: they are replaced when memory grows). */
  heap(): Heap {
    return this.m.pdfium as unknown as Heap;
  }

  malloc(n: number): number {
    const p = this.m.pdfium.wasmExports.malloc(n);
    if (!p) throw new PdfiumError('unknown', `out of WASM memory (${n} bytes)`);
    return p;
  }

  free(p: number): void {
    this.m.pdfium.wasmExports.free(p);
  }

  /**
   * Open a PDF from memory. The bytes are copied into the WASM heap and kept
   * there until the document is closed (PDFium reads them lazily).
   */
  open(bytes: Uint8Array, password?: string | null): PdfDocument {
    const ptr = this.malloc(Math.max(1, bytes.length));
    this.heap().HEAPU8.set(bytes, ptr);
    const doc = this.m.FPDF_LoadMemDocument(ptr, bytes.length, password ?? '');
    if (!doc) {
      const code = ERROR_CODES[this.m.FPDF_GetLastError()] ?? 'unknown';
      this.free(ptr);
      throw new PdfiumError(
        code,
        code === 'password'
          ? 'password-protected PDF (wrong or missing password)'
          : `cannot open the PDF (${code} error)`,
      );
    }
    return new PdfDocument(this, doc, ptr);
  }

  /**
   * A new PDF made of pages of open documents, in the given order
   * (FPDF_ImportPages, then FPDF_SaveAsCopy into memory).
   */
  merge(pages: { doc: PdfDocument; index: number }[]): Uint8Array {
    const m = this.m;
    const dest = m.FPDF_CreateNewDocument();
    if (!dest) throw new PdfiumError('unknown', 'cannot create a document');
    try {
      pages.forEach(({ doc, index }, at) => {
        if (!m.FPDF_ImportPages(dest, doc.handle, String(index + 1), at))
          throw new PdfiumError('page', `cannot import page ${index}`);
      });
      return this.save(dest);
    } finally {
      m.FPDF_CloseDocument(dest);
    }
  }

  /** A document handle saved into memory (FPDF_SaveAsCopy through a file writer). */
  save(doc: number): Uint8Array {
    const m = this.m;
    const writer = m.PDFiumExt_OpenFileWriter();
    try {
      if (!m.PDFiumExt_SaveAsCopy(doc, writer)) throw new PdfiumError('unknown', 'cannot save');
      const n = m.PDFiumExt_GetFileWriterSize(writer);
      const ptr = this.malloc(Math.max(1, n));
      try {
        m.PDFiumExt_GetFileWriterData(writer, ptr, n);
        return this.heap().HEAPU8.slice(ptr, ptr + n);
      } finally {
        this.free(ptr);
      }
    } finally {
      m.PDFiumExt_CloseFileWriter(writer);
    }
  }

  /** A NUL-terminated UTF-16LE copy of `s` in the heap (FPDF_WIDESTRING); free it after use. */
  wideString(s: string): number {
    const ptr = this.malloc(2 * s.length + 2);
    const h = this.heap().HEAPU8;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h[ptr + 2 * i] = c & 0xff;
      h[ptr + 2 * i + 1] = c >> 8;
    }
    h[ptr + 2 * s.length] = 0;
    h[ptr + 2 * s.length + 1] = 0;
    return ptr;
  }
}

/** A font loaded into a document for new text objects (FPDFText_LoadFont). */
export class PdfFont {
  private closed = false;

  constructor(
    readonly doc: PdfDocument,
    readonly handle: number,
    private dataPtr: number,
  ) {}

  close(): void {
    if (this.closed) return;
    this.doc.pdfium.m.FPDFFont_Close(this.handle);
    this.doc.pdfium.free(this.dataPtr);
    this.closed = true;
  }
}

/** FPDF_FONT_TRUETYPE */
export const FONT_TRUETYPE = 2;

export class PdfDocument {
  private pages = new Set<PdfPage>();
  private closed = false;

  constructor(
    readonly pdfium: Pdfium,
    readonly handle: number,
    private dataPtr: number,
  ) {}

  get pageCount(): number {
    this.check();
    return this.pdfium.m.FPDF_GetPageCount(this.handle);
  }

  page(index: number): PdfPage {
    this.check();
    if (index < 0 || index >= this.pageCount) throw new PdfiumError('page', `no page ${index}`);
    const h = this.pdfium.m.FPDF_LoadPage(this.handle, index);
    if (!h)
      throw new PdfiumError(
        ERROR_CODES[this.pdfium.m.FPDF_GetLastError()] ?? 'page',
        `cannot load page ${index}`,
      );
    const p = new PdfPage(this, h, index, () => this.pages.delete(p));
    this.pages.add(p);
    return p;
  }

  get openPages(): number {
    return this.pages.size;
  }

  /**
   * Load a TrueType font for new text (as a CID font when `cid`: Identity-H,
   * CID = glyph index, a ToUnicode map from the font's cmap). Close it after use.
   */
  loadFont(data: Uint8Array, cid = true): PdfFont {
    this.check();
    const pdf = this.pdfium;
    const ptr = pdf.malloc(Math.max(1, data.length));
    pdf.heap().HEAPU8.set(data, ptr);
    const h = pdf.m.FPDFText_LoadFont(this.handle, ptr, data.length, FONT_TRUETYPE, cid);
    if (!h) {
      pdf.free(ptr);
      throw new PdfiumError('unknown', 'cannot load the font');
    }
    return new PdfFont(this, h, ptr);
  }

  /** The document as it is now (edits included), saved into memory. */
  save(): Uint8Array {
    this.check();
    return this.pdfium.save(this.handle);
  }

  close(): void {
    if (this.closed) return;
    for (const p of [...this.pages]) p.close();
    this.pdfium.m.FPDF_CloseDocument(this.handle);
    this.pdfium.free(this.dataPtr);
    this.closed = true;
  }

  private check(): void {
    if (this.closed) throw new PdfiumError('unknown', 'document is closed');
  }
}

export class PdfPage {
  private textPages = new Set<PdfTextPage>();
  private closed = false;

  constructor(
    readonly doc: PdfDocument,
    readonly handle: number,
    readonly index: number,
    private onClose: () => void,
  ) {}

  private get m(): WrappedPdfiumModule {
    return this.doc.pdfium.m;
  }

  /** Width and height in points, as rendered (/Rotate applied): pypdfium2 get_size(). */
  size(): [number, number] {
    this.check();
    return [this.m.FPDF_GetPageWidthF(this.handle), this.m.FPDF_GetPageHeightF(this.handle)];
  }

  /** Clockwise /Rotate in degrees (0, 90, 180, 270). */
  rotation(): number {
    this.check();
    const r = this.m.FPDFPage_GetRotation(this.handle);
    if (r < 0) throw new PdfiumError('page', 'cannot read page rotation');
    return r * 90;
  }

  /**
   * Set the clockwise /Rotate (0, 90, 180 or 270 degrees), like pypdfium2
   * `set_rotation`: FPDFPage_SetRotation, in memory only (the bytes the
   * document was opened from are not changed). Sizes, text pages loaded after
   * it, page-to-device maps and renders follow the new rotation.
   */
  setRotation(degrees: number): void {
    this.check();
    if (![0, 90, 180, 270].includes(degrees))
      throw new PdfiumError('page', `rotation must be 0, 90, 180 or 270, not ${degrees}`);
    this.m.FPDFPage_SetRotation(this.handle, degrees / 90);
  }

  /**
   * Grayscale render at `scale` pixels per point, like pypdfium2
   * `page.render(scale=scale, grayscale=True)` as indra-ocr calls it: bitmap of
   * ceil(w*scale) x ceil(h*scale), white fill, FPDF_ANNOT | FPDF_GRAYSCALE, and no
   * form environment (AcroForm widgets are not drawn).
   */
  renderGray(scale: number): GrayImage {
    this.check();
    const [W, H] = this.size();
    const width = Math.ceil(W * scale);
    const height = Math.ceil(H * scale);
    if (width < 1 || height < 1) throw new PdfiumError('page', 'empty page');
    const m = this.m;
    const bmp = m.FPDFBitmap_CreateEx(width, height, FPDFBitmap_Gray, 0, 0);
    if (!bmp) throw new PdfiumError('unknown', `cannot allocate a ${width}x${height} bitmap`);
    try {
      m.FPDFBitmap_FillRect(bmp, 0, 0, width, height, 0xffffffff);
      m.FPDF_RenderPageBitmap(
        bmp,
        this.handle,
        0,
        0,
        width,
        height,
        0,
        FPDF_ANNOT | FPDF_GRAYSCALE,
      );
      const stride = m.FPDFBitmap_GetStride(bmp);
      const ptr = m.FPDFBitmap_GetBuffer(bmp);
      const heap = this.doc.pdfium.heap().HEAPU8;
      const data = new Uint8Array(width * height);
      if (stride === width) data.set(heap.subarray(ptr, ptr + width * height));
      else
        for (let y = 0; y < height; y++)
          data.set(heap.subarray(ptr + y * stride, ptr + y * stride + width), y * width);
      return { width, height, data };
    } finally {
      m.FPDFBitmap_Destroy(bmp);
    }
  }

  /**
   * FPDF_PageToDevice: page point (x, y) to device pixels for a page drawn at
   * (startX, startY) with size (sizeX, sizeY) and `rotate` quarter turns.
   */
  pageToDevice(
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    x: number,
    y: number,
  ): [number, number] {
    this.check();
    const pdf = this.doc.pdfium;
    const out = pdf.malloc(8);
    try {
      const ok = this.m.FPDF_PageToDevice(
        this.handle,
        startX,
        startY,
        sizeX,
        sizeY,
        rotate,
        x,
        y,
        out,
        out + 4,
      );
      if (!ok) throw new PdfiumError('unknown', 'FPDF_PageToDevice failed');
      const h32 = pdf.heap().HEAP32;
      return [h32[out >> 2]!, h32[(out >> 2) + 1]!];
    } finally {
      pdf.free(out);
    }
  }

  /**
   * The affine map from device pixels of a page drawn at (0, 0) with size
   * (sizeX, sizeY), unrotated, to page user space (FPDF_DeviceToPage at three
   * corners): [a, b, c, d, e, f] with page = (a*x + c*y + e, b*x + d*y + f).
   */
  deviceToPageMatrix(
    sizeX: number,
    sizeY: number,
  ): [number, number, number, number, number, number] {
    this.check();
    const pdf = this.doc.pdfium;
    const out = pdf.malloc(16);
    try {
      const at = (x: number, y: number): [number, number] => {
        if (!this.m.FPDF_DeviceToPage(this.handle, 0, 0, sizeX, sizeY, 0, x, y, out, out + 8))
          throw new PdfiumError('unknown', 'FPDF_DeviceToPage failed');
        const f = pdf.heap().HEAPF64;
        return [f[out >> 3]!, f[(out >> 3) + 1]!];
      };
      const [e, f] = at(0, 0);
      const [x1, y1] = at(sizeX, 0);
      const [x2, y2] = at(0, sizeY);
      return [(x1 - e) / sizeX, (y1 - f) / sizeX, (x2 - e) / sizeY, (y2 - f) / sizeY, e, f];
    } finally {
      pdf.free(out);
    }
  }

  /**
   * Add a text object: `text` in `font` at `fontSize`, placed by `matrix`
   * ([a, b, c, d, e, f], text space to page space) and drawn in `renderMode`
   * (TEXT_RENDER_INVISIBLE for a searchable layer). Call generateContent() after
   * the last one.
   */
  addText(
    font: PdfFont,
    text: string,
    matrix: [number, number, number, number, number, number],
    renderMode = TEXT_RENDER_INVISIBLE,
    fontSize = 1,
  ): void {
    this.check();
    const m = this.m;
    const pdf = this.doc.pdfium;
    const obj = m.FPDFPageObj_CreateTextObj(this.doc.handle, font.handle, fontSize);
    if (!obj) throw new PdfiumError('unknown', 'cannot create a text object');
    const str = pdf.wideString(text);
    try {
      if (!m.FPDFText_SetText(obj, str) || !m.FPDFTextObj_SetTextRenderMode(obj, renderMode)) {
        m.FPDFPageObj_Destroy(obj);
        throw new PdfiumError('unknown', 'cannot set the text');
      }
    } finally {
      pdf.free(str);
    }
    m.FPDFPageObj_Transform(obj, ...matrix);
    m.FPDFPage_InsertObject(this.handle, obj);
  }

  /** Write the page's content stream after adding objects (FPDFPage_GenerateContent). */
  generateContent(): void {
    this.check();
    if (!this.m.FPDFPage_GenerateContent(this.handle))
      throw new PdfiumError('unknown', 'cannot write the page content');
  }

  /**
   * Page objects, descending into Form XObjects: pypdfium2
   * get_objects(max_depth=maxDepth) order and levels (level < maxDepth).
   */
  *objects(maxDepth = 15): Generator<PageObjectInfo> {
    this.check();
    const m = this.m;
    const that = this;
    function* walk(form: number | null, level: number): Generator<PageObjectInfo> {
      const n =
        form === null ? m.FPDFPage_CountObjects(that.handle) : m.FPDFFormObj_CountObjects(form);
      if (n < 0) throw new PdfiumError('unknown', 'cannot count page objects');
      for (let i = 0; i < n; i++) {
        const obj =
          form === null ? m.FPDFPage_GetObject(that.handle, i) : m.FPDFFormObj_GetObject(form, i);
        if (!obj) throw new PdfiumError('unknown', 'cannot read a page object');
        const type = m.FPDFPageObj_GetType(obj);
        yield {
          type,
          level,
          textRenderMode: type === PageObjectType.TEXT ? m.FPDFTextObj_GetTextRenderMode(obj) : -1,
        };
        if (type === PageObjectType.FORM && level < maxDepth - 1) yield* walk(obj, level + 1);
      }
    }
    yield* walk(null, 0);
  }

  textPage(): PdfTextPage {
    this.check();
    const h = this.m.FPDFText_LoadPage(this.handle);
    if (!h) throw new PdfiumError('unknown', 'cannot load the text page');
    const tp = new PdfTextPage(this, h, () => this.textPages.delete(tp));
    this.textPages.add(tp);
    return tp;
  }

  close(): void {
    if (this.closed) return;
    for (const t of [...this.textPages]) t.close();
    this.m.FPDF_ClosePage(this.handle);
    this.closed = true;
    this.onClose();
  }

  private check(): void {
    if (this.closed) throw new PdfiumError('unknown', 'page is closed');
  }
}

export class PdfTextPage {
  private closed = false;
  private boxPtr = 0;

  constructor(
    readonly page: PdfPage,
    readonly handle: number,
    private onClose: () => void,
  ) {}

  private get m(): WrappedPdfiumModule {
    return this.page.doc.pdfium.m;
  }

  count(): number {
    const n = this.m.FPDFText_CountChars(this.handle);
    if (n < 0) throw new PdfiumError('unknown', 'cannot count characters');
    return n;
  }

  /** The char's code point (FPDFText_GetUnicode). */
  unicode(i: number): number {
    return this.m.FPDFText_GetUnicode(this.handle, i);
  }

  /** Rotation in radians as PDFium reports it (clockwise; see port map §5). */
  angle(i: number): number {
    return this.m.FPDFText_GetCharAngle(this.handle, i);
  }

  /** [left, right, bottom, top] in page points (FPDFText_GetCharBox order), or null on failure. */
  charBox(i: number): [number, number, number, number] | null {
    const pdf = this.page.doc.pdfium;
    if (!this.boxPtr) this.boxPtr = pdf.malloc(32);
    const p = this.boxPtr;
    if (!this.m.FPDFText_GetCharBox(this.handle, i, p, p + 8, p + 16, p + 24)) return null;
    const f = pdf.heap().HEAPF64;
    const k = p >> 3;
    return [f[k]!, f[k + 1]!, f[k + 2]!, f[k + 3]!];
  }

  /** The text inside a rectangle in page points (FPDFText_GetBoundedText). */
  boundedText(left: number, top: number, right: number, bottom: number): string {
    const pdf = this.page.doc.pdfium;
    const n = this.m.FPDFText_GetBoundedText(this.handle, left, top, right, bottom, 0, 0);
    if (n <= 0) return '';
    const ptr = pdf.malloc(2 * (n + 1));
    try {
      const got = this.m.FPDFText_GetBoundedText(this.handle, left, top, right, bottom, ptr, n + 1);
      const h = pdf.heap().HEAPU8;
      let s = '';
      for (let i = 0; i < got; i++)
        s += String.fromCharCode(h[ptr + 2 * i]! | (h[ptr + 2 * i + 1]! << 8));
      return s.replace(/\0+$/, '');
    } finally {
      pdf.free(ptr);
    }
  }

  close(): void {
    if (this.closed) return;
    if (this.boxPtr) this.page.doc.pdfium.free(this.boxPtr);
    this.m.FPDFText_ClosePage(this.handle);
    this.closed = true;
    this.onClose();
  }
}
