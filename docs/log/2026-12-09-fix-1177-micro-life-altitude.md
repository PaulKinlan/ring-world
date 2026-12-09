# 2026-12-09 — Fix #1177: Micro-life altitude fade & crisp billboard sizing

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Issue:** `#1177`
- **Branch:** `antigravity/fix-1177-micro-life-altitude`

## Problem

Live production screenshots at high altitude (`ba-bil · 837 m`, `03-kulnon-520m.png`) showed scattered bright white blurry pollen/debris ovals floating across the foreground sky/ocean:

1. `MicroLifePass` had no altitude attenuation, so it drew full-density surface pollen and wind-blown leaves even at 520 m – 12 km altitude or underwater.
2. Recent visibility tuning (`#1058`) brought `nearFade` in to `0.45..1.6 m` and expanded debris billboards (`0.068..0.130 m × 1.75`), causing particles ~1 m from the camera lens to project as large blurry white blotches.

## Changes

- `packages/render/src/micro-life/config.ts`:
  - Added `MICRO_LIFE_ALT_FADE_START_M = 180` and `MICRO_LIFE_ALT_FADE_END_M = 420`.
  - Extended `computeMicroLifeBlendInto` with optional `altitudeM = 0` parameter applying `smoothstep(-0.5, -0.05, altitudeM) * (1 - smoothstep(180, 420, altitudeM))`. At sea level (`altitudeM >= 0`), attenuation is `1.0`; underwater (`<= -0.5 m`) and at high altitude (`>= 420 m`), all species densities reach `0` and trigger the pass's existing zero-draw fast path.
- `packages/render/src/micro-life/pass.ts`:
  - Passed `ov?.altitudeM ?? ctx.view.h` into `computeMicroLifeBlendInto` and added optional `altitudeM?: number` to `MicroLifeDebugOverride`.
- `packages/render/src/micro-life/micro-life.wgsl`:
  - Restored comfortable `nearFade = smoothstep(1.2, 3.2, dist)` so close particles do not bloom into lens-blocking blobs.
  - Tuned daylight mote/leaf billboard sizes (`pollen: 0.018..0.036 m`, `debris: 0.032..0.060 m`, leaf aspect `1.55 × 0.55`, `firefly: 0.048..0.084 m`) and balanced luminance gains (`pollen: 0.85`, `debris: 0.78`) for crisp ground-level readability without sky glare.
- `packages/render/src/micro-life/config.test.ts` & `packages/render/src/micro-life/pass.test.ts`:
  - Added unit tests covering altitude attenuation (`0 m`, `180 m`, `300 m`, `420 m`, `520 m`, `-2 m`) and verifying that `MicroLifePass.encode` skips rendering (`0` draw calls, `0` render passes, `lastInstanceCount === 0`) at `520 m` and `-2 m`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/micro-life/config.test.ts src/micro-life/pass.test.ts`: PASS (`9/9` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/micro-life/pass.browser.test.ts`: PASS (`3/3` tests on Apple Metal 3; warm frame CPU `0.115 ms`, budget `0.5 ms`)
