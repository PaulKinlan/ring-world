# 2026-12-09 — feat(render): Starship Landing-Pad Holographic Tractor-Beams & Docking Rings (?flags=tractor-beams)

Tool/model: `[antigravity gemini-flash-next]`

## What was done

Implemented `TractorBeamsPass` (`?flags=tractor-beams`, order `411 = PASS_ORDER.clouds + 101`) under `packages/render/src/tractor-beams/`:

1. **`placement.ts`:**
   - Wrap-safe grid search across dry terrain (`groundH >= 1.0 m`) with warm `TractorBeamsCellCache` (`0` probes on warm frames), O'Neill Option B glass window exclusion via `windowBandPairCount`, full 32-bit salted `mixHashU32` PRNG (`0` shift collapse), and fast-skips (`inactive`, `wrecked`, `underground`, `zero-viewport`, `no-beams`).
2. **`tractor-beams.wgsl` & `pass.ts`:**
   - Single instanced draw call (`180` verts = `6` hexagonal hologram facets + `3` ascending `8`-sided docking guidance rings).
   - Conditional `shader-f16` bounded varying registers (`tb_f16`/`tb_vec4`) + pure-`f32` fallback, with all phase & trig (`sin`/`cos`) math in `f32` VS (`0` trig, `0` `pow()`, `0` derivatives, `0` barriers in FS).
   - `applySharedColorViewport`, nested `try/finally`, `reducedMotion` freeze, and `floorMod(timeS, 4096)` for `timeS = 43_200`.
3. **Tests:**
   - Node unit (`pass.test.ts`) + Metal 3 `chromium-isolated` browser + WGSL compile smoke (`pass.browser.test.ts`).

## Measured Results (Apple Metal 3 + Node)

- Node unit (`packages/render` `src/tractor-beams/pass.test.ts`): `5/5` PASS (`packTractorBeamsInto` warm: `normalised=0.0079 ms`, `factor=1.00`).
- Apple Metal 3 `chromium-isolated` (`src/tractor-beams/pass.browser.test.ts` + `src/wgsl/wgsl-compile.browser.test.ts`): `3/3` PASS (`f16=true`, `sw=false`, `count=24`, CPU frame `normalised=0.0400 ms`, `gpu.tractor-beams 1080p high`: `p50 = 0.0405 ms`, `p95 = 0.3755 ms`, `n = 6`).
