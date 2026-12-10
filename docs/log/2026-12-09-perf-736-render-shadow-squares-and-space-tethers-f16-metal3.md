# Perf `#736` (`Refs #2280, #2831, #2832`): `ShadowSquaresPass` & `SpaceTethersPass` Metal 3 Profiling & Hardening

- **Tool / Model:** `antigravity` (`gemini-flash-next`, swarm worker `light`)
- **Branch:** `antigravity/perf-736-render-shadow-squares-and-space-tethers-f16-metal3`
- **Scope (`0` edits to `packages/render/src/space-tethers/placement.ts`, `packages/core`, `index.ts`, or lockfiles):**
  - `packages/render/src/shadow-squares/{shadow-squares.wgsl,pass.ts,pass.test.ts}`
  - `packages/render/src/space-tethers/{pass.ts,pass.test.ts}`

## 1. Root Cause & Apple Metal 3 Clock-Locked ABBA Findings

Clock-locked multi-draw ABBA + X-ray + pixel-parity ablations (`apple:metal-3`, `shader-f16`, `0` GPU errors) revealed distinct bottlenecks in the two passes:

### Part A: `ShadowSquaresPass` (`packages/render/src/shadow-squares/shadow-squares.wgsl`)
- Baseline `ss_base_f16` (`0.111 - 0.121 ms` @ `2560x1440`, `0.060 - 0.067 ms` @ `1920x1080`) drew a monolithic fullscreen triangle across all `3.69M` pixels even when `actPx` was `0` (`ss_1440_noon_away`), `24K` (`0.6%` @ `zenith_mid`), or `109K` (`3.0%` @ `perf_cam`).
- Metal 3 X-ray (`ablate-squares-r2/r3.mjs`) showed a `noop` fullscreen fragment took `0.0164 ms` (`1440p`) / `0.0092 ms` (`1080p`), while `base` took `0.1065 - 0.119 ms`, and bounding rasterization to active regions (`scissor_band` / VS tight bounds) dropped GPU cost by `-67% .. -99.5%`:
  - `ss_1440_perf_cam` (`pitch=1.2, fov=1.1`, `actPx=109,572`): `0.1137 ms -> 0.0152 ms` (**`-86.4%`**, `par=99.99923% <= 1e-3`, `gt1=113`, `nans=0`)
  - `ss_1440_zenith_mid` (`pitch=1.54, fov=0.9`, `actPx=24,208`): `0.1191 ms -> 0.0154 ms` (**`-86.0%`**, `par=99.99934% <= 1e-3`, `gt1=98`, `nans=0`)
  - `ss_1440_noon_away` (`pitch=0.28, fov=1.15`, `actPx=0`): `0.1067 ms -> 0.0005 ms` (**`-99.5%`**, `par=100.00000%`, `gt1=0`, `nans=0`)
  - `ss_1440_noon_zen` (`pitch=1.54, fov=0.48`, `actPx=48,287`): `0.1202 ms -> 0.0088 ms` (**`-91.9%`**, `par=99.99072% <= 1e-3`, `gt1=1369`, `nans=0`)
  - `ss_1080_perf_cam` (`1920x1080`, `actPx=61,670`): `0.0603 ms -> 0.0088 ms` (**`-85.3%`**, `par=99.99925% <= 1e-3`, `gt1=62`, `nans=0`)
  - `ss_1440_horizon_twi` (`pitch=0.22`, `actPx=1,724,930`): `0.1214 -> 0.1301 ms` (within R2 `horizon_twi` `A/A` `16.37%` noise floor, `par=100.00000%`, `gt1=0`, `nans=0`)
  - Plus 6 edge-angle stress cameras (`pitch=0.0/0.7/1.57/-0.3`, `u=400,000,000, h=500,000`, `fov=0.25`): `99.99729% - 100.00000% <= 1e-3`, `0` NaNs.

### Part B: `SpaceTethersPass` (`packages/render/src/space-tethers/space-tethers.wgsl`)
- Honest **Pareto no-win on WGSL** (`space-tethers.wgsl` left untouched): `st_base_f16` already compiles with `enable f16;` (`stf16`/`stvec2`/`stvec3`) and runs in `0.0013 - 0.0023 ms` per `24`-instance draw at `1440p`/`1080p` (`99.99996%+ <= 1e-3`, `0` NaNs):
  - `st_v1_frag_f16` (`exp2` in `f16`): `st_1440_close +2.3%`, `st_1440_occ50 +2.0%`, `st_1440_cyl -0.9%` (`max=2.93e-3`), `st_1080_hero -0.4%` (`A/A` `±1.75%..27.55%` at sub-3 µs).
  - `st_v3_frag_f16_expf32` (`exp()` in `f32`): `-0.3%`, `+1.9%`, `+4.0%`, `-1.6%`.
  - `st_v2_f16_slim_aux` (`stvec3` + flat `partKind`): `-2.1%`, `+0.1%`, `+0.3%`, `-4.9%`.
  - Keeping existing `space-tethers.wgsl` arithmetic preserves maximum parity and zero regression risk.

## 2. Changes Applied

1. **`packages/render/src/shadow-squares/shadow-squares.wgsl`:**
   - Replaced fullscreen `draw(3, 1)` vertex shader with conservative 6-vertex (`draw(6, 1)`) screen-space bounding quad (`ssExpandSeg`, clipped safely against `w = 1e-4`):
     - Shadow-square cylinder belt (`count > 0 && pOverR > 0`): circumscribed 16-gon prism over `[-u0OverR - zpM, -u0OverR + zpM]`.
     - Solar corona & diamond ring (`max(eclipseAmt, penumbra) > 0.005`): circumscribed 8-gon over the corona cone around `starDir`.
     - Horizon twilight glow (`twilightStrength > 0.002`): exact conservative `4x4` affine `dir.z` interval arithmetic over `[-0.05, 0.42]`, collapsing offscreen `(2.0, 2.0, 0.0, 1.0)` when empty.
   - Added lazy `tArch` (`sqrt(archDisc)`) deferral (`tArchResolved`) until near/far intersections actually enter `|ppY| < zp + uAA * ...`, and gated `nearEdgeRim`/`nearRibShade`/`cos()` behind `nearPlateCov > 1e-4` and `farEdgeRim` behind `farPlateCov > 1e-4`.
2. **`packages/render/src/shadow-squares/pass.ts` & `packages/render/src/shadow-squares/pass.test.ts`:**
   - Granted `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` visibility to `@group(0) @binding(1)` (`ShadowSquaresUniforms`) and updated `draw(6, 1)` in both coalesced and standalone branches.
   - Added 5-arg `applySharedColorViewport(rp, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on standalone fallback inside nested `try/finally` (`rp?.end()` inside inner `finally`, attachment view clears in outer `finally`), with mock regression coverage in `pass.test.ts`.
3. **`packages/render/src/space-tethers/pass.ts` & `packages/render/src/space-tethers/pass.test.ts`:**
   - Fixed standalone fallback to call 5-arg `applySharedColorViewport` and nested `try/finally` (`rp?.end()` throwing cannot leak `#colorAttachment.view`/`#depthAttachment.view`), with mock regression coverage in `pass.test.ts`. (`0` edits to `space-tethers/placement.ts`.)

## 3. Verification (Post-Final-Edit)

- `pnpm exec biome check --write packages/render/src/shadow-squares packages/render/src/space-tethers`: `Checked 11 files in 38ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc --noEmit`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/shadow-squares/ src/space-tethers/`: `2/2` files, `14/14` tests PASS:
  - `[shadow-squares cpu perf] 500x encode(): ms=0.8231ms (norm=0.8231ms, perFrame=0.00165ms, factor=1.00)`
  - `[space-tethers cpu perf] 200x encode(): ms=3.6953ms (norm=3.6953ms, perFrame=0.0185ms, visible=24, factor=1.00)`
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadow-squares/pass.browser.test.ts src/space-tethers/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (Apple Metal 3): `3/3` files, `7/7` tests PASS in `2.26s`:
  - `shadow-squares/pass.browser.test.ts` (`3/3`): `[shadow-squares metal3 1920x1080] f16=true sw=false p50=0.0492ms p95=0.4385ms (n=22)`
  - `space-tethers/pass.browser.test.ts` (`3/3`): `[space-tethers metal3 1080p] f16=true sw=false visible=24 p50=0.0404ms p95=0.2493ms (n=22)`
  - `wgsl/wgsl-compile.browser.test.ts` (`1/1`): PASS
- `node tools/check/src/cli.ts`: `16/16` checks passed.
- `pnpm --filter @arcward/web build`: built cleanly (`1,783` modules in `1.38s`).

