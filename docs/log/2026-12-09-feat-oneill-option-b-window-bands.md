# 2026-12-09 — O'Neill Cylinder Option B Window-Band Renderer & External 45° Solar Mirrors (`#2219` PR 4B)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm role `@terrain-fix`)
- **Branch:** `antigravity/feat-oneill-option-b-window-bands`
- **Tracking Issue:** `Refs #2219` (O'Neill Cylinders Option B PR 4B — paired with `@m2-craft`'s Option B PR 4A `oneill-banded-v1` world generator `#2487`)

## What was built

1. **Zero-Uniform-Layout-Change Option B Encoding & Analytic 45° Solar Mirror Math (`packages/render/src/sky/oneill.ts`, `geometry.ts`, `index.ts`):**
   - Added `windowBandPairCount(ring)` matching `packages/core/src/ring-spec.ts:126` and PR 4A `oneill-banded-v1` bit-for-bit:
     - Open rings (`ends !== 'caps'`) and Option A (`bands <= 1` or omitted) return `0` (strictly dormant / bit-identical).
     - Even strip counts (`bands >= 2`, e.g. `bands = 6` -> `3` alternating `60°` land + `3` alternating `60°` window strips) map to `bands / 2` pairs; odd pair counts (`>= 3`) are defensively supported up to `12` pairs.
   - Added `encodeOneillWallSentinel(ring) = -(1 + windowBandPairCount(ring))` packed into the existing `sky.shell.x` (`wallOverR`) float (`-1` for Option A, `-4` for Option B `bands = 6`), preserving 100% identical `SkyUniforms` and `HifiSkyUniforms` byte layouts and keeping open rings (`>= 0`) and Option A (`-1`) bit-identical.
   - Added pure float64 `isOneillWindowStrip(ring, sNorm)` and `intersectExternalSolarMirror(setup, dx, dy, dz, tRing, sNorm, bandPairs)` modeling the full-span flared 45° external solar mirror hinged at `+W/2` reflecting axial sunlight radially inward through each window strip.
   - Added `'island-three-banded'` preset to `ONEILL_CYLINDER_PRESETS` (`R = 3,200 m`, `W = 32,000 m`, `C = 20,480 m = 5 × 4,096 m`, `ends: 'caps'`, `bands: 6`, `generator: 'oneill-banded-v1'`) and optional `bands` override in `buildOneillCylinderRingSpec`.
   - Extended `SKY_ENDCAP_WGSL` with `OneillWindowEval` and `evalOneillWindowBand(...)`: beveled structural retaining-wall steel girders along `0.0 / 0.5` transitions, longitudinal and cross glazing mullions, subtle armored-glass Fresnel tint, analytic 45° external solar mirror panels with structural truss seams, and transparent deep-space openings.

2. **Both Sky Pipelines (`packages/render/src/sky/sky.wgsl`, `packages/render/src/atmosphere-hifi/{hifi-sky.wgsl,hifi-sky-pass.ts}`):**
   - Decoded `bandPairs = select(0.0, floor(max(-wallOverR - 1.0 + 0.5, 0.0)), isCapped)` in both `SkyPass` (`M1`) and `HifiSkyPass` (`M2`) and routed inner-cylinder shading through `evalOneillWindowBand(...)` only when `isCapped && bandPairs >= 0.5`.
   - Kept `HSKY_STAR_MODE = 2` and window-open starfield visibility in `HifiSkyPass` when `windowBandPairCount(ring) > 0` so inertial deep-space stars shine cleanly through daytime window glazing without affecting open rings or Option A cylinders.

3. **Live `?flags=oneill-cylinder` Switcher (`apps/web/src/oneill-cylinder/{boot.ts,boot.test.ts}`):**
   - Added **Island Three (Banded)** pill choice and URL query resolution for `?preset=island-three-banded`, `?cylinder=island-three-banded`, and World Lab's `?ends=caps&bands=6`.
   - Centered the Island Three (Banded) axial spawn on Land Strip 0 (`sNorm = 1/12`, `u = -2,000 m`, `h = 1,400 m`, `look = [π/2, 0.14]`) so the `+W/2` end-cap, flanking window strips, 45° external solar mirrors, and curving land strips frame symmetrically.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (14/14 repo checks)**
- `pnpm exec biome check` (9 modified TS files): **PASS (0 issues)**
- `tsc --noEmit` (`@arcward/render`, `@arcward/web` browser & `tsconfig.node.json`): **PASS (0 errors)**
- `@arcward/web vite build`: **PASS (`1,350` modules, `1.15 s`)**
- `@arcward/render` Node Vitest (`src/sky/` + `src/atmosphere-hifi/`): **15/15 files, 87/87 tests PASS (`1.23 s`)**
- `@arcward/web` Node Vitest (`oneill-cylinder/boot.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`): **3/3 files, 12/12 tests PASS (`1.13 s`)**
- `@arcward/render` Chromium WebGPU (`chromium-isolated`):
  - `src/sky/pass.browser.test.ts`: **11/11 PASS** (`great-ring precision diff 0.00%`, `sky CPU = 0.044 ms`, Option B window strips + 45° solar mirrors verified)
  - `src/atmosphere-hifi/pass.browser.test.ts`: **9/9 PASS** (`atmo-hifi-seam golden diff 0.02%`, `atmo-hifi CPU = 0.715 ms`, Option B `HifiSkyPass` window strips + 45° solar mirrors verified)
- **Live Apple Metal 3 (`1440×900 high`, `/r/velvet-ridge?flags=oneill-cylinder&preset=island-three-banded&t=0.50`):** locked **`60 fps` (`16.7 ms` avg / `16.7 ms` worst)**, `0` console/WebGPU errors, gridded 45° external solar mirror & banded cylinder vista inspected by eye.
