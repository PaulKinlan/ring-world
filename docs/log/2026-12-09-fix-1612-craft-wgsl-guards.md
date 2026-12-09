# 2026-12-09 — Fix #1612 (`render/craft` WGSL `pow(0)`/`normalize` guards & `CraftPass` viewport/sync fallbacks)

- **Tool / Model:** Antigravity (`gemini-4-neon`), worker `contracts`
- **Issue:** `#1612`
- **Branch:** `antigravity/fix-1612-craft-wgsl-guards`

## What changed
- `packages/render/src/craft/craft.wgsl`:
  - Add `safeNormalizeCraft(v, fallback)` (`inverseSqrt(max(len2, 1e-8))` + `select(..., len2 > 1e-8)`) and route `viewSpaceSunDir()`, `shadeCraftMetal()`, `metalN`, and `hullN` through it (plus clamp `inverseSqrt(max(hLen2, 1e-8))`).
  - Eliminate all 5 WGSL `pow(0.0, y)` UB sites:
    - `backRim`: `select(0.0, pow(max(omv, 1e-6), 2.6), omv > 1e-6)`
    - `fresnel`: exact `omv2 * omv2` (replacing `pow(1.0 - ndotv, 4.0)`)
    - specular highlight: gate `pow(ndoth, shininess)` behind `if (ndoth > 1e-6)`
    - ship canopy pillar tapering: direct squaring `pillarBotT * pillarBotT` and `pillarTopT * pillarTopT`
- `packages/render/src/craft/pass.ts`:
  - Validate `Number.isFinite(targets.internalWidth/Height) && >= 1` before overriding `ctx.width`/`ctx.height` for coalesced `sharedColorPass` viewport/scissor.
  - Add synchronous `device.createRenderPipeline(...)` fallback when `device.createRenderPipelineAsync` is unavailable.
- `packages/render/src/craft/craft.test.ts`:
  - Add regression assertions for partial/non-finite `targets` fallback, synchronous `createRenderPipeline` fallback, and all WGSL `pow(0)`/`normalize` guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/render` `tsc --noEmit` & `biome check .`: PASS (`434` files, `0` issues)
- Node Vitest `src/craft/`: PASS (**3/3 files, 17/17 tests**, `873 ms`)
- Chromium WebGPU `src/craft/pass.browser.test.ts` (Apple Metal 3): PASS (**1/1 file, 3/3 tests**, `489 ms`, `60-instance frame encode best=0.0450 ms`, `0` validation errors)
