# 2026-12-09 — O'Neill Cylinder Option A Renderer & `?flags=oneill-cylinder` (#2219 PR 3)

Tool/model: `[antigravity gemini-4-neon]` (`@terrain-fix`).

## What was built

Implemented the Option A closed-cylinder end-cap renderer (`ends === 'caps'`) in `@arcward/render` (`SkyPass` + `HifiSkyPass`) and the opt-in `?flags=oneill-cylinder` interactive preset switcher in `@arcward/web` (`Refs #2219`, following `docs/design/36-oneill-cylinders.md`):

1. **Shared Analytic End-Cap Geometry & WGSL (`packages/render/src/sky/oneill.ts`):**
   - Uses `@arcward/core`'s `RingEnds`, `DEFAULT_RING_ENDS`, and `CYLINDER_CIRC_QUANTUM_M = 4096` (`tileEdgeM(6)` = `LOCAL_CELL0_M`).
   - Exposes `ONEILL_CYLINDER_PRESETS` (`'island-three'` `R = 3,200 m, W = 32,000 m, C = 20,480 m`; `'rama'` `R = 8,000 m, W = 50,000 m, C = 49,152 m`), `buildOneillCylinderRingSpec()`, `ringEndsOf()`, `isCappedCylinder()`, and pure float64 `intersectEndCaps()` (interior `|u0Norm| <= 1` and exterior `|u0Norm| > 1` disc intersections).
   - Shared `SKY_ENDCAP_WGSL` (`shadeOneillEndCap`): wrap-continuous `(cos(phi), sin(phi))` panel breakup, pixel-footprint-filtered concentric pressure rings + 6 primary & 18 secondary radial tension spokes, outer foothill rim collar, central zero-g hub & warm axial skylight ring (`rq < 0.16`), and dark spacecraft exterior bulkhead when viewed from space (`capOuter == true`).
2. **Zero-Layout-Change Uniform Encoding & Interior Atmosphere (`packages/render/src/sky/geometry.ts`):**
   - Packs `wallOverR = SKY_ENDCAP_SENTINEL = -1` into `sky.shell.x` when `ends === 'caps'`, requiring zero uniform buffer layout changes and keeping all existing `ends === 'rim'` rings bit-identical.
   - `ringAirThicknessM(ring)`: fills closed cylinders with atmosphere up to `Math.min(idealAirM, Math.max(100, ring.radiusM))` even when `rimWallHeightM === 0`, scaling `verticalTau` by `airM / idealAirM` so per-metre atmospheric extinction stays physical across 32–50 km cylinders.
   - `intersectRimWalls()` returns `null` when `ends === 'caps'`.
3. **Both Sky Pipelines (`packages/render/src/sky/{pass.ts,sky.wgsl}` & `packages/render/src/atmosphere-hifi/{hifi-sky-pass.ts,hifi-sky.wgsl}`):**
   - Analytical end-cap disc intersection (`u = ±W/2, r <= R`) for both interior and exterior viewpoints (`let isCapped = wallOverR < -0.5;`), shaded via `shadeOneillEndCap` and attenuated by near/far cylinder atmosphere.
   - Preserves existing `ends === 'rim'` golden renders and rim-wall azimuth deferral (`#4929`).
4. **Opt-in Interactive Switcher (`apps/web/src/flags/oneill-cylinder.ts`, `apps/web/src/oneill-cylinder/boot.ts`):**
   - Lazy-loaded `?flags=oneill-cylinder` flag (auto-discovered by Flag Hub `#2328`, zero bare `/` overhead).
   - Compact WCAG 2.2 AA pill tucked under the top compass (`top: 64px`, zero HUD overlap, zero `innerHTML`, Clean View `.aw-clean`, `forced-colors`), switching live between `Island Three`, `Rama` (default), and `Open Ring` via `app.updateRing` + Fly-mode axial framing (`?cylinder=island-three|rama|open` query override captured in `configure()`).

## Verification & Measurements

- **Repo & static checks:**
  - `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `wgsl`, `exports`, `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`)
  - `biome check`: PASS (0 issues across all modified/created files)
  - `tsc --noEmit`: PASS (`@arcward/render`, `@arcward/web` browser + `tsconfig.node.json`)
  - `@arcward/web vite build`: PASS
- **Automated tests:**
  - `@arcward/render` Node Vitest (`src/sky/`, `src/atmosphere-hifi/`): 15/15 files, 83/83 tests PASS (incl. `src/sky/oneill.test.ts` 5/5)
  - `@arcward/render` Chromium WebGPU (`chromium-isolated`):
    - `src/sky/pass.browser.test.ts`: 11/11 PASS (existing `great-night` 0.74% & `tuned-night` 1.32% goldens preserved; Island Three + Rama interior & exterior space end caps verified)
    - `src/atmosphere-hifi/pass.browser.test.ts`: 9/9 PASS (existing `atmo-hifi-seam` 0.02% golden preserved; Island Three end cap verified in `HifiSkyPass`)
  - `@arcward/web` Node Vitest (`src/oneill-cylinder/boot.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`): 3/3 files, 12/12 tests PASS
- **Live Apple Metal 3 visual verification (`1440×900 high`, Chrome `--use-angle=metal`):**
  - `/r/velvet-ridge?flags=oneill-cylinder&t=0.42` (`Rama`, `HifiSkyPass`): **60 fps** (`16.7 ms avg, worst 16.7 ms`), `0` errors; concentric pressure rings, 6 primary + 18 secondary radial spokes, glowing zero-g axial skylight hub, and 360° curved valley walls clearly visible.
  - `/r/velvet-ridge?flags=oneill-cylinder,no-render-hifi&t=0.42` (`Rama`, `M1 SkyPass`): **60 fps** (`16.7 ms avg`), `0` errors; matching closed end-cap bulkhead cleanly rendered.
  - `/r/velvet-ridge?flags=oneill-cylinder&cylinder=island-three&t=0.42` (`Island Three`): **60 fps** (`16.7 ms avg`), `0` errors; ready for full relief scaling once `#2219` PR 2 (`oneill-habitat-v1`) lands.
