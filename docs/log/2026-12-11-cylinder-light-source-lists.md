# 2026-12-11. Cylinder light source lists per scenario

**Tool:** Claude (Sonnet 5.5)
**Branch:** `claude/cylinder-light-sources-feature` (stacked on `claude/contract-cylinder-light`)

## What I did

1. `packages/light/src/cylinder-sources/cylinder-sources.ts` imports `SunThroughWindows`, `AxialLine` and `CylinderLightSource` from `@arcward/core`; the duplicate definitions are gone and the module's index re-exports the core types, so existing imports from `@arcward/light` still work.
2. `packages/render/src/sky/oneill.ts`: each `ONEILL_CYLINDER_PRESETS` entry has a `lightSources(clock, bands)` function; `buildOneillCylinderRingSpec` sets `RingSpec.lightSources` from it, using the new `cylinderDayClock(base)` (orbital or artificial `dayLengthS` and `phase`, else `rotationS` and phase 0). Window strips give `sun-through-windows` with 45 degree mirrors; continuous land gives one axial lamp of `1000 W/m^2 * 2 pi R`.
3. `packages/render/src/sky/oneill.test.ts` covers the clock, each preset's list, `opts.bands` in both directions, well-formedness through `isCylinderLightSource`, `structuredClone`, and no list on open or non-cylinder specs.
4. `packages/light/src/shader/cylinder-sources-wgsl.ts` (exported as `cylinderSourcesWgsl`) mirrors `windowMirrorState`, `sunThroughWindowsIrradiance` and `axialLineIrradiance`; `packages/render/src/sky/cylinder-sources-wgsl.browser.test.ts` runs it as a compute kernel on WebGPU against the CPU functions on a theta and time grid (absolute tolerance 2e-3, lamp relative 2e-3). The test sits in `render` because `light` has no browser test project.
5. Proposed decision `2026-12-11-cylinder-light-scenario-sources`.

## Left unfinished

- Nothing reads `RingSpec.lightSources` yet: the sky pass still lights cylinders from the `light` scheme. Wiring the list into the shader and the reference-view screenshots with hero and laptop settings (rule 11) are follow-up render work.
- The WGSL mirror covers one source per call; packing several sources into a uniform layout belongs to that wiring.
