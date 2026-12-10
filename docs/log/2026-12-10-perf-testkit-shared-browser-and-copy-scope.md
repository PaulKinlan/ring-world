# 2026-12-10 — Shared Chromium Server (`ARCWARD_BROWSER_WS_ENDPOINT`), Vite Cache Tuning & Scoped `apps/web` Copy-Fallback Browser Suite

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Branch:** `antigravity/perf-testkit-shared-browser-and-copy-scope`
- **Scope:**
  - `packages/testkit/src/browser.ts`
  - `packages/testkit/src/provider.ts`
  - `packages/testkit/src/index.ts`
  - `packages/testkit/src/index.test.ts`
  - `packages/testkit/src/provider.test.ts`
  - `apps/web/vitest.copy.config.ts`

## Problem
1. Running browser tests across the 14 browser-tested packages cold-launches a brand-new Chromium + Metal GPU process, serializes on the 1-slot `launch-gate` mutex, runs a readiness probe, and destroys Chromium once per package.
2. `browserTest()` shared the default `node_modules/.vite` cache directory across isolated and non-isolated Vitest runs (causing `deps_temp_*` races) and waited for full workspace dependency crawls (`holdUntilCrawlEnd: true`).
3. `apps/web/vitest.copy.config.ts` re-ran all **88** `apps/web` `*.browser.test.ts` files without COOP/COEP isolation, even though **67** of them (`76%`) are pure DOM/CSS/overlay tests that never touch `SharedArrayBuffer`, `crossOriginIsolated`, or Web Workers.

## What Changed
1. **Shared Chromium `BrowserServer` support (`packages/testkit/src/{browser,provider,index}.ts`):**
   - Added `BROWSER_WS_ENDPOINT_ENV` (`ARCWARD_BROWSER_WS_ENDPOINT`) and `resolveBrowserWsEndpoint()` (validating `ws://`/`wss://` URLs with own-property safety) and wired `connectOptions: { wsEndpoint }` inside `browserTest()`.
   - Added `startSharedBrowserServer()` in `provider.ts` so `tools/check/src/run-check.ts` can launch one warm Chromium `BrowserServer` for the duration of a multi-package run.
   - Upgraded `resilientPlaywright` to eagerly connect to `wsEndpoint` (5 s bounded timeout, skipping cold launch / launch-gate / readiness probe) and seamlessly fall back to local `launchFreshBrowser()` if a shared server is unreachable or stale.
2. **Vite browser-test cache, dependency optimization & `nodeIsolate` knob (`packages/testkit/src/browser.ts`):**
   - Set distinct persistent `cacheDir`s (`node_modules/.vite-vitest-isolated` vs `node_modules/.vite-vitest-copy`, overridable via `opts.cacheDir`) and `optimizeDeps: { holdUntilCrawlEnd: false }`.
   - Added `nodeIsolate?: boolean` (default `true` for safety after empirical sweeps caught cross-file global-state leaks in `@arcward/audio` `src/worklets.test.ts:82`, `@arcward/sim`, and `@arcward/worldgen`, while verified packages such as `@arcward/render`, `@arcward/web`, `@arcward/collector`, `@arcward/transport`, `@arcward/ringspec`, and `@arcward/ui` passed 100% under `isolate: false` and can opt in cleanly).
3. **Scoped `apps/web/vitest.copy.config.ts`:**
   - Scoped `include` to the **21** SAB / Worker / SW / App-boot / Render-bridge browser test files (including `src/skeleton/skeleton*.browser.test.ts`, `src/sw.browser.test.ts`, `src/live-presence/net-worker.browser.test.ts`, and `src/audio/world-probe-worker.browser.test.ts`) instead of re-running all 88 files (eliminating **67** redundant Chromium test runs per `apps/web` browser sweep, `-76.1%`).

## Measurements & Verification
- Direct Playwright `startSharedBrowserServer()` client connect+eval+close latency across 3 sequential clients: **`398 ms` -> `239 ms` -> `196 ms`** (vs ~2–4 s cold Chromium + Metal GPU launch per package).
- End-to-end live shared `BrowserServer` run (`ARCWARD_BROWSER_WS_ENDPOINT`) across `@arcward/testkit`, `@arcward/rng`, and `@arcward/ringspec` Chromium suites: **3/3 packages PASS**; warm-cache wall time dropped `24.8 s -> 15.4 s`, `30.5 s -> 10.0 s`, `49.0 s -> 8.7 s` even under concurrent multi-agent load.
- `apps/web/vitest.copy.config.ts` matched test count (`vitest list --filesOnly`): **`88 -> 21` files (`-76.1%`)**.
- Live `@arcward/web:test:browser` under `pnpm check` (shared Chromium server via `ARCWARD_BROWSER_WS_ENDPOINT` + distinct Vite `cacheDir`s + scoped copy config):
  - `chromium-isolated`: **88/88 files, 236/236 tests PASS in `21.13 s`**
  - `vitest.copy.config.ts`: **21/21 files, 70/70 tests PASS in `17.50 s`** (down from `71.79 s` baseline for 85 files — **`4.10×` faster**, `-54.3 s` saved per run)
  - Combined `@arcward/web:test:browser`: **`39.69 s` total** (`109` file runs, `306` tests)
- `packages/testkit`: `biome check` 12 files 0 issues, `tsc` 0 errors, Node tests 3/3 files 31/31 PASS (`690 ms`), Chromium browser test PASS.
- Full `pnpm check` passed on latest commit (17/17 repo checks, 56/56 affected typecheck/lint/test:node/build across 19 packages, 2/2 browser suites `@arcward/testkit` + `@arcward/web`; recorded on PR `#4617`).
