# Supersonic Shock-Diamond Afterburner Plumes (`?flags=mach-diamonds`)

**Tool / Model:** `player-controller` (`antigravity`, `gemini-flash-next`)
**Branch:** `antigravity/feat-render-mach-diamond-plumes`
**Flag & Pass Order:** `?flags=mach-diamonds`, `PASS_ORDER.clouds + 115 = 425` (`0` edits to `packages/core`, `packages/render/src/index.ts`, or `pnpm-lock.yaml`)

## Implementation

- **`packages/render/src/mach-diamonds/placement.ts`:**
  - Deterministic orbital supersonic flight corridors using salted `mixHashU32(h, salt)` PRNG (`0` bit-shift truncation on `hashUnit`, `0` `Math.random()`).
  - Pre-allocated `MachDiamondsScratch` (`result`, `uniforms`, `instances`, `dist2`), zero heap allocations in `packMachDiamondsInto`, warm-frame `0`-probe ground datum cache.
  - Strict O'Neill Option B exclusion (`windowBandPairCount` for even `6` & odd `3` bands across nozzle, mid-plume, and tail) + cylinder ceiling guard (`above-ceiling`), plus fast-skips (`inactive`, `zero-viewport`, `wrecked`, `vacuum`, `no-plumes`).
  - WCAG-calm HDR cap (`<= 0.68`), flicker pulse `<= 0.26 Hz <= 0.35 Hz`, exact `reducedMotion` freeze (`16.0 s`).
- **`packages/render/src/mach-diamonds/mach-diamonds.wgsl`:**
  - Single instanced draw (`draw(12, visible)`): primary Prandtl-Meyer crossed X-shock lattice plume cone + thruster nozzle Mach collar in cylindrical camera-relative coords (`cylinderCamRelPos`, NaN-safe `mdSafeNorm`).
  - `f32` vertex transforms/trig -> bounded `mdvec4` (`f16` when `shader-f16` supported, `f32` fallback), `0` `pow()` / fragment derivatives / barriers, strict `smoothstep(lo < hi)`, premultiplied alpha (`one`, `one-minus-src-alpha`).
- **`packages/render/src/mach-diamonds/pass.ts`:**
  - Coalesces into depth-attached / `hasReadOnlyDepth` `ctx.sharedColorPass` with 5-arg `applySharedColorViewport`, pre-allocated `#color`/`#depth`/`#passDesc` standalone fallback with nested `try/finally`, `!ctx.frameUniforms` guard, `#initToken` stale cancellation, `0` `performance.now()`.
- **`packages/render/src/mach-diamonds/{pass.test,pass.browser.test}.ts`:**
  - Node unit tests + Chromium WebGPU/Metal 3 tests + Rule-9 `measureBudget`.

## Checks

- `biome check` (`packages/render/src/mach-diamonds` + log): `Checked 4 files`, `0` issues
- `@arcward/render` `tsc --noEmit`: `0` errors
- `@arcward/render` `vitest run --project node src/mach-diamonds/pass.test.ts`: `1/1` file, `7/7` passed (`warm CPU packMachDiamondsInto: normalised=0.0485 ms/frame`, budget `0.15 ms`, `10x` guard `1.5 ms`)
- `@arcward/render` `vitest run --project chromium-isolated --no-file-parallelism src/mach-diamonds/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `2/2` files, `4/4` passed in `1.85s` (`1080p high warm encode: normalised=0.080 ms, f16=true, plumes=17, cacheHit=true, probes=0, software=false, cap=2.5 ms`)
- `node tools/check/src/cli.ts`: `16/16` checks passed
- `@arcward/web` `vite build`: `1,785` modules built cleanly in `1.39s`
