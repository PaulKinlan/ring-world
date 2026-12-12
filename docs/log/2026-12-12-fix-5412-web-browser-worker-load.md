# 2026-12-12 — Fix #5412: Eliminate Vitest 60 s Browser Connect Timeouts Under `@arcward/web` Multi-Worker Load

- **Issue:** #5412 (`web/test:browser: intermittent 'Cannot connect to the server in 60 seconds' in Vitest browser orchestrator under 4-worker load`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5412-web-browser-worker-load`

## Root Cause

Two compounding issues caused intermittent `Cannot connect to the server in 60 seconds` failures when running `@arcward/web:test:browser` on desktop hosts (without `CI=true`):

1. **Vitest 5.1.1 browser-side 60 s timers ignore `browser.connectTimeout` (`90_000`):**
   - `packages/testkit/src/browser.ts` sets `browser.connectTimeout = BROWSER_CONNECT_TIMEOUT_MS` (`90_000`), which only configures Vitest's server-side timer.
   - Inside `@vitest/browser/dist/client.js` (served unbundled because `@vitest/browser/client` is excluded from Vite `optimizeDeps`), Vitest hardcodes `const connectTimeout = 6e4;` for the tester iframe's WebSocket `open` handshake, rejecting with `Cannot connect to the server in 60 seconds`.
   - Inside `@vitest/browser/dist/client/__vitest_browser__/orchestrator-*.js`, `getIframeTimeout()` defaults to `Number(getConfig().env.VITEST_BROWSER_IFRAME_TIMEOUT) || 6e4` unless `VITEST_BROWSER_IFRAME_TIMEOUT` is supplied in `test.env`.
2. **Multi-tab contention on `@arcward/web`'s 127-file / 2,840-module browser suite:**
   - Without `CI=true`, `apps/web/vitest.config.ts` inherited `BROWSER_MAX_WORKERS = 4`, saturating Vite's single-threaded dev server and Chromium's WebGPU + dual-worker (`sim` + `render`) pool.
   - Measured on macOS Metal 3: running `apps/web` `chromium-isolated` with `ARCWARD_BROWSER_WORKERS=2` failed `src/skeleton/walk-mechanics.browser.test.ts` on 2/2 runs (`60.03 s` cold, `104.83 s` warm — slower than serial!) due to concurrent dual-worker WebGPU boot contention, whereas serial execution (`maxWorkers = 1`) passed `127/127` files in `~87 s` (`129.7 s` total including all `22` copy-fallback files) with zero flakes.

## Changes

- `packages/testkit/src/browser.ts`:
  - Added `maxWorkersCap?: number` to `BrowserTestOptions` so heavy packages can cap default desktop browser workers through `resolveBrowserParallelism` without bypassing `CI=true` / software-GPU throttling or `ARCWARD_BROWSER_WORKERS` overrides.
  - Set `env.VITEST_BROWSER_IFRAME_TIMEOUT` on the Chromium browser project to `BROWSER_CONNECT_TIMEOUT_MS` (`90_000`, honoring valid user overrides).
  - Added `patchVitestBrowserClientConnectTimeout` and an internal pre-transform Vite plugin (`arcward-vitest-browser-connect-timeout`, attached only when `!nodeOnly`) to align `@vitest/browser/dist/client.js`'s hardcoded `const connectTimeout = 6e4;` with `BROWSER_CONNECT_TIMEOUT_MS` (no-op if a future Vitest version reads `browser.connectTimeout` natively).
- `packages/testkit/src/browser-parallelism.ts`:
  - Return `reason: 'default'` (instead of `'ci'`) when `defaultMaxWorkers <= 1` on non-CI hosts.
- `packages/testkit/src/index.ts`:
  - Exported `patchVitestBrowserClientConnectTimeout`.
- `apps/web/vitest.config.ts` and `apps/web/vitest.copy.config.ts`:
  - Passed `maxWorkersCap: 1` to `browserTest(...)` so `@arcward/web` runs Chromium browser tests serially by default on desktop as well as CI (still overridable via `ARCWARD_BROWSER_WORKERS`).
- `packages/testkit/src/index.test.ts` and `packages/testkit/src/browser-parallelism.test.ts`:
  - Added unit tests for `maxWorkersCap`, `VITEST_BROWSER_IFRAME_TIMEOUT`, `patchVitestBrowserClientConnectTimeout`, the Vite transform plugin (POSIX/Windows/query paths + `ARCWARD_NODE_ONLY=1` omission), and `defaultMaxWorkers: 1` reason reporting.

## Verification

- `pnpm exec biome check ...` on all 7 modified files — passed (0 errors).
- `pnpm --filter @arcward/testkit run typecheck` and `pnpm --filter @arcward/testkit run test:node` — 6 files, 41/41 tests passed in 1.09 s.
- `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on latest commit with `origin/main` merged in.
