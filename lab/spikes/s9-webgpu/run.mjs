// Serve page.html with the models and ort's webgpu bundle from a folder
// (argv[2], e.g. `python3 -m http.server` there on port 8799), open it in the
// sandbox's Chromium with the software WebGPU adapter, print the results and
// the CPU-fallback lines ORT logs.
import { chromium } from '@playwright/test';
const b = await chromium.launch({ args: ['--enable-unsafe-webgpu'] });
const p = await b.newPage();
const logs = [];
p.on('console', (m) => logs.push(m.text()));
await p.goto('http://127.0.0.1:8799/page.html');
await p.waitForFunction(() => window.__results, null, { timeout: 600_000 });
console.log(JSON.stringify(await p.evaluate(() => window.__results), null, 1));
// Per session: the nodes ORT placed on the CPU instead of WebGPU.
const fallback = logs.filter((l) => /force CPU node count|not assigned to the preferred|Node\(s\) placed on|CPU EP/i.test(l));
console.log(`${fallback.length} fallback-related log lines`);
for (const l of fallback) console.log('  ', l.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 400));
await b.close();
