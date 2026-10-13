// The pack manifest: every large binary the app may download, pinned by
// version, size and sha256. One source of truth for the edge Worker (which
// files it may serve or pull through into R2) and the app (what to download,
// verify and cache for offline use). See docs/indra-pwa/01-architecture.md §6.

export interface PackFile {
  /** File name inside the pack. */
  name: string;
  bytes: number;
  sha256: string;
}

export interface Pack {
  id: string;
  title: string;
  /** Key prefix in the R2 bucket; files are served at `/packs/<prefix>/<name>`. */
  prefix: string;
  /** Immutable upstream the edge Worker pulls a missing file from (`<upstream>/<name>`). */
  upstream: string;
  license: string;
  optional: boolean;
  files: PackFile[];
}

/** datalab-to/indra-ocr at tag v3.1: the model set indra-ocr 0.3.1 pins. */
export const INDRA_HF_COMMIT = 'd7c839c892bfe4b8993373db64c62f154d05d70b';
const INDRA_UPSTREAM = `https://huggingface.co/datalab-to/indra-ocr/resolve/${INDRA_HF_COMMIT}`;
const INDRA_LICENSE = 'Modified OpenRAIL-M (Datalab) - see /packs/indra/v3.1/LICENSE';

export const PACKS: readonly Pack[] = [
  {
    id: 'indra-core@v3.1',
    title: 'Indra OCR core models (detection, recognition, reading order, orientation)',
    prefix: 'indra/v3.1',
    upstream: INDRA_UPSTREAM,
    license: INDRA_LICENSE,
    optional: false,
    files: [
      {
        name: 'det.onnx',
        bytes: 389948,
        sha256: '46b0050ce4c4692f887a1a9c038480223af1c7a91b3fcced2657d9cf00290dc4',
      },
      {
        name: 'rec.onnx',
        bytes: 4977797,
        sha256: 'e243be069b357e56a0e867a21d7482e498df42fb19678bfb67a25f48b1f06151',
      },
      {
        name: 'order.onnx',
        bytes: 2973138,
        sha256: '23635dd2324b4ccc00c408af961273a2dedd2e4f0386bc54dba678c41bcf6b46',
      },
      {
        name: 'orient.onnx',
        bytes: 371414,
        sha256: '8d7bfce5d08bcad55955f41ca494a7f9d9d3ed5d5b6da1f6f276d5c509590729',
      },
      {
        name: 'meta.json',
        bytes: 139429,
        sha256: 'ff6ec58f91c93a475ae9505ad21c73c3ecda0b378f1d889dd83408e10832d1bb',
      },
      {
        name: 'LICENSE',
        bytes: 14750,
        sha256: '50c88a018a7ee322e89f6b09401b237beb0cd331685879405b3db48993950a5f',
      },
    ],
  },
  {
    id: 'indra-cjk@v3.1',
    title: 'Indra OCR Chinese recognizer (simplified + traditional)',
    prefix: 'indra/v3.1',
    upstream: INDRA_UPSTREAM,
    license: INDRA_LICENSE,
    optional: true,
    files: [
      {
        name: 'script.onnx',
        bytes: 191005,
        sha256: '5ba37030e817affede0097a7503b6829624104166c6e0b6aacecacf919fc7d11',
      },
      {
        name: 'rec_cjk.onnx',
        bytes: 9255441,
        sha256: '4cec840b55e1bb7f375daf30a2975404a867a71ac1a5bc5b1629c4909ce16baa',
      },
    ],
  },
  {
    id: 'indra-math@v3.1',
    title: 'Indra OCR math (LaTeX) models',
    prefix: 'indra/v3.1',
    upstream: INDRA_UPSTREAM,
    license: INDRA_LICENSE,
    optional: true,
    files: [
      {
        name: 'mathcls.onnx',
        bytes: 191005,
        sha256: '818b1556e9ef337958db6be0c9791299d3f74a4575586b0cd469aaae9534ff96',
      },
      {
        name: 'math_enc.onnx',
        bytes: 9889575,
        sha256: 'd4e4a6c40dad1ee988d32c6403b1590ca42864d4483bbe1e671c5dbb999a5a97',
      },
      {
        name: 'math_dec_init.onnx',
        bytes: 1356364,
        sha256: '919417fde9962c3318aeb478c1fe3955dd2bb8cd34476c68debed2ba39e5dcd6',
      },
      {
        name: 'math_dec_step.onnx',
        bytes: 8429418,
        sha256: '5ff6e6cbaf0dea70314f66222a1469736a8c5e7994fab06a5b4e53c90469239f',
      },
      {
        name: 'math_meta.json',
        bytes: 7797,
        sha256: '85d9715fb8a77791b55ef89f57fb41e72eb3170ec58a7c3bee3b394268bf2b10',
      },
    ],
  },
];
