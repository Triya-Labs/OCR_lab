#!/usr/bin/env bash
# Reproduce the Stage 0 feasibility spike (see README.md in this folder).
# Usage: ./run.sh [work-dir] [pdf]     (defaults: ./.work, an arXiv paper)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mkdir -p "${1:-$HERE/.work}" && cd "${1:-$HERE/.work}" && pwd)"
PDF="${2:-}"
REV=v3.1   # Hugging Face tag of datalab-to/indra-ocr that indra-ocr 0.3.1 pins
mkdir -p "$WORK"/{models,samples,dumps,out}

echo "== python venv + reference package"
[ -d "$WORK/venv" ] || python3 -m venv "$WORK/venv"
"$WORK/venv/bin/pip" install -q -r "$HERE/requirements.txt"
PY="$WORK/venv/bin/python -I"

echo "== models ($REV)"
for f in det.onnx rec.onnx order.onnx orient.onnx script.onnx rec_cjk.onnx meta.json \
         mathcls.onnx math_enc.onnx math_dec_init.onnx math_dec_step.onnx math_meta.json; do
  [ -s "$WORK/models/$f" ] || curl -sSfL --retry 4 -o "$WORK/models/$f" \
    "https://huggingface.co/datalab-to/indra-ocr/resolve/$REV/$f"
done

if [ -z "$PDF" ]; then
  PDF="$WORK/samples/sample.pdf"
  [ -s "$PDF" ] || curl -sSfL --retry 4 -o "$PDF" https://arxiv.org/pdf/1706.03762v7
fi

echo "== node deps"
(cd "$WORK" && cp "$HERE/package.json" . && npm install --silent --no-audit --no-fund)
NM="$WORK/node_modules"

echo "== 1. graph inspection (ops, opsets, IO)"
$PY "$HERE/inspect_onnx.py" "$WORK/models"

echo "== 2. reference pipeline timings (native onnxruntime)"
export INDRA_OCR_MODEL_DIR="$WORK/models"
$PY "$HERE/ref_run.py" "$PDF" auto 1 6
$PY "$HERE/ref_run.py" "$PDF" ocr 1 6 | head -3
$PY "$HERE/ref_run.py" "$PDF" ocr 4 6 | head -2

echo "== 3. dump model inputs/outputs of one OCR'd page"
rm -rf "$WORK/dumps" && $PY "$HERE/dump_inputs.py" "$PDF" "$WORK/dumps"
$PY "$HERE/native_warm.py" "$WORK/models" "$WORK/dumps"

echo "== 4. onnxruntime-web (WASM) parity + speed"
node "$HERE/parity.mjs" "$NM" "$WORK/models" "$WORK/dumps" 1
node "$HERE/parity.mjs" "$NM" "$WORK/models" "$WORK/dumps" 4
node "$HERE/load_all.mjs" "$NM" "$WORK/models"

echo "== 5. int8 recognizer (static QDQ) native vs WASM"
mkdir -p "$WORK/models_q" "$WORK/models_wq"
$PY "$HERE/quant.py" "$WORK/models" "$WORK/models_q" "$WORK/dumps" 2>&1 | grep -v -i warning || true
$PY "$HERE/q_eval.py" "$WORK/models" "$WORK/models_q/rec.int8.onnx" "$WORK/dumps"
cp "$WORK"/models/*.onnx "$WORK/models/meta.json" "$WORK/models_wq/"
cp "$WORK/models_q/rec.int8.onnx" "$WORK/models_wq/rec.onnx"
node "$HERE/parity.mjs" "$NM" "$WORK/models_wq" "$WORK/dumps" 1 | grep -E "threads|rec"
node "$HERE/parity.mjs" "$NM" "$WORK/models_wq" "$WORK/dumps" 4 | grep -E "threads|rec"

echo "== 6. PDFium WASM vs pypdfium2 (render + text layer)"
rm -f "$WORK"/out/wasm_page0_*.gray
node "$HERE/pdfium_spike.mjs" "$NM" "$PDF" "$WORK/out"
$PY "$HERE/pdfium_ref.py" "$PDF" "$WORK/out"
