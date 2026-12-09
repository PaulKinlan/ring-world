# 2026-12-09 — Harden `web/thermals` timer/clock, degenerate ring, async warmup & teardown guards (#2006)

- **Agent:** `antigravity gemini-4-neon` (`@water-border`)
- **Issue:** `#2006`
- **Branch:** `antigravity/fix-2006-web-thermals-guards`

## What changed

1. **`apps/web/src/thermals/boot.ts`**
   - Sanitized `opts.intervalMs` into finite `[20, 60_000]` (falling back to `THERMALS_SAMPLE_MS = 100` on `NaN`/`Infinity` so `setInterval` never spins at `0 ms` or overflows 32-bit ms).
   - Replaced `prevSampleMs > 0` with `hasPrevSampleMs` + `safeNowMs(nowMs)` so deterministic clocks starting at `0 ms` compute the first interval accurately and `NaN`/throwing clocks never poison subsequent `dtS` calculations.
   - Added `safeHorizontalDist()` and `safeGravityG()` guarding degenerate `spec.circumferenceM <= 0` / non-finite `gravityG` so column/ground cache refreshes cannot stall on `NaN > dist`.
   - Guarded `shouldIgnoreThermalsHotkey()` against nullish `e`/`doc` and `offRingChange` against missing `next?.spec`.
   - Wrapped `startProgressiveWarm` async IIFE, `getGroundHeightM()`/`heightAt()`, and every `stop()` teardown step (`clearInterval`, `offView`, `offRepairs`, `offRingChange`, `removeEventListener`, `dispatchEvent`) in `try/catch` (`safeCall`).
2. **`apps/web/src/thermals/boot.test.ts`**
   - Added unit regression coverage for nullish hotkey args, `intervalMs = NaN`, `tMs = 0` initial timestamp, `NaN`/throwing `nowMs`, throwing `getGroundHeightM`, missing `next.spec`, degenerate `circumferenceM`/`gravityG`, and throwing `offRingChange` disposer in `stop()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit` browser + node).
- `pnpm --filter @arcward/web exec biome check src/thermals`: PASS (`2` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/web exec vitest run --project node src/thermals/boot.test.ts`: **1/1 file, 5/5 tests PASS** (`310 ms`, `stationary sampleNow = 3.10 us/call` vs `50 us` budget).
