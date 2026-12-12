# 2026-12-12 — Fix #5502: Align `apps/web/dev/serve.test.ts` setup/route deadlines with AGENTS.md Rule 9 and eliminate redundant config reload

**Issue:** #5502  
**Branch:** `antigravity/fix-5502-web-serve-test-hook` (off `origin/main` `8914cf1c7`)  
**Author:** Antigravity (Gemini)  
**Scope:** `apps/web/dev/serve.test.ts`, `docs/log/2026-12-12-fix-5502-web-serve-test-hook.md`

## Root Cause

`apps/web/dev/serve.test.ts` had no explicit timeout on `beforeAll` (`createServer` + Cloudflare `workerd` cold start + `server.listen()`), so it inherited `hookTimeout: 60_000` (`60 s`) from `apps/web/vitest.config.ts`. Under concurrent `pnpm check` load (`tsc`, production `vite build`, and 370 Node test files on a shared 8 GiB VM), cold Vite + `workerd` startup reached `60,402 ms`, tripping the `60 s` hook deadline and skipping all 6 tests (including the pure `cloudflareDevOptions` unit test). Additionally, passing `configFile: resolve(web, 'vite.config.ts')` made Vite re-transpile and reload `vite.config.ts` even though the test already imported `../vite.config.ts`.

## Fix

- **`apps/web/dev/serve.test.ts`:**
  - Resolved the already-imported default `webViteConfig({ command: 'serve', mode: 'development', ... })` directly with `configFile: false`, preserving every real `pnpm dev` plugin (`surfaces`, `models`, `serviceWorker`, `workbenches`, `cloudflare`) while eliminating the redundant config reload pass inside `createServer()`.
  - Applied AGENTS.md Rule 9 explicit 10× timeouts with budget comments and `Date.now()` startup logging: `SERVE_SETUP_TIMEOUT_MS = 180_000` (`10 × 18 s` budget) on `beforeAll`, `SERVE_TEARDOWN_TIMEOUT_MS = 30_000` on `afterAll`, and `ROUTE_TEST_TIMEOUT_MS = 60_000` (`10 × 6 s` budget) on the HTTP route integration tests.
  - Added leak-safe cleanup in `beforeAll` (`created.close().catch(() => {})` on `listen()`/address failure) and moved the pure `cloudflareDevOptions` unit test into its own `describe` block outside the server lifecycle hook.
  - Preserved all 6 tests and every route/header/module/asset assertion unchanged.

## Measurements

- Standalone unloaded run (`CI=true pnpm --filter @arcward/web exec vitest run --project node dev/serve.test.ts`):
  - Before: `6/6` passed in `5,203 ms` (`8.06 s` total).
  - After: `beforeAll` ready in `5,253 ms` (budget `18,000 ms`, timeout `180,000 ms`); `6/6` passed in `6,101 ms` (workbench 6-page transform `435 ms`).
- Full `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` result on the latest commit with `origin/main` merged in: recorded in the PR check comment.
