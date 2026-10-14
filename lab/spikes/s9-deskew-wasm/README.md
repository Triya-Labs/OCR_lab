# S9 spike: the deskew search as a WASM kernel

Question: does a WebAssembly kernel make `estimateSkew` (pipeline.ts; 37% of an
OCR page in the S4 benchmark) faster while staying bit-exact?

`skew.c` is the search's inner loop (bilinear float32 warp, row sums, squared
row differences) with the TypeScript's operations in the same order (products
exact in double, rounded to double then to float; `-ffp-contract=off`).

```sh
clang --target=wasm32 -O3 -ffp-contract=off -nostdlib -fno-builtin \
  -Wl,--no-entry -Wl,--export-memory -Wl,--initial-memory=1048576 -o skew.wasm skew.c
node --experimental-transform-types --no-warnings --import ./tools/node-ts/register.mjs \
  lab/spikes/s9-deskew-wasm/compare.ts     # from the repo root
```

Result (4-vCPU Xeon VM, Node 22): **bit-exact** on 101 angles of three scanned
fixtures, but only ~10% faster than the JavaScript (13.5 vs 14.5 ms per angle on
the 800 px thumbnail). The same C compiled natively (clang -O3, scalar) takes
8.4 ms (17 ns/pixel): the loop is latency-bound on float/double conversions, and
the JavaScript is already within 1.7x of native scalar code. OpenCV gets its
speed from 16-lane AVX-512 with fused multiply-adds; WebAssembly has no
deterministic FMA (relaxed-simd's `relaxed_madd` may or may not fuse), so exact
SIMD lanes would need f64x2 arithmetic: at most ~2x. Not shipped; see
lab/bench/README.md (S9) for what was done instead.
