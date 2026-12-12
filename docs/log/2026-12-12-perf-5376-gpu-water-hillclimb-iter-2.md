# 2026-12-12 — Track B GPU Hill-Climbing Iter 2: `gpu.water` Metal 3 Optimization (`Refs #5376, Refs #4722`)

- **Branch:** `antigravity/perf-5376-gpu-water-hillclimb-iter-2` (base: `origin/main` `dca22b952`)
- **Author:** `[antigravity hydrogen-l-tf-high render-terrain]`
- **Files owned:** `packages/render/src/water/**`, `docs/log/2026-12-12-perf-5376-gpu-water-hillclimb-iter-2.md`
- **Target:** `gpu.water` (baseline `0.423 ms` on `macbook-coastal-high`, `0.420 ms` on `macbook-into-the-ground-high` on `dca22b952`) and `gpu.frame`, with **zero visual regression** (`17/17` `visual.test.ts` parity) and DVFS-normalized `ABBAABBA` verification via `gpu.resolve`.

## Baseline & Bottleneck Analysis

1. `packages/render/src/water/water.wgsl` unconditionally compiled ~65 lines of deep-winter ice reflection, SSR, and specular paths (`waterIceFactorW`, `seasonSnowOnFlat`, a second `sampleSmoothWaterReflection(...)` 4-tap fetch) in every frame (`fs`, `fsPrepass`, `vs`, `vsPrepass`) even when `frame.season.z <= 0.35`.
2. `WaterPass.encode` / `#drawBatches` rendered all wet tile batches (`near` `< 260 m`, `mid` `[260, 1800) m`, `midLitOnly` `>= 1800 m`, and `coarse` `>= 1800 m`) with a single `near` pipeline (`W_HAS_MICRO = 1`, `W_HAS_REFL = 1`, `sceneDepthTex` refraction, caustics, and capillary glint), even though `mid`/`far` fragments skip near-detail work at runtime and tiles `>= 1800 m` lack `prepass.waterSurface` SSR data.

## Implemented Hypotheses (Iteration 2)

- **H1 — Season-specialized `W_HAS_ICE` override (`packages/render/src/water/pass.ts`, `spec-constants.ts`, `water.wgsl`):**
  - Added `prepareFrameUniforms` / `setSeasonLook` hooks on `WaterPass` (defaulting safely to `true` when standalone callers omit `season`).
  - Added `override W_HAS_ICE: bool = true;` guarding `vs`, `vsPrepass`, `fsPrepass`, and `fs` winter ice evaluation so non-winter frames compile dead ice code out statically.
- **H2 — Per-slice lit specialization (`W_HAS_NEAR_DETAIL`, `W_IS_MID_OR_FAR`, `W_HAS_REFL`):**
  - Split `WaterPass` lit draws into contiguous `near` (`< 260 m`), `mid` (`[260, 1800) m`: `W_HAS_MICRO = 0, W_HAS_NEAR_DETAIL = 0, W_IS_MID_OR_FAR = 1`), `far` (`>= 1800 m`: adds `W_HAS_REFL = 0`), and `coarse` prepass slices, sharing pipelines when distance ranges match and using `Map`/`Set` caches keyed by 11-bit lit / 6-bit prepass keys.
  - Extracted WGSL shader composition into `packages/render/src/water/shaders.ts` and specialization/slice-draw helpers into `packages/render/src/water/spec-constants.ts` to keep `packages/render/src/water/pass.ts` (`2405` LOC) under the `2409` LOC allowlist ratchet.

## Verification

- **Off-GPU checks:**
  - `pnpm exec biome check --write packages/render/src/water/` — passed.
  - `pnpm --filter @arcward/render typecheck` — passed.
  - `pnpm --filter @arcward/render exec vitest run --project node src/water/ src/device/pipeline-constants.test.ts` — 6 files, 47/47 passed (including updated specialization assertions and `W_HAS_ICE` / `near`/`mid`/`far` slice unit coverage).
  - Full off-GPU `pnpm check --strict --browser=none` — running next.
- **On-GPU `ABBAABBA` + `17/17` visual parity + chromium-isolated tests:**
  - Queued behind active `[chromium-slot]` / `[gpu-lock]` holders; results will be recorded here once executed.
