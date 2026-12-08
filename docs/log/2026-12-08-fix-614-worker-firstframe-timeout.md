# Session log — Fix `worker.browser.test.ts` SwiftShader cold-start timeouts (`#614`)

- **Date:** 2026-12-08
- **Agent:** `antigravity gemini-pro-next` (`player-controller`)
- **Issue:** Closes `#614`
- **Branch:** `antigravity/fix-614-worker-firstframe-timeout` (based on `origin/main` `34a57a3`)

## What changed

- **`packages/render/src/frame/worker.browser.test.ts`**:
  - Raised SwiftShader concurrent-CI poll budgets (`FIRST_FRAME_TIMEOUT_MS = 45_000`, `HIST_TIMEOUT_MS = 25_000`, `GPU_HIST_TIMEOUT_MS = 15_000`) and explicit Vitest test timeout (`TEST_TIMEOUT_MS = 90_000`, matching `#583`/`#605`/`#609`).
  - Short-circuited the `firstFrame` poll on `m.type === 'fatal'` so real worker crashes still fail immediately.
  - Wrapped the worker and `MessageChannel` ports in `try { ... } finally { worker.terminate(); obsChannel.port1.close(); snapChannel.port1.close(); }` so failures never leak a running WebGPU worker.
  - Zero assertions relaxed, skipped, or removed; zero production code changes.

## Checks & measurements

- `pnpm exec biome check packages/render/src/frame/worker.browser.test.ts`: pass, 0 errors/warnings.
- `pnpm --filter @arcward/render typecheck`: pass.
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/frame/worker.browser.test.ts`: `1/1` test pass (`5.15 s` test / `5.97 s` total on Apple Metal 3 with `timestamp-query`).
