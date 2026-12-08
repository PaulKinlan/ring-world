# 2026-12-08 — Fix `#608`: smooth air-shell tangent (`discAir = 0`) transition in `render-sky`

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Issue:** `#608` (`found, bug, size-S`)
- **Branch:** `antigravity/fix-608-sky-tangent-seam` (from `origin/main@34a57a3`)

## Root cause

In `packages/render/src/sky/sky.wgsl` (and its TypeScript mirror `airPathAirmasses` / `airPathAirmassesF32` in `packages/render/src/sky/geometry.ts`), rays originating inside the air slab (`0 <= eh < airOverR`) split optical depth between the near slab (`tau1`, shaded by `skyNearAtmosphere` at `1.45 * localSkyLight`) and the far arch limb (`tau2`, shaded by `skyFarAtmosphere` at `0.22 * surfaceLit`) across the inner air-shell tangent discriminant `discAir = b*b - a*cAir`:

1. Just below the tangent (`discAir <= 0`), the entire chord `min(tEnd, tWallPlane)` stayed in `tau1` (`tau2 = 0`).
2. Just above the tangent (`discAir = 0+`), `tau1` dropped instantaneously to `tExit = cAir / (b + sd)` (~half the chord):
   - On the inner ring/wall (`hitInnerOrWall`), the contiguous far leg jumped abruptly into `tau2` (~6.6x dimmer `skyFarAtmosphere`), even though the vacuum chord `tGap = 2 * sd / a` was zero.
   - Off the arch (`!hitInnerOrWall`), when `tWallPlane > tReenter` the re-entry air segment `[tReenter, tWallPlane]` was dropped altogether.

On compact rings where `airOverR` is large and `verticalTau` is modest (e.g. `bishop`, `R ≈ 1,000 km`, `air = 30 km`, `airOverR = 0.03`, tangent pitch `~14.1 deg`), this created a 1-pixel horizontal seam across both the rising arch and the adjacent sky (`+24/+17/+7` sRGB jump between `y = 241` and `y = 242` at `960x540`).

## What changed

- **`packages/render/src/sky/sky.wgsl`:**
  - When `b > 0 && discAir > 0 && hasA`, compute `tGap = (2.0 * sd) * invA`, `gapSpan = max(min(airOverR * 12.0, 0.5), 1e-12)`, and `nearFold = 1.0 - smoothstep(0.0, gapSpan, tGap)` (smoothstep squares out the `sqrt(discAir)` derivative cusp at `discAir = 0+`).
  - Include the off-arch re-entry segment `(tWallPlane - tReenter) * tauPerR` inside the grazing blend when `tWallPlane < 1e19`, fold `(rawFarTau + gapTau) * nearFold` back into `tau1`, and scale `tau2 = rawFarTau * (1.0 - nearFold)`.
  - For every elevated ray with `tGap >= 12 * airOverR` (`nearFold == 0`), the calculation is bit-exact identical to the analytic thin-shell model (leaving `great`/`orbital`/`tuned` M1 baselines untouched since `12 * airOverR <= 2.4e-4`).
- **`packages/render/src/sky/geometry.ts`:** exported `GRAZING_AIR_GAP_SHELLS = 12` and mirrored the exact grazing blend in both `airPathAirmasses` and `airPathAirmassesF32`.
- **`packages/render/src/sky/geometry.test.ts`:** added continuity regression sweeping across `discAir = 0` on a compact Bishop-scale ring (`R = 1,000 km`, `h = 46 m`) for both on-arch and open-sky `tWallPlane`-capped rays, float32 parity, and exact zenith airmass preservation.
- **`packages/render/src/sky/pass.browser.test.ts`:** added a WebGPU Bishop-ring column smoothness regression (`W = 64, H = 180`, `haze = 0.14`, `pitch = 0.24 rad`) asserting adjacent-row luma steps stay `< 8` on both the centre arch and off-arch columns.

## Verification

- `pnpm exec biome check packages/render/src/sky/{geometry,geometry.test,pass.browser.test}.ts` — 0 errors, 0 warnings.
- `pnpm --filter @arcward/render exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass (layers, imports, determinism, task files, wgsl).
- `pnpm --filter @arcward/render exec vitest run --project node src/sky/` — **3/3 files, 17/17 PASS (`250 ms`)**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts` (headless Chrome for Testing / Apple Metal 3) — **1/1 file, 10/10 PASS (`945 ms`, `2.79 s` total)**; `great-night` `0.74%`, `tuned-night` `1.32%`, `great-ring precision` `0.03% / 0.00%`, sky CPU `0.017 ms`.
- Will spot-check the deployed Cloudflare preview (`?class=bishop&t=0.4&telemetry=off`) once `Workers Builds: arcward` completes.
