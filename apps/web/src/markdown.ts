// A small, safe renderer for the markdown Indra writes (headings, paragraphs,
// lists, $math$, HTML tables), modelled on indra_ocr/viewer.py's md(). The text
// is OCR output, so it is untrusted: everything is escaped except table markup,
// which is rebuilt from an allowlist (table/thead/tbody/tr/th/td, colspan and
// rowspan only). DOM-free, so it is unit-tested in Node.

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ESC[c]!);

const TABLE_TAG = /<(\/?)(table|thead|tbody|tr|th|td)\b([^<>]*)>/gi;
const ENTITY = /^&(?:amp|lt|gt|quot|#\d{1,7}|#x[0-9a-f]{1,6});/i;

/** Text inside table markup: already-escaped entities stay, anything else is escaped. */
function tableText(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '&') {
      const m = ENTITY.exec(s.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length - 1;
        continue;
      }
    }
    out += ESC[c] ?? c;
  }
  return out;
}

/** Table HTML rebuilt from the allowlist; every other character is text. */
export function sanitizeTable(html: string): string {
  let out = '';
  let last = 0;
  for (const m of html.matchAll(TABLE_TAG)) {
    out += tableText(html.slice(last, m.index));
    last = m.index + m[0].length;
    const [, close, tag, attrs] = m;
    const name = tag!.toLowerCase();
    if (close) {
      out += `</${name}>`;
      continue;
    }
    let keep = '';
    for (const a of attrs!.matchAll(/\b(colspan|rowspan)\s*=\s*["']?(\d{1,3})["']?/gi))
      keep += ` ${a[1]!.toLowerCase()}="${a[2]}"`;
    out += `<${name}${keep}>`;
  }
  return out + tableText(html.slice(last));
}

/** Inline markup: escaped text, $math$ as code, **bold**. */
function inline(t: string): string {
  return escapeHtml(t)
    .replace(
      /\$\$([^$]+)\$\$|\$([^$\n]+)\$/g,
      (_, a: string, b: string) => `<code class="m">${a ?? b}</code>`,
    )
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
}

const IS_TABLE = /^\s*<\/?(table|thead|tbody|tr|td|th)\b/i;

/** Markdown (as Indra writes it) to safe HTML. */
export function renderMarkdown(src: string): string {
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let para: string[] = [];
  let table: string[] = [];
  const flushPara = () => {
    if (para.length) out.push('<p>' + para.map(inline).join(' ') + '</p>');
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const flushTable = () => {
    if (table.length) out.push(sanitizeTable(table.join('\n')));
    table = [];
  };
  for (const raw of src.split('\n')) {
    const l = raw.trimEnd();
    if (IS_TABLE.test(l)) {
      flushPara();
      flushList();
      table.push(l);
      continue;
    }
    flushTable();
    // A picture region (indra-ocr 1.1: `![](picture-<k>)`): a placeholder, no image is loaded.
    const pic = /^!\[[^\]]*\]\(([^()\s]+)\)$/.exec(l.trim());
    if (pic) {
      flushPara();
      flushList();
      out.push(`<figure class="pic">Picture · ${escapeHtml(pic[1]!)}</figure>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) {
      flushPara();
      flushList();
      const k = Math.min(4, h[1]!.length + 1);
      out.push(`<h${k}>${inline(h[2]!)}</h${k}>`);
      continue;
    }
    const li = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(l);
    if (li) {
      flushPara();
      const t = li[1] ? 'ol' : 'ul';
      if (list !== t) {
        flushList();
        out.push(`<${t}>`);
        list = t;
      }
      out.push(`<li>${inline(li[2]!)}</li>`);
      continue;
    }
    if (!l.trim()) {
      flushPara();
      flushList();
      continue;
    }
    flushList();
    para.push(l);
  }
  flushPara();
  flushList();
  flushTable();
  return out.join('\n');
}
