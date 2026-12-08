# 2026-12-08 — Water Mirror Glint, Wet Shoreline Banding & Eclipse Penumbra Temperature Grading (`#252`)

- **Agent / Model:** Antigravity (`hydrogen-l-tf-high`, switched from `auto`)
- **Branch:** `antigravity/feat-252-water-glint-eclipse-grade`
- **Issue:** `#252`

## What I did

Implemented tactile water-land contrast and eclipse shadow-edge grading across `@arcward/render` without breaking M1.5 shader injection anchors (`TERRAIN_NORMAL_ANCHOR`, `TERRAIN_LIT_COLOR_ANCHOR`) or changing any M1 day/night full-visibility tonemap math:

1. **Eclipse Shadow-Edge Penumbra Temperature Grading (`packages/render/src/post/tonemap.wgsl`, `tonemap.ts`):**
   - Added `eclipsePenumbraTint?: number` (default `1.0`) to `PostArtDials` / `DEFAULT_POST_DIALS`, packed cleanly into `TonemapParams.reserved.y` (`out[29]`) inside the existing 128-byte uniform layout.
   - Derived `penumbra = clamp(4.0 * sunVis * (1.0 - sunVis), 0.0, 1.0) * clamp(params.reserved.y, 0.0, 2.0)` directly from `frame.sunDir.w`: identically `0` at full sunlight (`sunVis = 1`) and totality/night (`sunVis = 0`), peaking across the 40–100 km shadow-square edge transition to shift shadows subtly toward twilight indigo (`vec3(0.80, 0.88, 1.24)`) and highlights toward copper-amber (`vec3(1.18, 0.96, 0.78)`).
   - Mirrored identically in `evaluateTonemapCpu()` (`tonemap.ts`) with optional `sunVisible` input (default `1`).
2. **M1 Water Anisotropic GGX Fresnel Glint & 1.5 m Wet Shoreline Transition (`packages/render/src/terrain/terrain.wgsl`):**
   - Added `wetShoreBand` along `waterClearanceM in [0, 1.5 m]` on dry coastal slopes (`1.0 - shoreWater`), darkening albedo up to `-28%` and lowering roughness toward `0.22` (`0.85` blend) so coastal water-land edges read crisply from eye level to orbital altitude.
   - Added floating-origin-exact anisotropic micro-ripple water normals (`periodicNoiseGrad(in.detailCoord * vec2(0.24, 0.62), 511)`) + Schlick Fresnel + GGX direct star glint on `shoreWater > 0.02` (`waterSpec`), strictly before `TERRAIN_LIT_COLOR_ANCHOR` so `?flags=shadows` / `?flags=surfaces` anchors compose cleanly.
3. **Tests:**
   - Added CPU parity & penumbra grading test in `packages/render/src/post/tonemap.test.ts` (asserting full-day/full-night preservation, `eclipsePenumbraTint: 0` off-switch, and cool-shadow / warm-highlight separation at `sunVisible = 0.5`).
   - Added WebGPU shader parity test in `packages/render/src/post/pass.browser.test.ts`.
   - Added `packages/render/src/terrain/water-glint.browser.test.ts` verifying M1.5 hook composition (`shadowAt`, `evaluateTerrainSurfaceGrad`) alongside live Metal 3 anisotropic star glint (`maxToward > maxAway + 18`) and darkened 1.5 m wet shoreline band (`dryLuma > wetLuma + 8`).

## Verification

- `npx biome check packages/render/src/post/ packages/render/src/terrain/terrain.wgsl packages/render/src/terrain/water-glint.browser.test.ts`: **0 errors** (`11` files).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**.
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/post/`: **4/4 files, 30/30 tests PASS (`160 ms`)**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/pass.browser.test.ts src/terrain/water-glint.browser.test.ts src/terrain/pass.browser.test.ts` (Apple Metal 3, silent headless Chromium): **3/3 files, 24/24 tests PASS (`6.45 s`)**:
  - `src/post/pass.browser.test.ts`: **5/5 PASS (`211 ms`)**
  - `src/terrain/water-glint.browser.test.ts`: **2/2 PASS (`429 ms`)**
  - `src/terrain/pass.browser.test.ts`: **17/17 PASS (`5.19 s`, `terrain golden: 8 of 9216 pixels differ`, render CPU `0.244 ms`)**

## Follow-up / Notes

- Opened as Draft PR while `PR #607` r4 (`#605` + `#609` CI timeout fixes) finishes landing on `main`; will merge `origin/main` (checking full CI `visual.test.ts` against all 4 M1 software baselines) and flip Ready for Review right after.
