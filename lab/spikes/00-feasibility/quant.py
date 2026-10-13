# Stage 0 spike: see README.md in this folder.
import sys, glob, numpy as np
from onnxruntime.quantization import quantize_static, quantize_dynamic, QuantType, QuantFormat, CalibrationDataReader
from onnxruntime.quantization.shape_inference import quant_pre_process
src, dst, dd = sys.argv[1:4]
quant_pre_process(f"{src}/rec.onnx", f"{dst}/rec.pre.onnx", skip_symbolic_shape=True)
class R(CalibrationDataReader):
    def __init__(s):
        s.items = [{"x": np.load(f"{dd}/rec_{i}_in_x.npy"), "widths": np.load(f"{dd}/rec_{i}_in_widths.npy")} for i in range(8)]
    def get_next(s): return s.items.pop() if s.items else None
quantize_static(f"{dst}/rec.pre.onnx", f"{dst}/rec.int8.onnx", R(), quant_format=QuantFormat.QDQ,
                activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8, per_channel=True)
print("static ok")
