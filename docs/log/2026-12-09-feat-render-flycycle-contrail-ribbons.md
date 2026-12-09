# 2026-12-09 — feat(render): Arcward Acoustic-Wing Flycycle Glowing Ion-Glide Wingtip Contrail Ribbons (?flags=flycycle-ribbons)

Tool/model: `[antigravity gemini-flash-next]`

## What was done

Implemented `FlycycleRibbonsPass` (`?flags=flycycle-ribbons`, order `423 = PASS_ORDER.clouds + 113`) under `packages/render/src/flycycle-ribbons/`:

1. **`placement.ts`:**
   - Wrap-safe grid corridors across open rings (`85–680 m`) and O'Neill cylinders (`0.08–0.34 * R`), excluding Option B glass window strips across nose, midpoint, and tail using `windowBandPairCount(ring)` + `isOneillWindowStrip`.
   - Full 32-bit salted `mixHashU32(h, salt)` PRNG across all placement and wave attributes (`0` bit-shift collapse).
   - Fast-skip gate (`inactive`, `vacuum`, `wrecked`, `underground`, `zero-viewport`, `no-ribbons`).
   - Zero per-frame heap allocations (`packFlycycleRibbonsInto`).
2. **`flycycle-ribbons.wgsl` & `pass.ts`:**
   - Conditional `shader-f16` bounded varying registers (`fr_f16`/`fr_vec4`) with pure-`f32` fallback (`buildFlycycleRibbonsShaderWgsl(useF16)`).
   - All phase & trig (`sin`/`cos`) math evaluated strictly in `f32` inside `@vertex`; only bounded `[-1, 1]`/`[0, 1]` scalars pass into `@fragment` (`0` trig, `0` `pow()`, `0` `dpdx`/`dpdy`/`fwidth`, `0` barriers).
   - Coalesces into depth-attached `ctx.sharedColorPass` and standalone fallback via `applySharedColorViewport`, preserves nested `try/finally` on standalone fallback, freezes animation cleanly under `prefers-reduced-motion: reduce`, and uses `floorMod(timeS, 4096)` for sharp midday rendering (`t = 43_200 s`).
3. **Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Verified auto-discovery at order `423` (`0` collisions), full PRNG spread, Option B window exclusion, `0` WSGL compile errors on both `f32` and `f16`, Metal 3 rendering (`timeS = 43_200`), exact `0-px` `reducedMotion` freeze, reversed-Z occlusion, and `@arcward/perfkit` Rule-9 budgets.

## Measured Results (Apple Metal 3 + Node)

- Node unit (`packages/render` `src/flycycle-ribbons/pass.test.ts`): `5/5` PASS (`packFlycycleRibbonsInto`: `normalised=0.0354 ms`, `factor=1.00`).
- Apple Metal 3 `chromium-isolated` (`src/flycycle-ribbons/pass.browser.test.ts` + `src/wgsl/wgsl-compile.browser.test.ts`): `3/3` PASS (`f16=true`, `sw=false`, `count=28`, CPU frame `normalised=0.0700 ms`, `gpu.flycycle-ribbons 1080p high`: `p50 = 0.0540 ms`, `p95 = 0.6782 ms`, `n = 6`).
