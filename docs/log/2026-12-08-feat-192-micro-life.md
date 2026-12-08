# 2026-12-08 — GPU-driven local micro-life, dusk fireflies & sunlit pollen pass behind `?flags=micro-life` (#192, PR 2/2)

- **Tool / Model:** `[antigravity auto]`
- **Branch:** `antigravity/feat-192-micro-life`
- **Issue:** `Closes #192` (PR 2/2 — GPU-driven instanced local micro-life & reactive atmosphere behind `?flags=micro-life`, completing `#192` alongside PR 1 `PR #653` `?flags=sky-delighters`)

## What changed

Implemented an instanced WebGPU billboard pass (`MicroLifePass`, `MICRO_LIFE_PASS_ORDER = PASS_ORDER.clouds + 10 = 320`, strictly after `water = 280` / `atmosphere = 300` / `clouds = 310` and strictly before `resolve = 800` / `post = 850`) strictly gated behind `?flags=micro-life` (strictly 7 brand-new files, `0` edits to existing files, `0` `packages/core` edits):

1. `packages/render/src/micro-life/config.ts` — Pure deterministic CPU math (`0` per-frame heap allocations, zero ring-class name branching):
   - `computeCameraWrapInto(absS, u, h, out)`: float64 torus-wrap camera offset in `[0, 1)` over a `48 m × 48 m × 20 m` local volume around the camera so airborne motes stream past the player with sub-millimetre stability even at `10^9 m` along a Great Ring.
   - `computeMicroLifeBlendInto(ring, skyLight, sunVisible, gustStrength, out)`: returns zero across all populations on vacuum rings (`atmosphere.density < 0.03`), scales smoothly with physical atmospheric density, wakes sunlit pollen in daylight, wakes bioluminescent fireflies at twilight/eclipse/night, drives wind-carried debris with gusts, and shifts debris tint toward cool crystalline diamond-dust sparkles on low-luminosity stars (`ring.star.luminositySun`).
   - `particleCountForQuality(quality)`: `192` instances on `low`, `384` instances on `high` (`1` draw call, `0` vertex buffers).
   - `packMicroLifeUniforms(...)`: packs orthonormal camera basis (`camRight`, `camUp`, `camFwd` matching `packages/render/src/frame/camera.ts`) and blend uniforms into `128 B` (`32` floats).
2. `packages/render/src/micro-life/micro-life.wgsl` — Instanced camera-facing billboard vertex + soft radial/elongated fragment shader:
   - Partitioned deterministically by hash (`50%` sunlit pollen with forward Mie scatter, `30%` bioluminescent dusk/night fireflies with lazy figure-eight hover and WCAG-safe `<= 0.55 Hz` `sin^4` glow pulses, `20%` tumbling elongated wind debris / diamond-dust wisps reacting to `frame.wind`).
   - Near/far/vertical smooth fade so particles never pop at volume edges or clip the near plane.
   - Additive HDR output (`one` / `one`) into `SCENE_COLOR_FORMAT` with hardware reversed-Z occlusion (`depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, `depthReadOnly: true`).
3. `packages/render/src/micro-life/pass.ts` — Auto-discovered `RenderPass` (`export const flag = 'micro-life'`, vacuum-ring fast-path `0` draws).
4. `apps/web/src/flags/micro-life.ts` — Auto-discovered feature flag entry documenting `?flags=micro-life`.
5. `packages/render/src/micro-life/{config.test.ts,pass.browser.test.ts}` — Deterministic Node tests (`4/4`) and WebGPU Metal 3 tests (`2/2`).

## Measurements & Verification

- `pnpm exec biome check packages/render/src/micro-life/ apps/web/src/flags/micro-life.ts`: **5 files, 0 errors, 0 warnings**
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck`: **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/micro-life/config.test.ts`: **1/1 file, 4/4 tests PASS (`2 ms` / `110 ms` total)**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web build`: **PASS (`277 ms`)**
- `pnpm --filter @arcward/render exec vitest run src/micro-life/pass.browser.test.ts` (Apple Metal 3, headless Chromium): **1/1 file, 2/2 tests PASS (`143 ms` / `3.70 s` total)**
  - `[micro-life] warm frame CPU median 0.050 ms` (budget `< 0.5 ms`)
  - Vacuum ring fast-path: `lastInstanceCount === 0`, `sumRgb === 0`
  - Atmospheric dusk fireflies & sunlit pollen: `lastInstanceCount === 384`, non-zero HDR energy
  - Reversed-Z near occlusion (`depth = 0.99`): `sumRgb === 0`
