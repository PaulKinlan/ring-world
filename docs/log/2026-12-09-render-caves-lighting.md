# 2026-12-09 — render-caves-lighting (#1312)

Tool / model: `[antigravity gemini-flash-next]`

## What was done

- Filed & claimed task `#1312` and created `docs/tasks/render-caves-lighting.md` for Wave M3-D (`?flags=caves-lighting`, `docs/plan/2026-12-09-future-milestones.md`, `docs/design/16-caves-and-underground.md`).
- Implemented **`packages/render/src/caves-lighting/**`** (strictly disjoint from `packages/render/src/underground-caves/**` and `packages/core`):
  - `types.ts`: `CAVES_LIGHTING_FLAG = 'caves-lighting'`, `CAVES_LIGHTING_PASS_ORDER = PASS_ORDER.clouds + 14` (`324`), allocation-free `packCaveLightingUniformsInto` with seam-safe shortest-arc cylindrical wrapping (`deltaAbsS`), ring-curvature sagitta offset, `MAX_CAVE_SHAFTS = 8` (`sinkhole` / `mouth` / `starwell`), `MAX_CAVE_POINT_LIGHTS = 4` (camera-attached `SuitHeadlampState` + placed torches/flares), WCAG-safe `MAX_CAVE_PULSE_HZ = 0.35`, and zero-draw fast-path skipping (`shouldDraw = false` when above ground with no active lights).
  - `caves-lighting.wgsl`: Fullscreen triangle pass (`3` vertices, zero vertex buffers) using `textureDimensions(depthTex, 0)` for TAA dynamic-resolution pixel unprojection, edge-discontinuity-aware surface normal reconstruction (`reconstructSurfaceNormal`), sky rejection (`sceneDepth <= 1e-6` unless intersected by active skylight shaft beam), analytic ray-cylinder shaft scatter, depth-attenuated surface bounce, starwell under-ring cosmic azure glow, and wrapped half-Lambert point-light/headlamp shading.
  - `pass.ts`: Auto-discovered `RenderPassFactory` (`export const flag = 'caves-lighting'`), live `@arcward/light` (`lightAtInto`) + `ring.star.colorRGB` coupling, `sharedColorPass` coalescing sized via `targets.internalWidth` / `targets.internalHeight` (with `typeof` guards), standalone `try/finally` pass cleanup clearing `#colorAttachment.view`, `#initGen` stale async init cancellation, and zero per-frame allocations.
  - `caves-lighting.test.ts` & `pass.browser.test.ts`: Node unit tests (`4/4`) and Chromium WebGPU (`apple · metal-3`) tests (`2/2`).
- Registered `?flags=caves-lighting` entry in `apps/web/src/flags/caves-lighting.ts`.

## Verification & measurements

All checks run on final code:

- `pnpm --filter @arcward/render exec biome check --write src/caves-lighting/` & `pnpm --filter @arcward/web exec biome check --write src/flags/caves-lighting.ts`: 5 files checked, 0 errors, 0 warnings.
- `pnpm --filter @arcward/render exec vitest run --project node src/caves-lighting/`: **1 file, 4/4 tests PASS** (`174 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/caves-lighting/pass.browser.test.ts`: **1 file, 2/2 tests PASS** (`1.52 s` on Apple Metal 3, `0` WebGPU validation errors; verified surface skip `0` rgb, sky-only `0` bleed, cave wall illumination with 2 sinkhole/starwell shafts + headlamp + torch light, and `sharedColorPass` coalescing).
- CPU frame encode (`@arcward/perfkit` `measureBudget`, 5 rounds, 1 warmup): **`0.155 ms`** (`0.155 ms` normalised, `factor 1.00`).
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm turbo run typecheck lint --affected`: **4/4 PASS** (`@arcward/render`, `@arcward/web` typecheck + lint, `1.26 s`).
- `pnpm --filter @arcward/web build`: **PASS** (`520` modules, `482 ms`).

## Needs a real GPU

Labeled `needs-gpu-check` pending full end-to-end cavern scene integration once `worldgen-caves` (`#1268` / `PR #1302`) and live cavern geometry feed `setShafts` / `setCaveContext` in-game to confirm `gpu.caves-lighting <= 0.35 ms` hero / `<= 0.20 ms` laptop on live full-frame scenes.
