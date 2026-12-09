# 2026-12-09 — feat(render): Aerial Boost-Gate Race Hoops & Checkpoint Energy Arches (?flags=race-hoops)

Tool/model: `[antigravity gemini-flash-next]`

## What was done

Implemented `RaceHoopsPass` (`?flags=race-hoops`, order `412 = PASS_ORDER.clouds + 102`) under `packages/render/src/race-hoops/`:

1. **`placement.ts`:**
   - Wrap-safe aerial checkpoint corridor grid with warm `RaceHoopsCellCache` (`0` probes on warm frames), O'Neill Option B glass window exclusion via `windowBandPairCount`, full 32-bit salted `mixHashU32` PRNG (`0` shift collapse), and fast-skips (`inactive`, `wrecked`, `underground`, `zero-viewport`, `no-hoops`).
2. **`race-hoops.wgsl` & `pass.ts`:**
   - Single instanced draw call (`120` verts = `16`-segment glowing energy hoop + `4` rotating chevron stabilizer fins).
   - Conditional `shader-f16` bounded varying registers (`rh_f16`/`rh_vec4`) + pure-`f32` fallback, with all phase & trig (`sin`/`cos`) math in `f32` VS (`0` trig, `0` `pow()`, `0` derivatives, `0` barriers in FS).
   - `applySharedColorViewport`, nested `try/finally`, `reducedMotion` freeze, and `floorMod(timeS, 4096)` for `timeS = 43_200`.
3. **Tests:**
   - Node unit (`pass.test.ts`) + Metal 3 `chromium-isolated` browser + WGSL compile smoke (`pass.browser.test.ts`).

## Measured Results (Apple Metal 3 + Node)

- Node unit (`packages/render` `src/race-hoops/pass.test.ts`): `5/5` PASS (`packRaceHoopsInto` warm: `normalised=0.0118 ms`, `factor=1.20`).
- Apple Metal 3 `chromium-isolated` (`src/race-hoops/pass.browser.test.ts` + `src/wgsl/wgsl-compile.browser.test.ts`): `3/3` PASS (`f16=true`, `sw=false`, `count=28`, CPU frame `normalised=0.0800 ms`, `gpu.race-hoops 1080p high`: `p50 = 0.0324 ms`, `p95 = 0.6680 ms`, `n = 6`).
