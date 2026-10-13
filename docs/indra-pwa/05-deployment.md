# Deployment: Cloudflare Workers Builds + R2

The lab is **one Cloudflare Worker** named `ocr-lab`. It serves the PWA from
static assets (`apps/web/dist`) and model files from the R2 bucket
`indra-lab-packs` at `/packs/*`, on the same origin. Cloudflare's GitHub
integration (Workers Builds) builds and deploys on every push. GitHub Actions
only runs tests and needs no Cloudflare secrets.

## One-time setup (dashboard, ~5 minutes)

1. **Create the R2 bucket.** Dashboard → R2 Object Storage → *Create bucket* →
   name `indra-lab-packs`, location *Automatic*. Leave it private: no public
   access or custom domain is needed, because the Worker reads it through its
   binding.
   - R2 must be enabled on the account first. That needs a payment method, but
     the free tier (10 GB storage, free egress) covers this lab many times over.
2. **Connect the repo.** Dashboard → Workers & Pages → *Create* → *Import a
   repository* → `shubhs650/OCR_lab`.
   - Project name: **`ocr-lab`**. It must equal `name` in `wrangler.jsonc`, or
     the build fails.
   - Production branch: `main`.
   - Build command: `pnpm run build`
   - Deploy command: `npx wrangler deploy`
   - Non-production branch deploy command: `npx wrangler versions upload`
     (gives every branch a preview URL)
   - Root directory: `/` (the default)
   - Workers Builds installs dependencies itself (pnpm, from `pnpm-lock.yaml`;
     Node from `.node-version`).
3. In the Worker's *Settings*, turn on **Preview URLs** if you want a URL per
   branch, e.g. for `claude/indra-ocr-pwa-prototype-kv8hg0` before it is merged.

No files need uploading to R2. The first request for each model file makes the
Worker fetch it from the pinned Hugging Face commit (`d7c839c8`), and R2 checks
its sha256 on write. That costs about one second, once per file, ever.
Everything after that is served from R2 with
`Cache-Control: immutable`.

## Checking a deployment

```bash
BASE=https://ocr-lab.<your-subdomain>.workers.dev
curl -sI $BASE/ | grep -i cross-origin           # COOP/COEP present
curl -s  $BASE/packs/manifest.json | head -c 200 # pack manifest
curl -sI $BASE/packs/indra/v3.1/det.onnx         # 200, 389948 bytes (first call pulls into R2)
```

Then in a desktop Chrome or Edge: open the site, then *Make available offline* →
*Download* (core pack, 8.5 MB). The badge turns *● Offline-ready*. Turn the
network off (DevTools → Network → Offline) and reload: the app still loads, and
the models are served from the browser cache. *Install app* (address bar icon)
adds it as a desktop app that can open PDFs from the file manager.

## Local equivalents

| | Command |
|---|---|
| Dev server (hot reload, no R2) | `pnpm dev` |
| Production-like (Worker + local R2 simulation in `.wrangler/`) | `pnpm preview` → http://localhost:8787 |
| Browser tests against that | `pnpm e2e` (`E2E_NETWORK=1` also pulls models from Hugging Face) |
| Manual deploy (needs `wrangler login`) | `pnpm deploy` |

## Limits that shaped the design

- Static assets: max 25 MiB per file. The CPU onnxruntime-web WASM (13.6 MB) fits;
  the WebGPU build (27 MB) does not, so it will be served from R2 as a pack (S9).
- `/packs/*` responses are immutable, because paths include the version.
  `/packs/manifest.json` is `no-cache`.
- Security headers are identical on assets (`apps/web/public/_headers`) and
  Worker responses (`edge/src/headers.ts`). A unit test keeps them in sync.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Build log: worker name mismatch | The project name in the dashboard ≠ `ocr-lab`. Rename one of them |
| Deploy fails: R2 bucket `indra-lab-packs` not found | Create the bucket (step 1) |
| `/packs/...` returns 502 "could not fetch" | Hugging Face unreachable, or the file changed upstream (size/sha256 mismatch: the manifest pin protects you). Retry, or check the Worker logs (observability is on) |
| `crossOriginIsolated` is false | A proxy or extension stripped COOP/COEP. Check the headers with curl |
| Old version after deploy | The service worker shows "A new version is ready → Reload" |
