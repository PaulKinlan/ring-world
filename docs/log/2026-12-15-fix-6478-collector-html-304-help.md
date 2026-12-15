# 2026-12-15 — fix(collector): HTML 304 CSP/`no-transform` & `/help/*` Worker routing (`#6478`, Refs `#5374, #5609, #6067`)

- **Role:** `[antigravity wave41-builder]`
- **Issue:** `#6478` (`Refs #5374, #5609, #6067`)
- **Branch:** `antigravity/fix-6478-collector-html-304-help`

## Root Causes

1. **HTML `304 Not Modified` responses omitting `Content-Type` bypassed HTML security headers & `no-transform`:**
   - `apps/collector/src/headers.ts` (`withHeaders`) determined HTML responses via `ct.startsWith('text/html')`. When Workers Static Assets or `handlePublicHtmlPage()` (`apps/collector/src/static-assets.ts`) returned `304 Not Modified` with an omitted `Content-Type`, `isHtml` evaluated to `false`, skipping `Content-Security-Policy`, `Trusted-Types`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache`, and `no-transform`.
2. **`/help/*` (`/help/webgpu.html`) bypassed the Worker in `apps/collector/wrangler.jsonc`:**
   - `assets.run_worker_first` omitted `/help/*`, serving `apps/web/public/help/webgpu.html` directly from Static Assets without Worker `withHeaders()` CSP, COOP, COEP, or `no-transform`.

## Changes

- `apps/collector/src/headers.ts`: added `isHtmlDocumentPath(pathname)` so `304 Not Modified` responses with omitted `Content-Type` on HTML document routes (excluding `/_/*`, `/mcp`, `/health`, `/admin/api*`, `/assets/*`, `/og/*`, `day-atlas`, `signal-fires`, `ring-repairs`, and static dot-extension files) receive full HTML headers (`CSP`, `Trusted-Types`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache, no-transform` or existing directives + `no-transform`). Exported `HELP_WEBGPU_COPY_SCRIPT` (scoped to `/help` and `/help/*`) to authorize the `/help/webgpu.html` copy-button inline script by SHA-256 without `'unsafe-inline'`.
- `apps/collector/src/static-assets.ts`: in `handlePublicHtmlPage()`'s `304` branch, set `Content-Type: text/html; charset=utf-8` when absent and `Cache-Control: no-cache, no-transform`.
- `apps/collector/wrangler.jsonc`: added `"/help/*"` to `assets.run_worker_first`.
- `apps/collector/src/{headers,early-hints,router}.test.ts`: added tests verifying `304` HTML vs non-HTML header behavior, `"/help/*"` in `run_worker_first`, `HELP_WEBGPU_COPY_SCRIPT` SHA-256 parity against `apps/web/public/help/webgpu.html`, and end-to-end `/help/webgpu.html` + `/benchmarks` `304` header responses.

## Verification

- Stage 1 off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`) recorded on the PR.
