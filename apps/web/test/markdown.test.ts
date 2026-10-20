import { describe, expect, it } from 'vitest';
import { renderMarkdown, sanitizeTable } from '../src/markdown';

describe('renderMarkdown', () => {
  it('renders what Indra writes', () => {
    expect(renderMarkdown('## Title\n\nOne line\nnext\n\n- a\n- b\n1. c')).toBe(
      '<h3>Title</h3>\n<p>One line next</p>\n<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n<ol>\n<li>c</li>\n</ol>',
    );
    expect(renderMarkdown('x $a^2$ and **b**')).toBe(
      '<p>x <code class="m">a^2</code> and <b>b</b></p>',
    );
  });

  it('keeps table structure and escapes everything else', () => {
    const t =
      '<table>\n<tr><th colspan="2">A &amp; B</th></tr>\n<tr><td>1</td><td>2</td></tr>\n</table>';
    expect(renderMarkdown(t)).toBe(t);
  });

  it('does not let OCR text inject markup', () => {
    const evil = [
      '<img src=x onerror=alert(1)>',
      '<script>alert(1)</script>',
      '"><svg onload=alert(1)>',
      'a <b onclick=x>b</b>',
    ];
    for (const e of evil) {
      const html = renderMarkdown(e);
      expect(html).not.toMatch(/<(img|script|svg|b )/i);
      expect(html).toContain('&lt;');
    }
    const t = sanitizeTable(
      '<table onclick="x"><tr><td style="x" colspan="2" onmouseover="y">a<img src=x onerror=1></td></tr></table>',
    );
    expect(t).toBe('<table><tr><td colspan="2">a&lt;img src=x onerror=1&gt;</td></tr></table>');
    expect(sanitizeTable('<td>&lt;x&gt; & &amp;</td>')).toBe('<td>&lt;x&gt; &amp; &amp;</td>');
  });

  it('shows a picture region as a placeholder, never an image', () => {
    expect(renderMarkdown('Text\n\n![](picture-0)\n\nMore')).toBe(
      '<p>Text</p>\n<figure class="pic">Picture · picture-0</figure>\n<p>More</p>',
    );
    expect(renderMarkdown('![x](javascript:alert(1))')).not.toContain('<figure');
    expect(renderMarkdown('![](a"onerror=x)')).not.toMatch(/<img|"onerror/);
  });
});
