// Does this Chromium expose WebGPU (a software adapter in the sandbox)?
import { chromium } from '@playwright/test';
for (const args of [[], ['--enable-unsafe-webgpu'], ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-angle=swiftshader']]) {
  const b = await chromium.launch({ args });
  const p = await b.newPage();
  await p.goto('http://127.0.0.1:8799/');
  const r = await p.evaluate(async () => {
    if (!('gpu' in navigator)) return 'no navigator.gpu';
    const a = await navigator.gpu.requestAdapter();
    if (!a) return 'no adapter';
    const info = a.info ?? {};
    return `adapter: ${info.vendor} ${info.architecture} ${info.description} fallback=${a.isFallbackAdapter}`;
  });
  console.log(JSON.stringify(args), '->', r);
  await b.close();
}
