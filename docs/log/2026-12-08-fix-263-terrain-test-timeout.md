# 2026-12-08 — Fix #263 (`main-red`): raise SwiftShader timeouts in `terrain/pass.browser.test.ts`

- **Author:** Antigravity (Gemini 4 Neon High)
- **Issue:** #263 (`main is red: the Main workflow failed at ada8df1`, run `48006455244`)

## Cause

In `Main` run `48006455244`, 74/75 Turbo tasks passed and 105/106 tests in `@arcward/render` passed; only `packages/render/src/terrain/pass.browser.test.ts:230` (`streams tiles via JobPool across a 2 m -> 50 km -> 2 m fly path with zero cracks or holes`) hit its hardcoded `45_000 ms` test timeout while sharing the 2-vCPU CI SwiftShader Chromium instance with `src/atmosphere/pass.browser.test.ts` (6 tests, `51,915 ms`).

## What changed

- **`packages/render/src/terrain/pass.browser.test.ts`**:
  - Raised the 9-altitude fly-path test timeout from `45_000 ms` to `120_000 ms` and the 2-stop great-ring seam test timeout from `45_000 ms` to `90_000 ms`.
  - Raised `settleTerrain()` default `maxMs` from `20_000 ms` to `45_000 ms` (clamping `waitUntil` to `end`) and `waitFor()` default from `10_000 ms` to `20_000 ms` (matching `#222`).
  - Kept all 9 altitudes, zero-crack checks, depth-probe assertions, and `maxInFlightPerWorker: 2` / `200 ms` drain cadence intact.

## Verification

- `pnpm --filter @arcward/render test`: **26/26 files, 107/107 tests passed** (14.20 s).
- `pnpm --filter @arcward/render exec vitest run src/terrain/pass.browser.test.ts`: **7/7 passed** (6.11 s; fly path `2,776 ms`, `uploaded=403`, `tiles/s=145.3`, `meanReqToVis=204.3 ms`; great-ring seam `1,705 ms`, `0/9216` diff; CPU `0.432 ms`).
- `pnpm --filter @arcward/render typecheck`, `pnpm biome check`, `node tools/check/src/cli.ts`: all passed.
