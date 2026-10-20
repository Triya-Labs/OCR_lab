import { INDRA_HF_COMMIT, PACKS, packFileUrl } from '@ocr-lab/packs';
import { CORE_LANGUAGES, INDRA_CORE, SCRIPT_PACKS } from '../scripts';
import { formatBytes } from '../format';

// The Indra OCR model license (modified OpenRAIL-M, §III.4 and §7) requires
// passing its use restrictions on to users, shipping the license, and crediting
// the licensor with a link to the original model. This page does that.

const core = PACKS.find((p) => p.id === INDRA_CORE)!;
const LICENSE_URL = packFileUrl(
  core,
  core.files.find((f) => f.name === 'LICENSE')!,
);

export function About() {
  return (
    <div className="about">
      <a href="#/" className="link">
        ← Back to the lab
      </a>
      <h1>About OCR Lab</h1>
      <p>
        OCR Lab runs document OCR entirely in your browser. PDFs you open are processed on this
        device and are never uploaded. The app and its models are cached for offline use.
      </p>

      <h2>Indra OCR</h2>
      <p>
        The OCR models are <strong>Indra OCR</strong> by Datalab (
        <a href="https://huggingface.co/datalab-to/indra-ocr">
          huggingface.co/datalab-to/indra-ocr
        </a>
        , revision <code>{INDRA_HF_COMMIT.slice(0, 8)}</code>, models version 1.1.0), served
        unmodified. The pipeline code is a TypeScript port of indra-ocr 1.1.2 (
        <a href="https://github.com/datalab-to/indra">github.com/datalab-to/indra</a>, Apache-2.0),
        modified to run in the browser. This lab is an independent project and is not endorsed by
        Datalab.
      </p>
      <h3>Languages</h3>
      <p>
        The core models read {CORE_LANGUAGES}. Optional packs add a recognizer per script group; a
        line classifier sends each line to the recognizer for its script:
      </p>
      <ul data-testid="about-languages">
        {SCRIPT_PACKS.map((s) => (
          <li key={s.group}>
            <strong>{s.label}</strong> ({formatBytes(s.bytes)}): {s.languages}.
          </li>
        ))}
      </ul>
      <p>
        The model weights are licensed under a <strong>modified OpenRAIL-M license</strong>:{' '}
        <a href={LICENSE_URL}>full license text</a>. Commercial and broader licenses are available
        from <a href="https://www.datalab.to/">Datalab</a>. By using the models through this app you
        agree to the use restrictions below.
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
          generated more than twenty million US Dollars ($20,000,000) in gross revenue in the prior
          year, except where Your Use is limited to personal use or research purposes;
        </p>
        <p>
          (b) for any purpose if You (your employer, or the entity you are affiliated with) has
          raised more than twenty million US dollars ($20,000,000) in total equity or debt funding
          from any source, except where Your Use is limited to personal use or research purposes; or
        </p>
        <p>
          (c) for any purpose if You (your employer, or the entity you are affiliated with) provides
          or otherwise makes available any product or service that competes with any product or
          service offered by or made available by Licensor or any of its affiliates.
        </p>
        <p>
          Commercial and broader use licenses may be available from Licensor at the following URL:
          https://www.datalab.to/
        </p>
      </blockquote>

      <h2>Other components</h2>
      <ul>
        <li>ONNX Runtime Web (MIT), the in-browser model runtime.</li>
        <li>PDFium (Apache-2.0) via @embedpdf/pdfium (MIT), the PDF engine.</li>
        <li>
          Tesseract (Apache-2.0) via tesseract.js and tesseract.js-core (Apache-2.0), with the
          English LSTM model from @tesseract.js-data/eng (MIT): the optional second engine, for
          comparing with Indra.
        </li>
        <li>fflate (MIT), for the DOCX, XLSX and ZIP exports.</li>
        <li>React (MIT), Workbox (MIT).</li>
      </ul>
    </div>
  );
}
