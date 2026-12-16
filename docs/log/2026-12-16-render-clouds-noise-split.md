# Task log: `#7054` — Modularize `packages/render/src/clouds/noise.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7054` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-clouds-noise-split-7054` (merged `origin/main@e329b8041`)

## Summary

Split `packages/render/src/clouds/noise.ts` (931 LOC) into a strictly acyclic three-module layout (`noise-wgsl.ts`, `noise-volumes.ts`, `noise.ts`) with zero `performance.now()` calls, identical public exports, and bit-for-bit identical WGSL compute shader outputs, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-931` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/clouds/noise-wgsl.ts` | Cloud noise constants, `CloudNoiseVolumeFormat`, `CLOUD_NOISE_BAKE_WGSL`, `CLOUD_WEATHER_WGSL`, `buildCloudNoiseBakeWgsl` | 445 |
| `packages/render/src/clouds/noise-volumes.ts` | Device-scoped reference-counted 3D baked noise volume cache (`acquireBakedVolumes`, `releaseBakedVolumes`, GPU compute/texture flags) | 201 |
| `packages/render/src/clouds/noise.ts` | `CloudNoise` weather & volume facade, `CloudNoiseOptions`, `WeatherUpdateInput`, and public re-exports | 314 |
| `packages/render/src/clouds/noise-split.test.ts` | Node parity & invariant locks (`<= 600` LOC, `0` `performance.now()`, acyclic DAG, export/method parity, WGSL SHA-256 locks) | 86 |

## Invariants preserved

- **WGSL SHA-256 parity:**
  - `CLOUD_NOISE_BAKE_WGSL` (`rgba8unorm`): `fa242cf65cf5dc00cbdc77603226d524f52a999de7f3e447c94dd21f9c83913b`
  - `buildCloudNoiseBakeWgsl('r8unorm')`: `60a35f0119c886d10825d6cbe44f8ca3e036222ca0d4e01205105ffc64bb21bd`
  - `CLOUD_WEATHER_WGSL`: `eccf63512e237678a66c65ac21bab4df37807a04d2e858e3ebe7daa960108c4c`
- **Public API parity:** All exports (`CloudNoise`, `CloudNoiseOptions`, `WeatherUpdateInput`, `CloudNoiseVolumeFormat`, `CLOUD_SHAPE_SIZE`, `CLOUD_DETAIL_SIZE`, `CLOUD_WEATHER_SIZE`, `CLOUD_NOISE_BAKE_WGSL`, `CLOUD_WEATHER_WGSL`, `buildCloudNoiseBakeWgsl`) preserved from `packages/render/src/clouds/noise.ts`.
- **Zero-alloc steady state & resource lifecycle:** `CloudNoise.updateWeather()` reuses `#weatherF32`/`#weatherU32`/`#weatherPassDesc` without per-frame allocations, and `acquireBakedVolumes`/`releaseBakedVolumes` preserve per-device reference-counted 3D textures and `r8unorm` -> `rgba8unorm` fallback.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/clouds/noise*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed (`Checked 7 files in 41ms`)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/` — `8 passed (8)` (`70 passed (70)` in `1.13s`)
- `env -u CI pnpm check --strict --browser=none` — `pnpm check passed on 672d454ae in 44 s` (`repo checks` `24/24` in `2.9 s`, `10/10` tasks in `40.6 s`, `@arcward/tool-check:test:node` `33/33` `242/242`, `@arcward/render:test:node` `349/349` `2,550/2,550`, `@arcward/web:test:node` `497/497` `2,973/2,973`, `0` Chromium)

### Stage-2 (with `[chromium-slot GRANTED]`, `origin/main@e329b8041`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test head `7057b6036`:
  - `repo checks`: passed in `4.8 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `48.3 s`, `bundle-budget: passed`
  - `@arcward/render:test:browser`: `180 passed | 1 skipped (182)`, `565 passed | 1 skipped (567)` (`src/resolve/reactive.browser.test.ts` failed under load, then passed alone on `7057b6036`: `2/2` in `1.44s`, `delta=-0.0963 ms`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `7057b6036` — `17 passed (17)` in `39.06s` (`7/7` `apple · metal-3` visual refs):
  - `ref-first-light`: `0.02%` changed (`14/57600` px, mean Δ=`0.18`, `155ms+2165ms`, `apple · metal-3`)
  - `ref-from-the-ridge`: `1.24%` changed (`717/57600` px, mean Δ=`0.67`, `145ms+2092ms`, `apple · metal-3`)
  - `ref-high-day`: `0.54%` changed (`311/57600` px, mean Δ=`3.33`, `189ms+12445ms`, `apple · metal-3`)
  - `ref-into-the-ground`: `0.03%` changed (`15/57600` px, mean Δ=`3.61`, `209ms+2139ms`, `apple · metal-3`)
  - `ref-into-the-star`: `0.17%` changed (`100/57600` px, mean Δ=`0.26`, `158ms+2129ms`, `apple · metal-3`)
  - `ref-long-dusk`: `0.04%` changed (`23/57600` px, mean Δ=`0.18`, `156ms+2169ms`, `apple · metal-3`)
  - `ref-under-the-plate`: `0.26%` changed (`148/57600` px, mean Δ=`1.07`, `245ms+3320ms`, `apple · metal-3`)
- Final exact-head `pnpm check` run after committing this log update (code/test tree identical to `7057b6036`).
