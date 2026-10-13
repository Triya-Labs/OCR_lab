# Stage 0 spike: see README.md in this folder.
import sys, json, glob, numpy as np, pypdfium2 as pdfium, pypdfium2.raw as R, ctypes
pdf, outdir = sys.argv[1:3]
doc = pdfium.PdfDocument(pdf); page = doc[0]
ref = page.render(scale=200/72, grayscale=True).to_numpy(); ref = ref[..., 0] if ref.ndim == 3 else ref
f = glob.glob(f"{outdir}/wasm_page0_*.gray")[0]; w, h = map(int, f.split("_")[-1][:-5].split("x"))
got = np.fromfile(f, np.uint8).reshape(h, w)
print("ref shape", ref.shape, "wasm shape", got.shape)
if ref.shape == got.shape:
    d = np.abs(ref.astype(int) - got.astype(int))
    print(f"pixel diff: mean {d.mean():.4f}  max {d.max()}  pixels>16: {(d>16).mean()*100:.3f}%")
tp = page.get_textpage(); n = tp.count_chars()
l, r, b, t = (ctypes.c_double() for _ in range(4))
ref_chars = []
for i in range(n):
    R.FPDFText_GetCharBox(tp.raw, i, l, r, b, t)
    ref_chars.append([R.FPDFText_GetUnicode(tp.raw, i), round(R.FPDFText_GetCharAngle(tp.raw, i), 6), *(round(v.value, 3) for v in (l, r, b, t))])
wc = json.load(open(f"{outdir}/wasm_chars.json"))
same_u = sum(a[0] == b[0] for a, b in zip(ref_chars, wc))
box = max((max(abs(x - y) for x, y in zip(a[2:], b[2:])) for a, b in zip(ref_chars, wc)), default=0)
print(f"chars: native {n} wasm {len(wc)}; same unicode {same_u}; max char-box diff {box:.3f} pt; pdfium native build {pdfium.PDFIUM_INFO}")
