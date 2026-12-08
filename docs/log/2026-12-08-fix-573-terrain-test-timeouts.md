# Fix SwiftShader CI Timeouts in `terrain/pass.browser.test.ts` (#573)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Date:** 2026-12-08
- **Issue:** Closes `#573`

## Root Cause

Under concurrent Linux SwiftShader CI (`turbo --concurrency=3`), two long-running `TerrainPass (WebGPU)` tests timed out (`48125966039`, `48125884215`, `48126407580`, `48126515516`):
- `streams tiles via JobPool across a 2 m -> 50 km -> 2 m fly path with zero cracks or holes` (`120_000 ms` limit across 9 full altitude settle/capture stops)
- `draws identical terrain across ts = 0 and halfway round a great ring (9.6e11 m)` (`90_000 ms` limit when prior SwiftShader run took `73.1 s`, with `settleTerrain` capped at `90_000 ms`)

## Changes

- `packages/render/src/terrain/pass.browser.test.ts`:
  - Raised `settleTerrain` default `maxMs` from `90_000` to `150_000`.
  - Raised the 9-stop fly-path test timeout from `120_000` to `240_000`.
  - Raised the great-ring seam vs far floating-origin test timeout from `90_000` to `180_000`.
  - All correctness, crack, height-probe, and pixel assertions remain unchanged.

## Checks

- `pnpm exec biome check packages/render/src/terrain/pass.browser.test.ts`: `0` errors.
- `pnpm --filter @arcward/render typecheck`: passes.
- `node tools/check/src/cli.ts`: passes.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/pass.browser.test.ts`: **17/17 tests pass in `4.75 s` (`7.49 s` total)** on Apple Metal 3 (`fly path` `2.18 s`, `great-ring seam` `1.32 s`, `golden 8/9216`, `seam 20/9216`, `CPU total 0.168 ms / terrainPass 0.143 ms`).
