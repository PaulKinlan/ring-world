# 2026-12-10 — `@arcward/perfkit` + `@arcward/tool-bench` runner, baseline & flash-analyzer hardening

- **Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-perfkit-bench-hardening`
- **Scope:**
  - `packages/perfkit/src/perf.ts`
  - `packages/perfkit/src/perf.test.ts`
  - `tools/bench/src/args.ts`
  - `tools/bench/src/args.test.ts`
  - `tools/bench/src/cli.ts`
  - `tools/bench/src/flash.ts`
  - `tools/bench/src/flash.test.ts`
  - `tools/bench/src/runner.ts`
  - `tools/bench/src/runner.test.ts`
  - `tools/bench/src/static-asset.ts`

## What changed

1. **`@arcward/perfkit` (`packages/perfkit/src/perf.ts`):**
   - Guarded `measureBudget(fn, options)` against array `options` and prototype-inherited option keys via `!Array.isArray` and `Object.hasOwn` on `rounds`, `warmups`, `pauseMs`, `now`, `cpuRef`, and `pause`.

2. **`@arcward/tool-bench` (`tools/bench/src/{args,cli,flash,runner,static-asset}.ts`):**
   - **`cli.ts`:** Hardened `resolveBaselinePath` against path-traversal bare names (`../escape`, `sub/name`, NUL bytes, empty/whitespace) so bare baseline names stay strictly inside `outDir`, and wrapped `JSON.parse` in `readBaselineBeforeSave` with clear file-path error context.
   - **`runner.ts`:** Trimmed `executablePath` / `channel` in `browserLaunchOptions` so whitespace-only `ARCWARD_CHROMIUM` falls back to native `channel: 'chromium'` on macOS; clamped `awaitWithTimeout` to `MAX_TIMEOUT_MS = 2_147_483_647` so huge durations cannot overflow Node's 32-bit `setTimeout` and fire immediately; omitted non-finite/non-positive `durationS` from `buildRunnerUrl`; guarded nullish reports, non-array `errors`, and non-finite `firstFrameMs` in `assertHealthySceneReport` and `validateShotReady`.
   - **`flash.ts`:** Added `Number.isSafeInteger(safeW * safeH * 4)` pixel-buffer overflow guard in `summarizeRgbaFrameGrid`; updated `analyzeFlashSequence` to compute `cellCount` across both `cellLuminance` and `cellRedValues` (fixing missed regional red flashes when `cellLuminance` is empty/shorter) and capped `cellCount <= MAX_FLASH_GRID_CELLS`.
   - **`args.ts`:** Rejected whitespace-only flag values in `takeValue`.
   - **`static-asset.ts`:** Guarded non-string/invalid arguments in `resolveAllowlistedAsset` and added `X-Content-Type-Options: nosniff` on served bench static assets.

## Verification

- `./node_modules/.bin/biome check` (`10` touched files): **10 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/perfkit/tsconfig.json --noEmit` & `tools/bench/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/perfkit`: **1/1 file, 9/9 PASS (`341 ms`)**
- `./node_modules/.bin/vitest run --root tools/bench src/ gpu-checks/`: **10/10 files, 54/54 PASS** (+ `visual/visual.test.ts` unit helpers **13/13 PASS**, incl. `server.test.ts` & `models.test.ts` loopback HTTP tests)
