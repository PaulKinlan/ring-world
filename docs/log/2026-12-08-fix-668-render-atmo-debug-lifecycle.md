# 2026-12-08 — Fix GPU lifecycle leaks & non-finite guards in atmosphere, atmosphere-hifi, vegetation-look & debug (#668)

Tool/model: Antigravity (Gemini 4 Neon) (`testkit-fix` swarm worker)
Issue: #668
Branch: `antigravity/fix-668-render-atmo-debug-lifecycle`

## Summary

Completed the proactive `#332` audit of `packages/render/src/{atmosphere/**,atmosphere-hifi/**,vegetation-look/**,debug/**}` (100% disjoint from all open render PRs) and fixed six concrete GPU lifecycle, async init-vs-destroy race, and non-finite input issues:

1. **`packages/render/src/atmosphere-hifi/pass.ts` (`AtmosphereHifiPass`)**:
   - Calls `this.destroy()` at the start of `init()` (eliminating 3 buffer + 4 texture leaks on re-`init`) and fences all 5 `createComputePipelineAsync` awaits with a monotonic `#initToken` (including `#froxelPipe`, which previously had no cancellation check).
   - Wraps SkyLight `staging.getMappedRange()` / `staging.unmap()` in `try / finally` so readback exceptions cannot leave the staging buffer mapped permanently, and gates `.finally()` `#readbackPending = false` on `this.#skyLightStaging === staging`.
   - Guards `setDials` against non-finite `hazeScale`/`archBrightness` and clamps negative values to `>= 0`.
2. **`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts` (`HifiSkyPass`)**:
   - Calls `this.destroy()` at start of `init()` and fences `Promise.all([4x createRenderPipelineAsync])` with `#initToken` so `destroy()` mid-`init` neither writes stale pipelines nor uploads overview textures.
   - Clears `#albedoShadow` (up to 2 MB), `#hasExternalOverview`, `#overviewW`/`#overviewH`/`#overviewMaxMip`, and attachment view refs in `destroy()`.
3. **`packages/render/src/atmosphere-hifi/apply-pass.ts` (`AtmosphereHifiApplyPass`)**:
   - Calls `this.destroy()` at start of `init()`, fences `createRenderPipelineAsync` with `#initToken`, and clears attachment view refs in `destroy()`.
4. **`packages/render/src/atmosphere/pass.ts` (`AtmospherePass`)**:
   - Calls `this.destroy()` at start of `init()` (eliminating 4 LUT texture + 3 uniform buffer leaks on re-`init`), fences all async pipeline awaits with `#initToken`, and clears attachment view refs in `destroy()`.
5. **`packages/render/src/debug/pass.ts` (`DebugGridPass`) & `packages/render/src/debug/ring.ts`**:
   - Calls `this.destroy()` at start of `init()` and fences `createRenderPipelineAsync` with `#initToken` BEFORE creating `#params` buffer (eliminating orphaned GPU buffers when `destroy()` runs mid-`init`); clears `#layout` and attachment views in `destroy()`.
   - Guards `debugRing(circumferenceM)` against non-finite / non-positive `circumferenceM`.
6. **`packages/render/src/vegetation-look/{wind.ts,foliage.ts}` & `packages/render/src/atmosphere/lut.ts`**:
   - Guards `wrapPeriod` (`wind.ts`) and `wrapCoord` (`foliage.ts`) against `NaN`/`±Infinity` (returning `0` instead of `NaN`).
   - Guards `lutUToAirmass`, `airmassToLutU`, `lutVToSunCos`, `sunCosToLutV`, and `texelCenterUv` (`atmosphere/lut.ts`) against `NaN`/`±Infinity` and `size <= 0`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck && lint`: PASS
- `@arcward/render` Node unit tests (`atmosphere`, `atmosphere-hifi`, `vegetation-look`, `debug`): PASS
- `@arcward/render` Chromium WebGPU tests (`atmosphere/pass`, `atmosphere-hifi/pass`, `vegetation-look`, `debug/pass`): PASS
