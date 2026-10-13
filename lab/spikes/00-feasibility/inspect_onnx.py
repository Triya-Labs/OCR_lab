# Stage 0 spike: see README.md in this folder.
import sys, glob, os, collections, onnx
from onnx import numpy_helper
d = sys.argv[1]
for p in sorted(glob.glob(os.path.join(d, "*.onnx"))):
    m = onnx.load(p)
    ops = collections.Counter(n.op_type for n in m.graph.node)
    dtypes = collections.Counter(onnx.TensorProto.DataType.Name(t.data_type) for t in m.graph.initializer)
    nparams = sum(numpy_helper.to_array(t).size for t in m.graph.initializer)
    def sig(vs): return [(v.name, onnx.TensorProto.DataType.Name(v.type.tensor_type.elem_type), [dd.dim_param or dd.dim_value for dd in v.type.tensor_type.shape.dim]) for v in vs]
    print(f"== {os.path.basename(p)}  {os.path.getsize(p)/1e6:.2f} MB  params={nparams/1e6:.2f}M  opset={[ (o.domain or 'ai.onnx', o.version) for o in m.opset_import]}  ir={m.ir_version} producer={m.producer_name} {m.producer_version}")
    print("  in :", sig(m.graph.input))
    print("  out:", sig(m.graph.output))
    print("  init dtypes:", dict(dtypes))
    print("  ops:", dict(ops.most_common()))
