# 2026-12-09 — Reusable Interactive Workbench Controllers for UndergroundCavesPass, InscriptionPass, and TransitRidePass (`#1984`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1984` (Refs `#1604`, `#1347`, `#1721`)
- **Branch:** `antigravity/feat-render-m3-m4-workbenches`

## Summary

Added reusable, headless/Node-testable interactive WebGPU workbench controllers, preset catalogs, lighting/camera/orbit controls, reduced-motion toggles, URL query parsers, WebGPU DOM mount harnesses, and pure-Node Vitest unit suites (including Rule-9 `@arcward/perfkit` `measureBudget` CPU checks with zero raw `performance.now()`) for:

- **`UndergroundCavesPass`** (`packages/render/src/underground-caves/workbench.ts`, `workbench.test.ts`)
- **`InscriptionPass`** (`packages/render/src/inscriptions/workbench.ts`, `workbench.test.ts`)
- **`TransitRidePass`** (`packages/render/src/transit-ride/workbench.ts`, `workbench.test.ts`)

No edits were made to `packages/render/workbench/*.html`, `pass.ts`, `atlas.ts`, `packages/core`, or `pnpm-lock.yaml`.

## Changes

- **`packages/render/src/underground-caves/workbench.{ts,test.ts}`**:
  - `UNDERGROUND_CAVES_WORKBENCH_PRESETS` (`surface-skip`, `shallow-mouth`, `fungal-grotto`, `mineral-geode`, `ember-foundry`, `vacuum-cavern`, `live-context`).
  - `createUndergroundCavesWorkbenchController` drives `setRing`, `setCaveContext`, `setDebugOverride`, quality instance budgets (`160` low / `320` high), vacuum atmosphere extinguishment (`fungalGain === 0`, mineral crystals retained), lighting scheme/time-of-day backdrop derivation (`deriveUndergroundCavesRingSpec`), depth/enclosure clamping, camera pitch/yaw orbit, `reducedMotion` pulse-clock freeze, and `packPreviewUniforms`.
  - `mountUndergroundCavesWorkbench`: standalone WebGPU harness (`CaveBackdropPass + TerrainPass + SkyPass + AtmospherePass + UndergroundCavesPass`) with pointer-drag orbit and DOM bindings.
- **`packages/render/src/inscriptions/workbench.{ts,test.ts}`**:
  - `INSCRIPTIONS_WORKBENCH_PRESETS` (`monolith-undecoded`, `monolith-decoded`, `lattice-gallery`, `terraced-slabs`, `radial-all-24`, `seam-wrap-oblique`).
  - `buildBuilderScriptForStyle` & `buildInscriptionsForPreset` cover all four `BUILDER_STYLE_FAMILIES` (`monolith`, `lattice`, `terraced`, `radial`), full 24-concept SDF glyph atlas verification (`rasterizeGlyphAtlasInto`), undecoded vs alloy decoded toggling, weathering overrides `[0, 1]`, floor/wall OBB bases, and Great-Ring `s = 0` seam wrap (`+10 m`).
  - `mountInscriptionsWorkbench`: standalone WebGPU harness (`InscriptionStoneBackdropPass + TerrainPass + InscriptionPass + SkyPass + AtmospherePass`) with pointer-drag orbit and DOM bindings.
- **`packages/render/src/transit-ride/workbench.{ts,test.ts}`**:
  - `TRANSIT_RIDE_WORKBENCH_PRESETS` (`idle-dormant`, `surface-spinward`, `surface-antispinward`, `cross-ring-chord`, `rim-express-weightless`, `wcag-flicker-clamp`).
  - `createTransitRideWorkbenchController` verifies dormant `0`-draw skip, spinward/anti-spinward/cross-ring direction signs, weightless rim-express halo activation, strict WCAG SC 2.3.1 flicker cap (`<= 2.5 Hz` / `0.22` alpha normal, `<= 1.5 Hz` / `0.08` alpha reduced motion), auto-progress scrubbing, camera orbit, and telemetry clamping.
  - `mountTransitRideWorkbench`: standalone WebGPU harness (`TerrainPass + SkyPass + AtmospherePass + TransitRidePass`) with pointer-drag orbit and DOM bindings.

## Verification (Off-GPU Node / Lint / Typecheck / Build)

- `pnpm biome check --write` on all 6 `workbench.{ts,test.ts}` files & `pnpm --filter @arcward/render lint` (`472` files): `0` warnings / `0` errors.
- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/underground-caves/ src/inscriptions/ src/transit-ride/`: **`7/7 (33/33)` PASS (`1.72s`)**.
- Full `pnpm --filter @arcward/render exec vitest run --project node`: **`128/128 (834/834)` PASS (`6.04s`)**.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web typecheck` & `pnpm --filter @arcward/web build`: PASS (`662ms`).
- GPU measurements deferred: `0` headless browser / GPU frames captured in this off-GPU controller/unit-test task (no changes to `pass.ts` / `.wgsl` / workbench HTML).
