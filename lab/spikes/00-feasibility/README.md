# Spike 00: can Indra OCR run in a browser?

Evidence behind [`docs/indra-pwa/00-research-findings.md`](../../../docs/indra-pwa/00-research-findings.md).
These are throwaway research scripts, not product code.

```bash
./run.sh            # work dir ./.work (git-ignored); downloads ~40 MB of models + an arXiv PDF
./run.sh /tmp/w my.pdf
```

Needs Python ≥ 3.10, Node ≥ 20, and network access to huggingface.co, pypi and npm.

| Step | Script | What it shows |
|---|---|---|
| 1 | `inspect_onnx.py` | ops, opsets, I/O shapes, params of all 11 models (all opset 17, FP32, standard ops) |
| 2 | `ref_run.py` | the Python reference pipeline (`indra-ocr==0.3.1`) per-stage timings, auto vs ocr mode |
| 3 | `dump_inputs.py`, `native_warm.py` | captures the exact tensors each model receives on one OCR'd page + native outputs; warm native timings |
| 4 | `parity.mjs`, `load_all.mjs` | replays them in **onnxruntime-web 1.30.0 (WASM)**: max diff vs native, token-id mismatches, timings at 1/4 threads; loads CJK + math models |
| 5 | `quant.py`, `q_eval.py` | static int8 QDQ recognizer: accuracy + speed native vs WASM |
| 6 | `pdfium_spike.mjs`, `pdfium_ref.py` | **@embedpdf/pdfium 2.15.1 (WASM)** render + text layer vs `pypdfium2` |

Results on the 4-vCPU cloud container (run-to-run variance is about 10–20%):

| | Result |
|---|---|
| WASM vs native outputs | max abs diff ≤ 9e-5; **0 / 8,525** recognizer token ids differ |
| Models-only time, one scanned page | native 1T 447 ms · native 4T 173 ms · **WASM 1T ~1.2 s · WASM 4T ~0.53–0.64 s** |
| int8 recognizer | native 1.9× faster; WASM ≈ same at 1T, slower at 4T → keep FP32 |
| PDFium WASM render @200 dpi | pixel-identical to pypdfium2; 2,910/2,910 chars identical; boxes ±0.001 pt |
