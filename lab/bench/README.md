# Benchmarks

## S4: OCR path, Node + onnxruntime-web (WASM, 1 thread)

`pnpm bench` (`packages/indra-ts/parity/bench.ts`) runs `mode=ocr` over the 27
fixture pages with the core models: one warm-up per document, then 3 runs; per
page the median of each stage. `lab/bench/python_ref.py` times the pinned Python
indra-ocr 0.3.1 (native onnxruntime 1.30.0, 1 thread) on the same pages and the
same machine. Raw data: `s4-node-wasm1.json`, `s4-python-native.json`.

Machine: cloud sandbox VM, Intel Xeon @ 2.80 GHz (4 vCPU, AVX-512), Node
22.22.0, onnxruntime-web 1.30.0 SIMD (single-threaded), Python 3.13.16. Both
outputs are the same pages (the parity run scores every page 1.0).

Columns are indra-ocr's own timing keys (ms): `upright` is `orient_ms`
(orientation model + deskew), `order` is the assembly (splits, reading order,
markdown).

| page | render | upright | det | rec | order | **total TS** | total Python | ratio |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| digital-article/p0 | 9 | 680 | 290 | 683 | 9 | **1672** | 454 | 3.7x |
| digital-two-column/p0 | 8 | 634 | 276 | 787 | 14 | **1719** | 563 | 3.1x |
| digital-two-column/p1 | 5 | 671 | 281 | 347 | 6 | **1311** | 325 | 4.0x |
| digital-tables/p0 | 6 | 676 | 312 | 317 | 10 | **1320** | 267 | 4.9x |
| digital-rotated/p0 | 4 | 640 | 259 | 214 | 3 | **1121** | 221 | 5.1x |
| digital-rotated/p1 | 3 | 674 | 267 | 116 | 2 | **1062** | 183 | 5.8x |
| digital-rotated/p2 | 2 | 141 | 274 | 0 | 0 | **418** | 113 | 3.7x |
| digital-cropbox/p0 | 3 | 685 | 298 | 125 | 3 | **1113** | 186 | 6.0x |
| digital-multiscript/p0 | 5 | 676 | 289 | 135 | 4 | **1109** | 192 | 5.8x |
| scan-article/p0 | 81 | 665 | 281 | 722 | 8 | **1756** | 487 | 3.6x |
| scan-rot180/p0 | 80 | 680 | 277 | 681 | 7 | **1725** | 476 | 3.6x |
| scan-rot90/p0 | 80 | 682 | 277 | 320 | 10 | **1368** | 306 | 4.5x |
| scan-skew/p0 | 82 | 785 | 277 | 718 | 9 | **1872** | 481 | 3.9x |
| scan-tiny-text/p0 | 129 | 667 | 1032 | 1465 | 6 | **3299** | 1124 | 2.9x |
| scan-multiscript/p0 | 78 | 653 | 268 | 111 | 3 | **1113** | 211 | 5.3x |
| scan-chinese/p0 | 79 | 661 | 274 | 129 | 3 | **1147** | 231 | 5.0x |
| ocr-layer/p0 | 83 | 678 | 274 | 741 | 8 | **1783** | 463 | 3.9x |
| broken-font-map/p0 | 86 | 662 | 281 | 704 | 7 | **1740** | 470 | 3.7x |
| hybrid-image-text/p0 | 14 | 680 | 281 | 286 | 4 | **1265** | 267 | 4.7x |
| blank-and-image/p0 | 2 | 148 | 267 | 0 | 0 | **417** | 128 | 3.3x |
| blank-and-image/p1 | 21 | 653 | 277 | 0 | 0 | **951** | 157 | 6.1x |
| form/p0 | 3 | 151 | 271 | 39 | 2 | **466** | 152 | 3.1x |
| huge-page/p0 | 107 | 1975 | 1023 | 69 | 2 | **3176** | 444 | 7.2x |
| math/p0 | 4 | 657 | 272 | 100 | 3 | **1037** | 172 | 6.0x |
| multipage-mixed/p0 | 9 | 726 | 287 | 792 | 7 | **1821** | 403 | 4.5x |
| multipage-mixed/p1 | 83 | 695 | 286 | 897 | 14 | **1976** | 531 | 3.7x |
| multipage-mixed/p2 | 6 | 697 | 289 | 323 | 11 | **1326** | 245 | 5.4x |
| **all 27 pages** | 1071 | 17992 | 9042 | 10821 | 156 | **39082** | 9253 | 4.2x |

### Where the TypeScript time goes

| stage | ms, all pages | ms/page | share |
|---|--:|--:|--:|
| `skew_estimate` | 14554 | 539 | 37% |
| `rec_run` | 10420 | 386 | 27% |
| `det_run` | 4751 | 176 | 12% |
| `det_pre` | 2247 | 83 | 6% |
| `det_post` | 2044 | 76 | 5% |
| `orient_pre` | 1799 | 67 | 5% |
| `orient_run` | 1477 | 55 | 4% |
| `render` | 1071 | 40 | 3% |
| `rec_crop` | 381 | 14 | 1% |
| `assemble` | 156 | 6 | 0% |
| `skew_rotate` | 139 | 5 | 0% |
| `order_run` (in `assemble`) | 99 | 3.6 | |
| `rot90` | 22 | 1 | 0% |
| `rec_post` | 20 | 1 | 0% |
| `order_decode` (in `assemble`) | 11 | 0.4 | |
| `order_feats` (in `assemble`) | 5 | 0.2 | |

### Reading

- **4.2x the native Python time overall** (39.1 s vs 9.3 s for 27 pages). The
  median scanned page takes 1.74 s (Python 0.47 s): over the 1.5 s budget of
  architecture §10 by about 0.25 s.
- **Deskew estimation is 37% of it** (539 ms/page; Python’s whole `orient_ms`, model included, is ~45 ms): 32
  float32 bilinear warps of the 800 px thumbnail plus pairwise row sums, in
  scalar JS (~25 ns per pixel) against OpenCV's 16-lane AVX-512 kernel. It has to
  stay bit-exact (the angle decides the deskew), so the fix is a WASM SIMD
  kernel with the same per-lane arithmetic, not a different algorithm. That
  alone would bring the scanned median under budget. Buffer reuse made no
  measurable difference; the arithmetic is the cost.
- **Model runs** (`rec_run` 386 ms/page, `det_run` 176, `orient_run` 55) are
  onnxruntime-web's WASM kernels on one thread. Threads (cross-origin isolated,
  already on) and the S6 worker pool (pages in parallel) are the levers here;
  WebGPU and int8 models are S9 experiments.
- **Pre/post-processing in JS** (`det_pre` 83, `det_post` 76, `orient_pre` 67
  ms/page): INTER_AREA resizes of the full page (three per page: detector,
  orientation, deskew thumbnails), numpy's float32 exp for the detector map and
  connected components. Candidates for the same WASM treatment, or for sharing
  one downscale.
- Reading order and markdown (`assemble`, 6 ms/page) are negligible.
- Under Vitest the same code is slower (module transform; see port map §7):
  benchmark with `pnpm bench`, which runs the TypeScript directly in Node.
