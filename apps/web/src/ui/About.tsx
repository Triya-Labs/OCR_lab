import { PACKS, packFileUrl } from '@ocr-lab/packs';
import { INDRA_CORE, SCRIPT_PACKS, CORE_LANGUAGES } from '../scripts';
import { TESS_LANGUAGES } from '../languages';
import { HOME_URL, REPO_URL } from '../report';
import { HomeIcon } from './icons';
import { ReportLink } from './ReportLink';

// The Indra OCR model license (modified OpenRAIL-M, §III.4 and §7) requires
// passing its use restrictions on to users, shipping the license, and crediting
// the licensor with a link to the original model. This page does that: a plain
// summary up front, the restrictions word for word under "Licence details".

const core = PACKS.find((p) => p.id === INDRA_CORE)!;
const LICENSE_URL = packFileUrl(
  core,
  core.files.find((f) => f.name === 'LICENSE')!,
);

export function About() {
  return (
    <div className="about">
      <nav className="about-nav">
        <a href="#/" className="button-link">
          ← Back to OCR Lab
        </a>
        <a href={HOME_URL} className="button-link">
          <HomeIcon size={16} /> Open Engineering Tools
        </a>
      </nav>
      <h1>About OCR Lab</h1>
      <p className="lead">
        OCR Lab turns PDFs, scanned or digital, into documents you can edit and reuse: Word, Excel
        tables, Markdown, HTML, JSON, plain text, or a searchable PDF with selectable text.
      </p>

      <div className="about-cards">
        <article>
          <h3>Private</h3>
          <p>
            Everything happens in your browser. Your PDFs are never uploaded, and no analytics or
            tracking are used.
          </p>
        </article>
        <article>
          <h3>Works offline</h3>
          <p>
            The engine downloads once and stays on your device. After that, you can convert
            documents without internet, and install OCR Lab as an app.
          </p>
        </article>
        <article>
          <h3>Free and open source</h3>
          <p>
            Part of <a href={HOME_URL}>Open Engineering Tools</a>, a collection of free tools. The
            code is on <a href={REPO_URL}>GitHub</a>.
          </p>
        </article>
      </div>

      <h2>How it works</h2>
      <ol className="about-steps">
        <li>Open a PDF. Pages that already contain text are read directly.</li>
        <li>Scanned pages are read with OCR (optical character recognition) on your device.</li>
        <li>Download the result in the format you need, or copy it.</li>
      </ol>

      <h2>Two engines</h2>
      <p>
        <strong>Indra OCR</strong> (recommended) understands the layout: headings, paragraphs,
        lists, tables, reading order, rotated pages and math. Out of the box it reads{' '}
        {CORE_LANGUAGES}. Optional language packs add {SCRIPT_PACKS.map((s) => s.label).join('; ')}.
      </p>
      <p>
        <strong>Tesseract</strong> is the classic open-source OCR engine. It reads plain paragraphs
        (no tables) in the languages you choose: {TESS_LANGUAGES.map((l) => l.label).join(', ')}.
      </p>

      <h2>Found a problem?</h2>
      <p>
        Tell us on GitHub. The report is filled in with technical details (never your document) and
        you can review it before posting. <ReportLink>Report a problem</ReportLink>
      </p>

      <h2>Credits</h2>
      <p>
        The OCR models are <strong>Indra OCR</strong> by{' '}
        <a href="https://www.datalab.to/">Datalab</a> (
        <a href="https://huggingface.co/datalab-to/indra-ocr">model page</a>), free for personal
        use, study and research. Tesseract, ONNX Runtime, PDFium and React are open-source projects.
        OCR Lab is an independent project and is not endorsed by Datalab.
      </p>

      <details className="license-details">
        <summary>Licence details</summary>
        <p>
          The Indra OCR model weights (models version 1.1.0) are licensed under a{' '}
          <strong>modified OpenRAIL-M license</strong> (<a href={LICENSE_URL}>full text</a>), served
          unmodified. The pipeline code is a TypeScript port of indra-ocr 1.1.2 (
          <a href="https://github.com/datalab-to/indra">github.com/datalab-to/indra</a>,
          Apache-2.0), modified to run in the browser. Commercial and broader licenses are available
          from <a href="https://www.datalab.to/">Datalab</a>. By using the models through this app
          you agree to the use restrictions below. In short: personal use and research are always
          fine; large companies (over $20M revenue or funding) and competitors of Datalab need a
          license from Datalab for other uses.
        </p>
        <h3>Use restrictions (Attachment A of the model license)</h3>
        <blockquote className="license">
          <p>
            As conditions to the Licenses set forth in this Agreement, You agree not to use,
            reproduce, modify, create or Distribute the Model, Derivatives of the Model, or Output
            (collectively, “Use”) in any of the following ways:
          </p>
          <p>1. Legal:</p>
          <p>
            (a) In any way that violates any applicable national, federal, state, local or
            international law or regulation; or
          </p>
          <p>
            (b) to directly or indirectly infringe or misappropriate any third party intellectual
            property rights (including those of Licensor or any Contributor)
          </p>
          <p>2. Commercial:</p>
          <p>
            (a) for any purpose if You (your employer, or the entity you are affiliated with)
            generated more than twenty million US Dollars ($20,000,000) in gross revenue in the
            prior year, except where Your Use is limited to personal use or research purposes;
          </p>
          <p>
            (b) for any purpose if You (your employer, or the entity you are affiliated with) has
            raised more than twenty million US dollars ($20,000,000) in total equity or debt funding
            from any source, except where Your Use is limited to personal use or research purposes;
            or
          </p>
          <p>
            (c) for any purpose if You (your employer, or the entity you are affiliated with)
            provides or otherwise makes available any product or service that competes with any
            product or service offered by or made available by Licensor or any of its affiliates.
          </p>
          <p>
            Commercial and broader use licenses may be available from Licensor at the following URL:
            https://www.datalab.to/
          </p>
        </blockquote>
        <h3>Other components</h3>
        <ul>
          <li>ONNX Runtime Web (MIT), the in-browser model runtime.</li>
          <li>PDFium (Apache-2.0) via @embedpdf/pdfium (MIT), the PDF engine.</li>
          <li>
            Tesseract (Apache-2.0) via tesseract.js and tesseract.js-core (Apache-2.0), with the
            tessdata_best models (Apache-2.0) from @tesseract.js-data (MIT).
          </li>
          <li>fflate (MIT), for the Word, Excel and ZIP files.</li>
          <li>React (MIT), Workbox (MIT).</li>
        </ul>
      </details>
    </div>
  );
}
