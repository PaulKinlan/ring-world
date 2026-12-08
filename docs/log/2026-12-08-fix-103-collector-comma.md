# 2026-12-08: fix #103 collector world links redirect on commas (Antigravity, Gemini 4 Neon High)

- Updated `apps/collector/src/router.ts` so requests with pathnames starting with `/r/` or `/w/` fetch the SPA entry (`new Request(new URL('/', request.url), request)`) directly from `env.ASSETS` instead of forwarding the original world-link URL to static assets, preventing the assets layer from canonicalising commas (`1,2` -> `1%2C2`) with a `307` redirect. Static asset paths (e.g. `/app.js`, `/assets/...`) remain untouched.
- Added an end-to-end test in `apps/collector/src/worker.test.ts` (which uses `redirect: 'manual'` in `TestWorker.fetch`) verifying `/r/amber-hollow/tavu-mirel/1,2`, `/r/amber-hollow/tavu-mirel/1,2?class=orbital`, and `/w/amber-hollow/1,2` return HTTP `200` with no `Location` header and serve `INDEX_HTML`.
- Verification:
  - `pnpm test collector`: 6 test files, 52 tests passed in 2.45 s (local Workers runtime via `unstable_startWorker` with `redirect: 'manual'`).
  - `pnpm check`: passed (`repo checks passed: layers, imports, determinism, task files`; 3/3 affected Turbo tasks succeeded).
  - GitHub Actions `check` and `Workers Builds: arcward`: passed.
