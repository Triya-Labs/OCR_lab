// WebAssembly memory accounting for a worker: every Memory created (shared ones
// for WASM threads) or exported by an instance (PDFium, ONNX Runtime) is
// tracked, so the worker can report how much linear memory it holds. WASM memory
// never shrinks: this is what grows when a worker is not recycled. Import this
// module before anything instantiates WASM.

const memories = new Set<WebAssembly.Memory>();

const NativeMemory = WebAssembly.Memory;
function TrackedMemory(this: unknown, desc: WebAssembly.MemoryDescriptor): WebAssembly.Memory {
  const m = new NativeMemory(desc);
  memories.add(m);
  return m;
}
TrackedMemory.prototype = NativeMemory.prototype;
(WebAssembly as { Memory: unknown }).Memory = TrackedMemory;

function track(instance: WebAssembly.Instance): void {
  for (const v of Object.values(instance.exports)) if (v instanceof NativeMemory) memories.add(v);
}

const nativeInstantiate = WebAssembly.instantiate.bind(WebAssembly);
WebAssembly.instantiate = (async (
  src: BufferSource | WebAssembly.Module,
  imports?: WebAssembly.Imports,
) => {
  const r = (await nativeInstantiate(src as BufferSource, imports)) as
    WebAssembly.WebAssemblyInstantiatedSource | WebAssembly.Instance;
  track('instance' in r ? r.instance : r);
  return r;
}) as typeof WebAssembly.instantiate;

if (WebAssembly.instantiateStreaming) {
  const nativeStreaming = WebAssembly.instantiateStreaming.bind(WebAssembly);
  WebAssembly.instantiateStreaming = async (src, imports) => {
    const r = await nativeStreaming(src, imports);
    track(r.instance);
    return r;
  };
}

/** Bytes of WebAssembly linear memory this worker holds. */
export function wasmMemoryBytes(): number {
  let n = 0;
  for (const m of memories) n += m.buffer.byteLength;
  return n;
}
