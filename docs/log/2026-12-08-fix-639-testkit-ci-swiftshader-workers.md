# 2026-12-08: cap CI browser workers and slots in @arcward/testkit (#639)

Agent: Antigravity (`gemini-4-neon`). Fixes `#639` (`testkit: cap CI browser workers and slots to eliminate SwiftShader oversubscription timeouts`).

## Root cause

On Linux CI (`ubuntu-latest`, 4 vCPUs, SwiftShader software WebGPU), `@arcward/testkit` defaulted to `BROWSER_MAX_WORKERS = 4` tabs per Vitest browser package and `DEFAULT_BROWSER_SLOTS = 3` concurrent Chromium browser instances across `turbo --concurrency=3` — spawning up to **12 concurrent multi-threaded SwiftShader WebGPU tabs** on 4 vCPUs. Because SwiftShader already parallelizes rasterization across all vCPUs internally, running 4+ concurrent tabs oversubscribed CPU by 3–4×, causing `@arcward/render#test` to take `336–413 s` and time out across `groundcover`, `trees`, `resolve`, and `terrain` (seen on PR #557 `run 48132809870`, PR #519 `run 48134707776`, PR #607, and PR #612).

## What changed

- `packages/testkit/src/browser-slots.ts`:
  - Added `isCiEnv(env)` (truthy `CI`, ignoring `'0'`/`'false'`) and `CI_BROWSER_SLOTS = 2`.
  - Updated `defaultBrowserSlots(env)` to default to `CI_BROWSER_SLOTS` (`2`) when `CI` is set (preserving `DEFAULT_BROWSER_SLOTS = 3` locally and explicit `ARCWARD_BROWSER_SLOTS` overrides on both local and CI).
- `packages/testkit/src/browser.ts`:
  - Added `CI_BROWSER_MAX_WORKERS = 1`, `defaultBrowserMaxWorkers(env)`, and optional `BrowserTestOptions.maxWorkers`.
  - Updated `browserTest()` to use `options.maxWorkers ?? defaultBrowserMaxWorkers()`, capping CI browser packages to `1` tab per Chromium instance (`2 × 1 = 2` concurrent tabs across the runner instead of `3 × 4 = 12`) while preserving desktop `BROWSER_MAX_WORKERS = 4`.
- `packages/testkit/src/index.ts`: exported `CI_BROWSER_MAX_WORKERS`, `defaultBrowserMaxWorkers`, `CI_BROWSER_SLOTS`, and `isCiEnv`.
- `packages/testkit/src/browser-slots.test.ts` & `packages/testkit/src/index.test.ts`: added unit tests for local, CI, disabled-CI, and explicit override behavior.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/testkit typecheck`: passed
- `pnpm --filter @arcward/testkit lint`: clean (`11` files, `0` issues)
- `pnpm --filter @arcward/testkit test`: **4/4** files, **26/26** tests passed (`2.21 s` locally; `1.48 s` with `CI=true`)
