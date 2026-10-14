# S9 spike: onnxruntime-web's WebGPU EP on Indra's models

The sandbox has no GPU, but Chromium exposes a software WebGPU adapter
(SwiftShader) to a page served from localhost with `--enable-unsafe-webgpu`
(`probe.mjs`). `page.html` runs each model on the WebGPU EP and on WASM with the
same inputs; `run.mjs` opens it and prints the results and ORT's placement logs.

```sh
mkdir www && cp page.html www/ && cp <onnxruntime-web 1.30.0>/dist/ort.webgpu.min.mjs \
  <...>/dist/ort-wasm-simd-threaded.asyncify.{mjs,wasm} .cache/models/*.onnx www/
(cd www && python3 -m http.server 8799) & node lab/spikes/s9-webgpu/run.mjs
```

This answers op coverage and agreement, not speed (a software adapter). Results
are in lab/bench/README.md (S9).
