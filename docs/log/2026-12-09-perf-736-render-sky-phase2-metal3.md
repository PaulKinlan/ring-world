# SkyPass Phase 2 Metal 3 Optimization Log (Refs #736, #2280)

- **Tool / Model:** Antigravity (`light`, `[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/perf-736-render-sky-phase2-metal3` (from `origin/main@2561d902`)
- **Strict Scope:** `packages/render/src/sky/{sky.wgsl,pass.ts,guards.test.ts}` + `docs/log/2026-12-09-perf-736-render-sky-phase2-metal3.md` (`0` edits to `sky/wasm/*`, `atmosphere-hifi/`, `pass.browser.test.ts`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`)

## Summary of Changes

1. **Pipeline specialization overrides (`sky.wgsl`, `pass.ts`):**
   - Added `override SKY_CAM_INSIDE: bool = true;`, `override SKY_HAS_WALL: bool = true;`, `override SKY_HAS_ATMOS: bool = true;`, and `override SKY_HAS_PLATES: bool = true;` alongside `SKY_LIGHT_KIND`.
   - `SkyPass.init` pre-warms the ring's active variant `[primaryKind]` (and asynchronously pre-warms secondary `SKY_LIGHT_KIND` schemes with `camInside = true`, preserving `#182` boot sequencing). `SkyPass.encode` selects `#pipelines[kindIdx]` when matching init specialization flags, or lazily caches specialized variants in `#specPipes` (cleared on `destroy()`) when cameras leave the air shell (`!camInside`), or rings have `rimWallHeightM = 0`, vacuum atmosphere (`tauPerR = 0`), or zero shadow plates.
   - When `SKY_CAM_INSIDE == true`, Metal dead-code eliminates `cCyl == 0.0`, `cCyl < 0.0` (`tNear`/`tFar`/`hitOuter` hull shading), the 2-iteration exterior rim-wall hit loop, and the exterior `tau2` fallback.
2. **`starLayer` squared-distance early exit (`sky.wgsl`):**
   - Computes `dist2 = dot(delta, delta)` and returns `vec3<f32>(0.0)` when `dist2 >= radius * radius` prior to `sqrt(dist2)`, `smoothstep`, `pow`, the blackbody temperature `hash31(cell, seed + 71u)`, and color `mix` ops (>92% of active star cells).
3. **`tau1` grazing/far-arch gate & `corona` branch trim (`sky.wgsl`):**
   - Evaluates `tau1 = min(tExit, tLimit) * tauPerR` unconditionally inside the air shell, and gates `tReenter`, `nearFold`, `sqHit`, and `tau2` behind `if (hitInnerOrWall || tGap < gapSpan)`, skipping them on ~85% of non-grazing open-sky pixels.
   - Gates the Scheme A corona `mix(starCol, ...)` evaluation behind `if (corona > 0.0)` so day glare outside the corona cone avoids vector `mix` + multiplies.
4. **Tests (`guards.test.ts`):**
   - Added WGSL wiring checks (`SKY_CAM_INSIDE`/`SKY_HAS_WALL`/`SKY_HAS_ATMOS`/`SKY_HAS_PLATES`, `dist2` before `sqrt(dist2)`, `hitInnerOrWall || tGap < gapSpan`, `corona > 0.0`) and mock `GPUDevice` specialization tests for inside-ring, outside-ring (`SKY_CAM_INSIDE: 0`), and vacuum/wall-less/plate-less states.

## Measurements (Solo Uncontended Apple M4 Pro Metal 3 ABBA vs `origin/main@2561d902`, `n = 8` quartets x 4 draws/pass)

### `2560x1440` (`1440p`)

| Scene | Base med (ms) | Branch med (ms) | Med Δ | P25 Δ | Min Δ | `rgba16float` Parity (`640x360`, `230,400` px) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `great_noon` | 0.1451 | 0.1362 | **-6.14%** | -7.14% | -7.18% | `bitDiffs=6`, `gt1e3=0`, `maxAbs=3.05e-5` |
| `great_eclipse` | 0.1130 | 0.1048 | **-7.27%** | -7.19% | -7.02% | `bitDiffs=0`, `gt1e3=0`, `maxAbs=0` |
| `great_night` | 0.1098 | 0.1020 | **-7.15%** | -7.18% | -6.94% | `bitDiffs=0`, `gt1e3=0`, `maxAbs=0` |
| `orbital_dusk` | 0.0989 | 0.0914 | **-7.64%** | -7.72% | -7.56% | `bitDiffs=7`, `gt1e3=0`, `maxAbs=2.44e-4` |
| `small_rim` | 0.1212 | 0.1176 | **-2.99%** | -3.04% | -3.03% | `bitDiffs=7`, `gt1e3=0`, `maxAbs=9.77e-4` |
| `art_axis_day` | 0.1152 | 0.1067 | **-7.35%** | -7.41% | -6.98% | `bitDiffs=1`, `gt1e3=0`, `maxAbs=3.81e-6` |
| `great_noon_50z` | 0.0603 | 0.0561 | **-7.06%** | -6.66% | -6.62% | `bitDiffs=0`, `gt1e3=0`, `maxAbs=0` |

### `1920x1080` (`1080p`)

| Scene | Base med (ms) | Branch med (ms) | Med Δ | P25 Δ | Min Δ |
| --- | ---: | ---: | ---: | ---: | ---: |
| `great_noon` | 0.0847 | 0.0784 | **-7.36%** | -6.68% | -6.67% |
| `great_eclipse` | 0.0655 | 0.0604 | **-7.74%** | -7.44% | -7.11% |
| `great_night` | 0.0633 | 0.0590 | **-6.68%** | -6.97% | -7.03% |
| `orbital_dusk` | 0.0576 | 0.0531 | **-7.79%** | -7.49% | -7.66% |
| `small_rim` | 0.0749 | 0.0725 | **-3.13%** | -3.28% | -3.55% |
| `art_axis_day` | 0.0805 | 0.0742 | **-7.82%** | -7.50% | -8.04% |
| `great_noon_50z` | 0.0517 | 0.0480 | **-7.20%** | -6.34% | -7.09% |

SwiftShader parity (`--swiftshader`): **`0` `bitDiffs`, `0` `gt1e3`, `maxAbs: 0`, `0` `gpuErrs`** across all 7 scenes.

## Verification

- `pnpm exec biome check packages/render/src/sky/ docs/log/2026-12-09-perf-736-render-sky-phase2-metal3.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/sky/` (`8/8` files, `50/50` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts src/sky/artificial/artificial.browser.test.ts` (`2/2` files, `11/11` tests on Apple M4 Pro Metal 3; `great-night 0.74%`, `tuned-night 1.32%` matching `origin/main`)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
