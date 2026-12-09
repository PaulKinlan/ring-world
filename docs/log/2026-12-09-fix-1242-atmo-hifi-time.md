# 2026-12-09 — Fix `HifiSkyPass` `timeS` fallback, sub-datum `SkyViewLUT` rebuilds & dark froxel transmittance (#1242)

- **Agent:** `[antigravity gemini-flash-next]` (`render-sky`)
- **Issue:** Closes `#1242` (`found`, `bug`, `size-S`)

## What was done

While profiling `packages/render/src/sky-delighters/` and `packages/render/src/atmosphere-hifi/` on Apple Metal 3 (`ref-long-dusk`, `great-dusk-climb`, `orbital-sunset-pan`, `origin/main@4f500289`), confirmed `gpu.sky-delighters` (`0.00 ms` across `great-dusk-climb` & `orbital-sunset-pan`) and `gpu.hifi-sky`/`gpu.atmo-hifi-apply` (`0.00–0.05 ms`), and fixed three bugs inside `packages/render/src/atmosphere-hifi/`:

1. **`HifiSkyPass.encode` `timeS` fallback (`hifi-sky-pass.ts`):** Line 414 resolved `const timeS = ctx.timeS ?? ctx.view.timeS;` and validated `Number.isFinite(timeS)`, but lines 434 (`makeSkyCameraSetup`), 439 (`lightAtInto`), 514 (`artificial` phase), and 567 (`packSkyLightBlock`) still passed raw `ctx.timeS`. Switched all four call sites to `timeS` so callers relying on `ctx.view.timeS` do not inject `NaN` uniforms.
2. **Clamped height key for `SkyViewLUT` (`pass.ts`):** `AtmosphereHifiPass.encode` compared `svk[4]` against unclamped `ctx.view.h` instead of the clamped `effCamH` (`u.cam0.w`, written by `packHifiAtmosUniforms` via `clampSkyBasinHeightM`). Below-datum movement inside habitable basins now skips redundant `192×96` `buildSkyView` + `integrateSkyLight` dispatches.
3. **Dark froxel transmittance guard (`froxel.wgsl`):** Guarded `hifiSampleTrans` + `hifiHeroShaftShadow` in `buildFroxel` behind `sunHorizonVis > 0.0` so night and full-eclipse slices skip unused 2D transmittance LUT fetches while preserving `hifiSampleMs` + night fill.

## Verification

- `pnpm --filter @arcward/render exec biome check`: PASS (`378/378` `0` issues)
- `node tools/check/src/cli.ts`: PASS
- `pnpm turbo run typecheck lint --affected`: `6/6` PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/`: `4/4` (`20/20`) PASS (`0` `performance.now()`)
- `pnpm --filter @arcward/web build`: PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts`: PASS on Apple Metal 3 (`0` GPU validation errors)
