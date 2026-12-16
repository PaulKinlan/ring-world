# Task log: `#7054` — Modularize `packages/render/src/clouds/noise.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7054` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-clouds-noise-split-7054`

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
- `env -u CI pnpm check --strict --browser=none` — running on committed Stage-1 PR head (`0` Chromium)

### Stage-2 (pending `[chromium-slot]`)

- Full exact-head `pnpm check` (`@arcward/render:test:browser`) and `@arcward/tool-bench test:browser` (`17/17` refs) — pending `[chromium-slot GRANTED]`
