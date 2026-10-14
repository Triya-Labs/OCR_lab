# S9 spike: ORT-format models (.ort)

Convert (onnxruntime 1.30.0 + onnx 1.21.0 in a scratch venv; `onnx` is not in
the reference toolchain):

```sh
python -m onnxruntime.tools.convert_onnx_models_to_ort <dir of .onnx> \
  --output_dir <out> --optimization_style Fixed
node --experimental-transform-types --no-warnings --import ./tools/node-ts/register.mjs \
  lab/spikes/s9-ort-format/bench.ts <dir of .onnx> <out>
```

All ten models convert. `required_operators.config` (generated alongside) lists
the operators the optimized graphs use (the source graphs use 53 distinct ONNX
ops; after optimization some are com.microsoft fused ops), the input of an
onnxruntime reduced-operator build
(`--include_ops_by_config`). Results are in lab/bench/README.md (S9).
