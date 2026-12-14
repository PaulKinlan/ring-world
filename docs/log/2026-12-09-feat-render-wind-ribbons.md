# 2026-12-09 — 3D Atmospheric Wind-Streamline Ribbons & Ridge-Lift Currents (`?flags=wind-ribbons`)

- **Author:** `[antigravity]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-wind-ribbons`
- **Scope (`6` brand-new files strictly inside `packages/render/src/wind-ribbons/**` + log; zero edits to `packages/core`, `water/`, `trees/`, `groundcover/`, `terrain/`, `horizon-skirt/`, `clouds/`, `thermal-plumes/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/wind-ribbons/placement.ts` — Auto-discovered opt-in pass metadata (`WIND_RIBBONS_FLAG = 'wind-ribbons'`, `WIND_RIBBONS_PASS_ORDER = PASS_ORDER.atmosphere + 3 = 303`), pure `0`-draw fast-skip gate (`windRibbonsSkipReason`: `inactive`, `vacuum` `density <= 0.02`, `wrecked`, `underground` `< -20 m`, open-ring `high-altitude > 12 km`, O'Neill closed cylinder axial core `> 0.55 * R`), Coriolis spinward prevailing wind vector (`resolveWindVector`), and zero-allocation deterministic ring-seeded `160 m` grid packer (`packWindRibbonsInto`, wrap-safe across `s = 0 / C` via `floorMod` + `deltaAlong`, strict O'Neill Option B window-strip exclusion across anchor center + both endpoints + `28 m` margin via `isOneillWindowStrip`, upslope cliff ridge-lift detection driving upward spline arching & warm sunlit pearl-gold highlight).
  - `packages/render/src/wind-ribbons/wind-ribbons.wgsl` — Single instanced draw call (`draw(72, visible)` = `12` spline segments × `6` verts), `shader-f16` packed varyings + `f32` fallback, exact `CYLINDER_MATH_WGSL` inner-cylinder placement (`cylinderCamRelPos`), camera-facing tapered air-ribbon geometry, animated traveling gust-packet highlight pulse (`0`-px freeze when `animTimeS == 0` under `reducedMotion`), algebraic falloffs (zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`), WCAG-calm alpha cap (`<= 0.34`), sunlit/twilight/archlight tinting, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`.
  - `packages/render/src/wind-ribbons/pass.ts` — Auto-discovered `WindRibbonsPass` coalescing cleanly into any depth-attached `ctx.sharedColorPass` (both writable and `hasReadOnlyDepth`) with standalone `depthReadOnly: true` fallback, zero-alloc `lightAtInto`, stale async init cancellation token, and clean `destroy()`.
  - `packages/render/src/wind-ribbons/{pass.test.ts,pass.browser.test.ts}` — Full Node + real Apple Metal 3 Chromium WebGPU tests (including `isSoftwareWebGpuAdapter` CI cap).

## Verification

- `pnpm exec biome check packages/render/src/wind-ribbons/`: **PASS (`4` files, `0` issues)**
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: **PASS (`0` errors)**
- `node tools/check/src/cli.ts`: **PASS (`15/15`)**
- `@arcward/render` Node Vitest `src/wind-ribbons/ src/frame/passes.test.ts`: **2/2 files, 8/8 tests PASS (`902 ms`, `packWindRibbonsInto CPU norm = 0.0357–0.0414 ms` vs `0.25 ms` budget)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/wind-ribbons/pass.browser.test.ts`: **1/1 file, 2/2 tests PASS (`374 ms`, `0` GPU errors, `gpu.wind-ribbons 1080p high (f16=true, sw=false, drawn=85, calls=1): p50 = 0.0270 ms, p95 = 0.0464 ms` — `3.0×` under `< 0.08 ms` budget!; live animation delta, exact `0`-px `reducedMotion` freeze across `+60 s`, reversed-Z `depth = 0.5` occlusion `0`-px leak, O'Neill Option B Window Strip 1 exact `0` drawn / `0` lit pixels vs Land Strip 0 visible ribbons)**
