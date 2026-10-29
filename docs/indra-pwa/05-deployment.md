# Deployment: Cloudflare Workers Builds + R2

The app is **one Cloudflare Worker** named `ocr-lab`. It serves the PWA from
static assets (`apps/web/dist`, about 5 MB) and every large file (ONNX Runtime,
PDFium, Tesseract, the Indra models and the Tesseract languages, 129 MB in all)
from the R2 bucket `indra-lab-packs` at `/packs/*`, on the same origin. Cloudflare's GitHub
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
     (gives every branch a preview URL). The dashboard may propose
     `npx wrangler preview` (Worker Previews, open beta) instead; that works
     too, with the bindings in `wrangler.jsonc`'s `previews` block (previews
     read the production bucket: the Worker never writes to R2).
   - Root directory: `/` (the default)
   - Workers Builds installs dependencies itself (pnpm, from `pnpm-lock.yaml`;
     Node from `.node-version`).
3. In the Worker's *Settings*, turn on **Preview URLs** if you want a URL per
   branch, e.g. for `claude/indra-ocr-pwa-prototype-kv8hg0` before it is merged.

4. **Seed R2, once per pack version.** Recommended: let GitHub Actions do it
   (`.github/workflows/r2-seed.yml`, "Seed R2").
   1. Cloudflare dashboard → *My Profile* → *API Tokens* → *Create Token* →
      *Create Custom Token*: permission **Account → Workers R2 Storage → Edit**,
      account resources: your account. Copy the token.
   2. Cloudflare dashboard → *Workers & Pages* (right column) → copy the
      **Account ID**.
   3. GitHub → the repo → *Settings* → *Secrets and variables* → *Actions* →
      *New repository secret*: `CLOUDFLARE_API_TOKEN` (the token) and
      `CLOUDFLARE_ACCOUNT_ID` (the ID).
   4. GitHub → *Actions* → *Seed R2* → *Run workflow* (or re-run its last run).
      It also runs by itself whenever `packs.json` changes on a pushed branch,
      so new pack versions are in R2 before users need them; without the
      secrets those runs only warn.

   Or from any machine with the repo:

   ```bash
   pnpm install
   pnpm exec wrangler login          # the Cloudflare account that owns the bucket
   pnpm r2:seed --dry-run            # lists the 28 files (129 MB) it would upload
   pnpm r2:seed                      # fetch, verify sha256, upload
   ```

   `pnpm r2:seed` (tools/r2-seed.mjs) fetches each file in
   `packages/packs/src/packs.json` from its pinned upstream into `.cache/models`
   (the Indra models from the Hugging Face commit `a1283c4b`, the runtimes and
   Tesseract data from exact npm versions on jsDelivr), checks its size and
   sha256, and uploads it with `wrangler r2 object put --remote`. Later runs can
   skip what a deployment already serves:
   `pnpm r2:seed --site https://www.ocr-lab.openengtools.com`. Seed **before**
   deploying a commit that changes the manifest: the Worker never fetches from
   Hugging Face or npm, so a file missing from R2 is a 404 (the app shows "could
   not be downloaded" with a retry and a problem report).
5. **Custom domain.** Worker → *Settings* → *Domains & Routes* → *Add* →
   *Custom domain* → `www.ocr-lab.openengtools.com` (the `openengtools.com` zone
   must be on the same Cloudflare account). Cloudflare issues the certificate for
   that exact host itself; a second-level name like this one is *not* covered by
   the zone's universal `*.openengtools.com` certificate, which is why the Worker
   custom domain (not a plain DNS record) is the way to add it. Optionally also
   add `ocr-lab.openengtools.com` and redirect it to `www` (a Redirect Rule).
   The app must be served as its own page, not inside an iframe of another site:
   it needs cross-origin isolation (COOP/COEP) for WASM threads, and its
   `frame-ancestors 'none'` forbids framing. Link to it from openengtools.com.

## Checking a deployment

```bash
BASE=https://ocr-lab.<your-subdomain>.workers.dev
curl -sI $BASE/ | grep -i cross-origin           # COOP/COEP present
curl -s  $BASE/packs/manifest.json | head -c 200 # pack manifest
curl -sI $BASE/packs/indra/v1.1/det.onnx         # 200, 389948 bytes (404: run pnpm r2:seed)
curl -sI $BASE/packs/pdfium@2.15.1/pdfium.wasm    # 200, application/wasm
```

Then in a desktop Chrome or Edge: open the site and open a PDF. The English
engine downloads by itself (41.8 MB for Indra, 11.1 MB for Tesseract), and the
header shows *Works offline*. Turn the
network off (DevTools → Network → Offline) and reload: the app still loads, and
the models are served from the browser cache. *Install app* (address bar icon)
adds it as a desktop app that can open PDFs from the file manager.

## Local equivalents

| | Command |
|---|---|
| Dev server (hot reload, no R2) | `pnpm dev` |
| Production-like (Worker + local R2 simulation in `.wrangler/`) | `pnpm preview` → http://localhost:8787 |
| Browser tests against that | `pnpm e2e` (local R2 seeded by `tools/r2-seed.mjs --local`) |
| Seed the real bucket | `pnpm r2:seed` (needs `wrangler login`) |
| Manual deploy (needs `wrangler login`) | `pnpm deploy` |

## Limits that shaped the design

- Static assets: max 25 MiB per file. Every runtime and model is in R2 anyway
  (S12), so the static assets are only the app shell.
- `/packs/*` responses are immutable, because paths include the version.
  `/packs/manifest.json` is `no-cache`.
- Security headers are identical on assets (`apps/web/public/_headers`) and
  Worker responses (`edge/src/headers.ts`). A unit test keeps them in sync.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Build log: worker name mismatch | The project name in the dashboard ≠ `ocr-lab`. Rename one of them |
| Deploy fails: R2 bucket `indra-lab-packs` not found | Create the bucket (step 1) |
| Branch build: "configuration is missing a `previews` block" | The branch deploy command is `wrangler preview`: keep the `previews` block in `wrangler.jsonc` |
| `/packs/...` returns 404 "is not in R2 yet" | The bucket was not seeded for this manifest: run `pnpm r2:seed` |
| `pnpm r2:seed` fails with a sha256 mismatch | The upstream file changed (the pin protects you): do not upload; check the manifest |
| `crossOriginIsolated` is false | A proxy or extension stripped COOP/COEP. Check the headers with curl |
| Old version after deploy | The service worker shows "A new version is ready → Reload" |
