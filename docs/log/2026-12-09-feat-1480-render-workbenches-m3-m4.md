# 2026-12-09 — `#1480`: Standalone Interactive WebGPU Workbenches for M3–M4 Passes (`fauna`, `weather`, `building`, `caves-lighting`)

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Issue:** `Closes #1480` (`feat(render/workbench): add interactive WebGPU workbenches for M3-M4 fauna, weather, building & caves-lighting passes`)
- **Branch:** `antigravity/feat-1480-render-workbenches-m3-m4`

## Summary of Changes

Implemented four standalone interactive WebGPU workbenches strictly inside `packages/render/workbench/` (zero edits to `packages/render/src/**`, `packages/core`, `pnpm-lock.yaml`, or `packages/render/package.json`):

1. **`packages/render/workbench/_shared.ts`**:
   - Shared `startWorkbenchHost` managing `@arcward/obs` telemetry sinks, `Renderer` + `SkyPass` + `TerrainPass` + `AtmospherePass`, async pass-init readiness synchronization before preloading `L0..L5` synthetic terrain tiles via `generateSyntheticTile`, synthetic overview upload, DPR-aware `ResizeObserver`, pointer-drag look / wheel / WASD fly navigation, `?hud=0` / `?play=0` / `?quality=` / `?t=` query flags, and `window.__wb` programmatic automation hook.
   - Procedural `createCaveHallPass()` (`order: 205`) rendering an enclosed basalt cavern chamber with two structural columns and a vaulted ceiling sinkhole opening writing real `rgba16float` + `depth32float` reversed-Z depth so `CavesLightingPass` illuminates actual 3D cavern geometry and sky shaft light.
2. **`packages/render/workbench/fauna.html` + `fauna.ts`**:
   - Interactive `FaunaPass` (`?flags=fauna`) workbench grounding `generateProceduralFaunaBatch` creatures across `syntheticHeightAt` terrain hills (with soaring gliders overhead), density presets (`30` / `128` / `512` / `1024`), time-of-day selector, draw-distance slider, quality toggle, reduced-motion toggle (`setReducedMotion`), and orbit toggle.
3. **`packages/render/workbench/weather.html` + `weather.ts`**:
   - Interactive `TerminatorWeatherPass` (`?flags=terminator-weather`) workbench over a square-lit Great Ring (`light.kind === 'squares'`) with live orbital sweep vs dawn/dusk/noon fast-skip debug overrides (`setDebugOverride`), mist/dew/gale intensity presets, artificial light repair bitmask (`setRepairedMask`), time-of-day selector, quality toggle, and animation toggle.
4. **`packages/render/workbench/building.html` + `building.ts`**:
   - Interactive `BuildingPass` (`?flags=building`) workbench elevating modular settlement parts (`generateProceduralSettlementBatch`) onto synthetic rolling hills with layout presets (`48` / `160` / `512` / `1024`), time-of-day lighting (dawn through night shelter-beacon glow), draw distance, quality, reduced-motion, and orbit toggles.
5. **`packages/render/workbench/caves-lighting.html` + `caves-lighting.ts`**:
   - Interactive `CavesLightingPass` (`?flags=caves-lighting`) workbench inside `createCaveHallPass()` featuring sinkhole skylight shafts, deep starwell hall, sealed pitch-dark cavern, and surface above-ground fast-skip scenarios (`setCaveContext`), dynamic ember/crystal point light count (`0` / `2` / `4`), suit headlamp toggle & spotlight focus selector (`setSuitHeadlamp`), surface sun time fraction, and quality toggle.

## Verification

- `pnpm exec biome check packages/render/workbench/`: `28` files checked, `0` errors.
- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`).
- `pnpm turbo run typecheck lint --affected --filter=@arcward/render`: PASS (`435` files checked).
- Headless Apple Metal 3 Chromium verification via Vite (`1280×720`, `?hud=1`, interactive controls exercised + PNG visual inspection, `0` console/page/WebGPU errors on all 4 pages):
  - `fauna.html`: `ready: true`, `passes: ["terrain","fauna","sky","atmosphere"]`, `visible=98/128`, `draws=5`, `coalesced=true`, `frame p50=0.49 ms`, `errors: 0`
  - `weather.html`: `ready: true`, `passes: ["terrain","sky","atmosphere","weather-terminator"]`, `phase=dusk`, `drawn=true`, `frame p50=0.49 ms`, `gpu.weather-terminator p50=0.425 ms`, `errors: 0`
  - `building.html`: `ready: true`, `passes: ["terrain","building","sky","atmosphere"]`, `visible=512/512`, `draws=5`, `coalesced=true`, `frame p50=0.50 ms`, `errors: 0`
  - `caves-lighting.html`: `ready: true`, `passes: ["workbench-cave-hall","sky","caves-lighting"]`, `active=true`, `shafts=2`, `pts=4`, `depth=31.0m`, `enc=0.92`, `frame p50=0.10 ms`, `gpu.caves-lighting p50=0.810 ms`, `errors: 0`
